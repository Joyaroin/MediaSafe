import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import { expect, webkit, type BrowserContext, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { headingDate } from "@/app/(signed-in)/up-next/up-next-heading";
import { readerDay } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedShowWithSeason, seedWatchlistFilms } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { test } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #838: a picture that hasn't loaded doesn't keep a tab's loading screen up, and a
 * display name or time zone saved in Settings is on the next tab.
 */

/** Settings and the tabs, as a phone draws them. */
const PHONE = { width: 390, height: 844 };

/** A one-pixel PNG. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** A reader with `shows` being watched, `films` to watch and a picture of their own. */
async function reader({ shows = 0, films = 0 }: { shows?: number; films?: number }) {
  const session = await seedFixtureSession();
  for (let made = 0; made < shows; made += 1) {
    await seedShowWithSeason(session.userId, { episodes: 2, watched: [1] });
  }
  await seedWatchlistFilms(session.userId, films);
  const avatar = `https://image.tmdb.org/e2e-avatar-${randomUUID()}.jpg`;
  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    await db.update(schema.user).set({ image: avatar }).where(eq(schema.user.id, session.userId));
  } finally {
    await pool.end();
  }
  return { ...session, avatar };
}

const signIn = (context: BrowserContext, session: Awaited<ReturnType<typeof reader>>) =>
  context.addCookies(toStorageState(session).cookies as never);

const tab = (page: Page, href: string) => page.locator(`nav.phone-tab-bar a[href="${href}"]`);
const loading = (page: Page) => page.getByRole("status").filter({ hasText: "Reading" });

for (const engine of ["Chromium", "WebKit"] as const) {
  test(`${engine}: with every picture held, a tab's page takes over from its loading screen`, async ({
    browser,
    baseURL,
    slowRead,
  }) => {
    test.skip(
      engine === "WebKit" && !existsSync(webkit.executablePath()),
      "Playwright's WebKit is not installed here",
    );
    const one = await reader({ shows: 3 });
    const other = engine === "WebKit" ? await webkit.launch() : null;
    const context = await (other ?? browser).newContext({
      baseURL,
      viewport: PHONE,
      storageState: toStorageState(one) as never,
      reducedMotion: "no-preference",
    });
    const page = await context.newPage();
    /* Asked for, and never answered. */
    const asked: string[] = [];
    await page.route("https://image.tmdb.org/**", (route) => {
      asked.push(route.request().url());
    });
    await page.clock.install();
    for (const [href, picture] of [
      ["/library", page.locator('main img[src*="e2e-fixture"]').first()],
      ["/you", page.locator(`main img[src="${one.avatar}"]`)],
    ] as const) {
      const read = slowRead(one.userId, href);
      await page.clock.resume();
      const before = asked.length;
      await page.goto("/settings", { waitUntil: "domcontentloaded" });
      await read.reached();
      await page.clock.pauseAt(Date.now() + 1_000);
      await tab(page, href).click();
      // Past the 400 ms after which the app draws a loading screen of its own, where the
      // router's isn't there at the press: on a runner, WebKit's sometimes isn't.
      await page.clock.runFor(401);
      await expect(loading(page)).toBeVisible();

      /* Past the 300 ms React keeps a loading screen for, and short of the 800 it waits
         for a picture. Its timers run on the page's clock, which now stands still. */
      await page.clock.runFor(450);
      await read.release();

      await expect(picture).toBeVisible();
      /* The picture is still on its way, and was asked for once. */
      expect(await picture.evaluate((img: HTMLImageElement) => img.complete)).toBe(false);
      const src = await picture.getAttribute("src");
      expect(asked.slice(before).filter((url) => url === src)).toHaveLength(1);
    }

    /* Only when it has passed: a failed test's browsers go with its worker. */
    await context.close();
    await other?.close();
  });
}

