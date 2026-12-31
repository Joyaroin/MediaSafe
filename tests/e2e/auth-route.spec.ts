import { randomInt, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import {
  devices,
  expect as baseExpect,
  test,
  webkit,
  type Browser,
  type Locator,
  type Page,
} from "@playwright/test";
import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";

/**
 * Issue #826: `/api/auth` answers only the requests the app and Google make. Here, that each
 * of the app's own still works in a browser, in Chromium and WebKit, and what a callback
 * ends on (a callback that comes back wrong: issue #828). The table itself is
 * `tests/auth-requests.test.ts`.
 *
 * No test goes to Google: a sign-in is stopped at its address.
 */

/** A wide limit, to stop a hang: nothing here is timed. */
const expect = baseExpect.configure({ timeout: 30_000 });
test.setTimeout(120_000);

type Engine = "chromium" | "webkit";

/**
 * A page of its own in `engine`, signed out. Its requests carry an address of their own, so
 * one test's sign-ins don't count against another's.
 */
async function inEngine(
  engine: Engine,
  chromium: Browser,
  baseURL: string,
  run: (page: Page) => Promise<void>,
) {
  const browser = engine === "webkit" ? await webkit.launch() : chromium;
  const context = await browser.newContext({
    ...devices[engine === "webkit" ? "Desktop Safari" : "Desktop Chrome"],
    baseURL,
    storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: { "cf-connecting-ip": `198.51.${randomInt(256)}.${randomInt(256)}` },
  });
  try {
    const page = await context.newPage();
    await page.route("https://accounts.google.com/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "Stopped at Google's address." }),
    );
    await run(page);
  } finally {
    await context.close();
    if (engine === "webkit") await browser.close();
  }
}

/** A press before React has taken an element over is lost. */
const ready = (locator: Locator) =>
  expect
    .poll(() =>
      locator.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);

async function onSettings(page: Page) {
  const userId = await signIn(page);
  await page.goto("/settings");
  return userId;
}

/** The status `press` was answered with, by the POST to `path`. */
async function answerTo(page: Page, path: string, press: () => Promise<unknown>) {
  const answer = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `/api/auth${path}`,
  );
  await press();
  return (await answer).status();
}

const sessionsOf = (userId: string) =>
  withDb((db) => db.select().from(schema.session).where(eq(schema.session.userId, userId)));

const userRow = (userId: string) =>
  withDb(async (db) => (await db.select().from(schema.user).where(eq(schema.user.id, userId)))[0]!);

async function pressSignOut(page: Page) {
  const button = page.getByRole("button", { name: "Sign out", exact: true });
  await ready(button);
  return answerTo(page, "/sign-out", () => button.click());
}

/** Presses the sign-in control, and gives the address it was sent to. */
async function startSignIn(page: Page) {
  await page.goto("/sign-in");
  const button = page.getByRole("button", { name: "Continue with Google" });
  await ready(button);
  expect(await answerTo(page, "/sign-in/social", () => button.click())).toBe(200);
  await expect(page).toHaveURL(/^https:\/\/accounts\.google\.com\//);
  return new URL(page.url());
}

for (const engine of ["chromium", "webkit"] as const) {
  test.describe(engine, () => {
    test.skip(
      engine === "webkit" && !existsSync(webkit.executablePath()),
      "WebKit isn't installed here: `npx playwright install webkit` installs it.",
    );

    test("the display name saves", async ({ browser, baseURL }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const userId = await onSettings(page);
        // Visible only: while the page streams, React can hold a hidden second copy.
        const field = page.getByLabel("Display name").filter({ visible: true });
        await ready(field);
        await field.fill("Another Name");
        const save = page.getByRole("button", { name: "Save", exact: true });

        expect(await answerTo(page, "/update-user", () => save.click())).toBe(200);
        expect((await userRow(userId)).name).toBe("Another Name");
        await page.reload();
        await expect(field).toHaveValue("Another Name");
      });
    });

    test("the time zone saves", async ({ browser, baseURL }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const userId = await onSettings(page);
        const full = page.getByRole("button", { name: "Choose from the full list" });
        await ready(full);
        await full.click();
        const list = page.getByLabel("Choose a timezone from the full list");

        expect(
          await answerTo(page, "/update-user", () => list.selectOption("Africa/Cairo")),
        ).toBe(200);
        expect((await userRow(userId)).timezone).toBe("Africa/Cairo");
        await page.reload();
        // Visible only, as the name's field is.
        await expect(
          page.getByText("Africa/Cairo", { exact: true }).filter({ visible: true }),
        ).toBeVisible();
      });
    });

    test("Sign out other devices ends the other session alone", async ({ browser, baseURL }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const userId = await onSettings(page);
        const [own] = await sessionsOf(userId);
        await withDb((db) =>
          db.insert(schema.session).values({
            id: randomUUID(),
            token: randomUUID(),
            userId,
            expiresAt: new Date(Date.now() + 1000 * 60 * 60),
          }),
        );
        expect(await sessionsOf(userId)).toHaveLength(2);
        const button = page.getByRole("button", { name: "Sign out other devices" });
        await ready(button);

        expect(await answerTo(page, "/revoke-other-sessions", () => button.click())).toBe(200);
        await expect(page.getByText("Other devices are signed out.")).toBeVisible();
        expect((await sessionsOf(userId)).map((row) => row.id)).toEqual([own!.id]);
      });
    });

    test("Sign out ends the session", async ({ browser, baseURL }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const userId = await onSettings(page);
        expect(await sessionsOf(userId)).toHaveLength(1);

        expect(await pressSignOut(page)).toBe(200);
        await expect(page).toHaveURL(/\/sign-in$/);
        expect(await sessionsOf(userId)).toEqual([]);
      });
    });

    test("starting a sign-in is answered with Google's address", async ({ browser, baseURL }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const google = await startSignIn(page);
        expect(google.searchParams.get("redirect_uri")).toBe(`${baseURL}/api/auth/callback/google`);
      });
    });
  });
}