test("a picture that loads, fails or is lazy is drawn as before, and asked for once", async ({
  page,
  context,
}) => {
  const one = await reader({ shows: 14 });
  await signIn(context, one);
  await page.setViewportSize(PHONE);
  const eagerOf = (on: Page) =>
    on.locator('main .poster img[loading="eager"][src*="e2e-fixture"]').filter({ visible: true });

  // One that Library draws: the tabs fetched ahead ask for their own eager pictures here too.
  const before = await context.newPage();
  await before.setViewportSize(PHONE);
  /* Answered with a picture: one that didn't load is taken away before it can be read (#849). */
  await before.route("https://image.tmdb.org/**", (route) =>
    route.fulfill({ contentType: "image/png", body: PIXEL }),
  );
  await before.goto("/library");
  const failed = (await eagerOf(before).first().getAttribute("src"))!;
  await before.close();

  const asked: string[] = [];
  await page.route("https://image.tmdb.org/**", (route) => {
    const url = route.request().url();
    asked.push(url);
    return url === failed ? route.abort() : route.fulfill({ contentType: "image/png", body: PIXEL });
  });
  await page.goto("/library");
  await page.waitForLoadState("networkidle");

  const pictures = page.locator('main .poster img[src*="e2e-fixture"]').filter({ visible: true });
  const eager = page.locator('main .poster img[loading="eager"]').filter({ visible: true });
  await expect(eager.first()).toBeVisible();
  expect(await page.locator('main .poster img[loading="lazy"]').count()).toBeGreaterThan(0);

  const drawn = await pictures.evaluateAll((all: HTMLImageElement[]) =>
    all.map((img) => {
      const box = img.parentElement!.getBoundingClientRect();
      return {
        src: img.src,
        loaded: img.naturalWidth > 0,
        eager: img.loading === "eager",
        colour: getComputedStyle(img.parentElement!).backgroundColor,
        width: box.width,
        height: box.height,
      };
    }),
  );
  /* The one that failed isn't drawn (#849): its box keeps its size and its colour. */
  expect(failed).not.toBe("");
  await expect(page.locator(`main img[src="${failed}"]`)).toHaveCount(0);
  const empty = page.locator("main .poster:not(:has(img))").filter({ visible: true });
  await expect(empty).toHaveCount(1);
  const broken = await empty.evaluate((poster) => {
    const box = poster.getBoundingClientRect();
    return {
      colour: getComputedStyle(poster).backgroundColor,
      width: box.width,
      height: box.height,
    };
  });
  expect([broken.width, broken.height]).toEqual([drawn[0]!.width, drawn[0]!.height]);
  expect(broken.colour).toBe(drawn[0]!.colour);
  expect(broken.colour).not.toBe("rgba(0, 0, 0, 0)");
  expect(drawn.some((picture) => picture.eager && picture.loaded)).toBe(true);
  /* The one that failed is left out: its preload and its `<img>` can each get that answer. */
  const loaded = asked.filter((url) => url !== failed);
  expect(loaded.filter((url, at) => loaded.indexOf(url) !== at)).toEqual([]);
});

test("the server's render preloads each eager picture it draws", async ({ context }) => {
  const one = await reader({ films: 1 });
  await signIn(context, one);
  const payload = async (path: string) =>
    (await context.request.get(path, { headers: { RSC: "1" } })).text();
  const preloads = (text: string) =>
    [...text.matchAll(/:HL\["([^"]+)","image"/g)].map((found) => found[1]);

  expect(preloads(await payload("/you"))).toContain(one.avatar);
  expect(preloads(await payload("/coming-up")).join()).toContain("e2e-fixture");
});

/** A reader on You, then in Settings by its own link. */
async function openSettings(page: Page, context: BrowserContext) {
  const one = await reader({});
  await signIn(context, one);
  await page.setViewportSize(PHONE);
  await page.goto("/you");
  await page.locator('a[href="/settings"]').filter({ visible: true }).first().click();
  await expect(page.getByLabel("Display name")).toBeVisible();
  return one;
}

/** A save held at the browser: `answer` lets it through. */
async function holdSaves(page: Page) {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  let held = 0;
  await page.route("**/api/auth/update-user", async (route) => {
    held += 1;
    await answered;
    await route.continue();
  });
  return { answer, held: () => held };
}

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });

test("a new display name shows on You at the next press, also one pressed before the save is answered", async ({
  page,
  context,
}) => {
  await openSettings(page, context);
  const save = await holdSaves(page);
  await page.getByLabel("Display name").fill("Renamed Reader");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(save.held).toBe(1);

  await tab(page, "/you").click();
  await expect(heading(page, "Playwright Fixture")).toBeVisible();
  save.answer();
  await expect(heading(page, "Renamed Reader")).toBeVisible();

  await tab(page, "/search").click();
  await expect(page).toHaveURL(/\/search$/);
  await tab(page, "/you").click();
  await expect(heading(page, "Renamed Reader")).toBeVisible();
});

test("a new time zone shows on Tonight's date, also on a press made before the save is answered", async ({
  page,
  context,
}) => {
  await openSettings(page, context);
  /* The fixture reads in UTC. This zone is on another day just now. */
  const zone = new Date().getUTCHours() >= 10 ? "Pacific/Kiritimati" : "Pacific/Pago_Pago";
  const before = headingDate(readerDay("UTC", new Date()));
  const after = headingDate(readerDay(zone, new Date()));
  expect(after).not.toBe(before);

  const save = await holdSaves(page);
  await page.getByRole("button", { name: "Choose from the full list" }).click();
  await page.locator("#timezone-list").selectOption(zone);
  await expect.poll(save.held).toBe(1);

  const date = page.locator("main h1 + p").filter({ visible: true });
  await tab(page, "/up-next").click();
  await expect(date).toHaveText(before);
  save.answer();
  await expect(date).toHaveText(after);
});

test("the refresh after a save leaves the screen up while it is on its way, and says so if it fails", async ({
  page,
  context,
  slowRead,
}) => {
  const one = await openSettings(page, context);
  const save = await holdSaves(page);
  await page.getByLabel("Display name").fill("Renamed Reader");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(save.held).toBe(1);
  await tab(page, "/you").click();
  await expect(heading(page, "Playwright Fixture")).toBeVisible();

  const read = slowRead(one.userId, "/you");
  save.answer();
  await read.reached();
  await expect(heading(page, "Playwright Fixture")).toBeVisible();
  await expect(loading(page)).toHaveCount(0);

  await read.fail();
  await expect(page.getByText("This did not load")).toBeVisible();
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(heading(page, "Renamed Reader")).toBeVisible();
});

for (const [ending, answer] of [
  ["refused", { status: 500, contentType: "application/json", body: "{}" }],
  ["never reaches the server", null],
] as const) {
  test(`a save that is ${ending} asks for no page`, async ({ page, context }) => {
    await openSettings(page, context);
    await page.waitForLoadState("networkidle");
    let pages = 0;
    page.on("request", (request) => {
      if (request.headers().rsc === "1") pages += 1;
    });
    let tried = 0;
    await page.route("**/api/auth/update-user", (route) => {
      tried += 1;
      return answer === null ? route.abort() : route.fulfill(answer);
    });

    const name = page.getByLabel("Display name");
    await name.fill("Renamed Reader");
    await page.getByRole("button", { name: "Save" }).click();

    await expect.poll(() => tried).toBe(1);
    /* A refusal is said in an alert. No answer at all leaves the button saying *Saving*, as
       it did before this ticket, so only the page asked for is looked at there. */
    if (answer !== null) {
      await expect(page.getByRole("alert").filter({ hasText: "Display name" })).toBeVisible();
      await expect(name).toHaveValue("Playwright Fixture");
    }
    await page.waitForLoadState("networkidle");
    expect(pages).toBe(0);
  });
}

test("a save whose refresh gets no answer loads the page again, with the new name", async ({
  page,
  context,
}) => {
  await openSettings(page, context);
  await page.waitForLoadState("networkidle");
  let dropped = 0;
  await page.route("**/settings**", (route) => {
    if (route.request().headers().rsc !== "1") return route.continue();
    dropped += 1;
    return route.abort();
  });
  await page.evaluate(() => Object.assign(window, { before: true }));

  await page.getByLabel("Display name").fill("Renamed Reader");
  await page.getByRole("button", { name: "Save" }).click();

  /* A fresh document: what was set on the old one is gone. */
  await page.waitForFunction(() => !("before" in window) && document.readyState === "complete");
  expect(dropped).toBeGreaterThan(0);
  await expect(page.getByLabel("Display name")).toHaveValue("Renamed Reader");
});