test("a sign-out the route refuses leaves the reader signed in, and told", async ({
  browser,
  baseURL,
}) => {
  await inEngine("chromium", browser, baseURL!, async (page) => {
    const userId = await onSettings(page);
    // The browser keeps `Origin` to itself, so what it sends is changed: a field too many.
    await page.route("**/api/auth/sign-out", (route) =>
      route.continue({ postData: '{"everywhere":true}' }),
    );

    expect(await pressSignOut(page)).toBe(400);
    await expect(page.getByRole("heading", { name: "You are still signed in" })).toBeVisible();
    await expect(page).toHaveURL(/\/settings$/);
    expect(await sessionsOf(userId)).toHaveLength(1);
  });
});

/* Next gives the route a HEAD through its GET. */
test("a HEAD and the session read are not in the table", async ({ request }) => {
  expect((await request.head("/api/auth/callback/google")).status()).toBe(404);
  const read = await request.get("/api/auth/get-session");
  expect(read.status()).toBe(404);
  expect(await read.text()).toBe("There is nothing here.");
});

/* ── The callback ───────────────────────────────────────────────────────────────────── */

const failure = (page: Page) => page.getByRole("heading", { name: "That did not sign you in" });

/** Sign-in, drawn. */
async function atSignIn(page: Page, query: string) {
  await expect(page).toHaveURL((url) => url.pathname === "/sign-in" && url.search === query);
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
}

/** A callback that comes back wrong before any sign-in of this reader's is looked for. */
const WRONG = [
  ["no state", "", "state_not_found"],
  ["a state nobody started", "?code=a-code&state=nobody-started-this", "state_mismatch"],
] as const;

/** Every address the page is taken to, redirects included, from here on. */
function addressesOf(page: Page) {
  const addresses: string[] = [];
  page.on("request", (request) => {
    if (!request.isNavigationRequest()) return;
    const { pathname, search } = new URL(request.url());
    addresses.push(pathname + search);
  });
  return addresses;
}

for (const [what, query, error] of WRONG) {
  test(`a signed-in reader whose callback has ${what} sees the app`, async ({
    browser,
    baseURL,
  }) => {
    await inEngine("chromium", browser, baseURL!, async (page) => {
      const userId = await signIn(page);
      const before = await sessionsOf(userId);
      expect(before).toHaveLength(1);
      const addresses = addressesOf(page);

      await page.goto(`/api/auth/callback/google${query}`);

      await expect(page).toHaveURL(/\/up-next$/);
      // By way of sign-in, which is what sends a reader with a session on.
      expect(addresses).toContain(`/sign-in?error=${error}`);
      await expect(
        page.getByRole("link", { name: "Library" }).filter({ visible: true }).first(),
      ).toBeVisible();
      await expect(failure(page)).toHaveCount(0);
      // The same session. Being seen pushes its expiry out, as on any visit.
      expect((await sessionsOf(userId)).map((row) => row.id)).toEqual(before.map((row) => row.id));
    });
  });
}

test("a word in the address that the app doesn't know is not shown", async ({
  browser,
  baseURL,
}) => {
  await inEngine("chromium", browser, baseURL!, async (page) => {
    const word = `planted-${randomUUID()}`;

    for (const address of [
      `/sign-in?error=${word}&error_description=${word}`,
      `/api/auth/callback/google?error=${word}&error_description=${word}`,
    ]) {
      await page.goto(address);

      await expect(failure(page)).toBeVisible();
      await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
      expect(await page.locator("body").innerText(), address).not.toContain(word);
    }
  });
});

test("a callback with a started sign-in's state but not its cookie says it failed", async ({
  browser,
  baseURL,
}) => {
  await inEngine("chromium", browser, baseURL!, async (page) => {
    const state = (await startSignIn(page)).searchParams.get("state")!;
    expect(state).toBeTruthy();
    await page.context().clearCookies();

    await page.goto(`/api/auth/callback/google?code=a-code&state=${encodeURIComponent(state)}`);

    await atSignIn(page, "?error=state_mismatch");
    await expect(failure(page)).toBeVisible();
  });
});

/**
 * Runs `run` with a server of the test's own, at another local address than the app's. `/go`
 * redirects to `to`, `/link` has a link to `/go`, and `/image` draws `to` as an image.
 * `asked` is each path the server was asked for.
 */
async function elsewhere(to: string, run: (from: string, asked: string[]) => Promise<void>) {
  const asked: string[] = [];
  const pages: Record<string, string> = {
    "/link": '<a href="/go">Back to the app</a>',
    "/image": `<img src="${to.replaceAll("&", "&amp;")}" alt="">`,
  };
  const server = createServer((request, response) => {
    asked.push(request.url!);
    if (request.url === "/go") response.writeHead(302, { location: to }).end();
    else response.writeHead(200, { "content-type": "text/html" }).end(pages[request.url!]);
  });
  // Any free port: the app's own server has the run's.
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const isCallback = (address: string) =>
  new URL(address).pathname === "/api/auth/callback/google";

for (const engine of ["chromium", "webkit"] as const) {
  test.describe(`${engine}: the callback`, () => {
    test.skip(
      engine === "webkit" && !existsSync(webkit.executablePath()),
      "WebKit isn't installed here: `npx playwright install webkit` installs it.",
    );

    for (const [what, query, error] of WRONG) {
      test(`with ${what} says it failed, and Try again starts over`, async ({
        browser,
        baseURL,
      }) => {
        await inEngine(engine, browser, baseURL!, async (page) => {
          const addresses = addressesOf(page);

          await page.goto(`/api/auth/callback/google${query}`);

          await atSignIn(page, `?error=${error}`);
          expect(addresses).toEqual([
            `/api/auth/callback/google${query}`,
            `/sign-in?error=${error}`,
          ]);
          await expect(failure(page)).toBeVisible();

          const button = page.getByRole("button", { name: "Continue with Google" });
          await ready(button);
          expect(await answerTo(page, "/sign-in/social", () => button.click())).toBe(200);
          await expect(page).toHaveURL(/^https:\/\/accounts\.google\.com\//);
        });
      });
    }

    test("after a sign-in refused at Google says it failed", async ({ browser, baseURL }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const state = (await startSignIn(page)).searchParams.get("state")!;

        await page.goto(
          `/api/auth/callback/google?error=access_denied&state=${encodeURIComponent(state)}`,
        );

        await atSignIn(page, "?error=access_denied");
        await expect(failure(page)).toBeVisible();
      });
    });

    // As Google sends the reader back: from another site, by a redirect.
    test("reached by a redirect from another address ends the same", async ({
      browser,
      baseURL,
    }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const state = (await startSignIn(page)).searchParams.get("state")!;
        const back = `${baseURL}/api/auth/callback/google?error=access_denied&state=${encodeURIComponent(state)}`;

        await elsewhere(back, async (from, asked) => {
          await page.goto(`${from}/link`);
          const arrived = page.waitForRequest((request) => isCallback(request.url()));

          await page.getByRole("link", { name: "Back to the app" }).click();

          const request = await arrived;
          // The link leads to `/go` alone, so the callback was reached by its redirect.
          expect(asked).toContain("/go");
          expect(request.url()).toBe(back);
          const sent = await request.allHeaders();
          expect([sent["sec-fetch-dest"], sent["sec-fetch-site"]]).toEqual([
            "document",
            "cross-site",
          ]);
          // `access_denied` rather than `state_mismatch`: the sign-in's cookie came along.
          await atSignIn(page, "?error=access_denied");
          await expect(failure(page)).toBeVisible();
        });
      });
    });

    test("asked for as an image from another address is answered 404", async ({
      browser,
      baseURL,
    }) => {
      await inEngine(engine, browser, baseURL!, async (page) => {
        const callback = `${baseURL}/api/auth/callback/google?code=a-code&state=nobody-started-this`;

        await elsewhere(callback, async (from) => {
          const answered = page.waitForResponse((response) => isCallback(response.url()));

          await page.goto(`${from}/image`);

          const response = await answered;
          expect(response.request().resourceType()).toBe("image");
          expect(response.status()).toBe(404);
        });
      });
    });
  });
}
