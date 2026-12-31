import { randomInt, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import {
  expect as baseExpect,
  test,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";

/**
 * Issue #841: each control that calls `authClient`, when its request gets no answer. What a
 * success ends on is `auth-route.spec.ts`.
 *
 * No test goes to Google: a sign-in is stopped at its address.
 */

/** A wide limit, to stop a hang: nothing here is timed. */
const expect = baseExpect.configure({ timeout: 30_000 });
test.setTimeout(120_000);

interface Account {
  readonly userId: string;
  readonly name: string;
  readonly timezone: string;
}

const userRow = (userId: string) =>
  withDb(async (db) => (await db.select().from(schema.user).where(eq(schema.user.id, userId)))[0]!);

const sessionsOf = (userId: string) =>
  withDb((db) => db.select().from(schema.session).where(eq(schema.session.userId, userId)));

/** A press before React has taken an element over is lost. */
const ready = (locator: Locator) =>
  expect
    .poll(() =>
      locator.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

/* Visible only, here and below: while the page streams, React can hold a hidden second copy. */
const nameField = (page: Page) => page.getByLabel("Display name").filter({ visible: true });
const zoneList = (page: Page) => page.getByLabel("Choose a timezone from the full list");

/** The messages for lost saves. Next's route announcer is an alert too, outside this region. */
const messages = (page: Page) =>
  page.getByRole("region", { name: "Failed saves" }).getByRole("alert");
const tryAgain = (page: Page) => messages(page).getByRole("button", { name: "Try again" });

const isAt = (path: string) => (url: URL) => url.pathname === `/api/auth${path}`;

async function onSettings(page: Page): Promise<Account> {
  const userId = await signIn(page);
  await page.goto("/settings");
  const { name, timezone } = await userRow(userId);
  return { userId, name, timezone };
}

/** One message, naming the control. */
async function expectMessage(page: Page, label: string) {
  await expect(messages(page)).toHaveCount(1);
  await expect(messages(page).getByText(label, { exact: true })).toBeVisible();
}

interface Control {
  readonly label: string;
  /** Under `/api/auth`. */
  readonly path: string;
  /** Its screen, with the control ready to press. */
  arrive(page: Page): Promise<Account>;
  press(page: Page): Promise<unknown>;
  /** The control while its request is on its way. */
  busy(page: Page): Locator[];
  /** The failure is in its own place, and the control works again. */
  failed(page: Page, account: Account): Promise<void>;
  /** The reader's next go. */
  again(page: Page): Promise<unknown>;
  saved(page: Page, account: Account): Promise<void>;
  /** The server has done what was asked. */
  landed(account: Account): Promise<void>;
}

const NEW_NAME = "Another Name";
const NEW_ZONE = "Africa/Cairo";

const NAME: Control = {
  label: "Display name",
  path: "/update-user",
  async arrive(page) {
    const account = await onSettings(page);
    await ready(nameField(page));
    return account;
  },
  async press(page) {
    await nameField(page).fill(NEW_NAME);
    await button(page, "Save").click();
  },
  busy: (page) => [button(page, "Saving"), nameField(page)],
  async failed(page, account) {
    await expectMessage(page, "Display name");
    await expect(nameField(page)).toBeEnabled();
    await expect(nameField(page)).toHaveValue(account.name);
    await expect(button(page, "Save")).toBeDisabled();
    await nameField(page).fill("Not Sent");
    await expect(button(page, "Save")).toBeEnabled();
    await nameField(page).fill(account.name);
  },
  again: (page) => tryAgain(page).click(),
  async saved(page, account) {
    await expect(messages(page)).toHaveCount(0);
    await expect(nameField(page)).toBeEnabled();
    await expect(nameField(page)).toHaveValue(NEW_NAME);
    await NAME.landed(account);
  },
  async landed({ userId }) {
    expect((await userRow(userId)).name).toBe(NEW_NAME);
  },
};

const ZONE: Control = {
  label: "Timezone",
  path: "/update-user",
  async arrive(page) {
    const account = await onSettings(page);
    expect(account.timezone).not.toBe(NEW_ZONE);
    const full = button(page, "Choose from the full list");
    await ready(full);
    await full.click();
    await expect(zoneList(page)).toBeVisible();
    return account;
  },
  press: (page) => zoneList(page).selectOption(NEW_ZONE),
  busy: (page) => [button(page, "Saving"), zoneList(page)],
  async failed(page, account) {
    await expectMessage(page, "Timezone");
    await expect(zoneList(page)).toBeEnabled();
    await expect(zoneList(page)).toHaveValue(account.timezone);
    await expect(button(page, "Use this device's timezone")).toBeEnabled();
  },
  again: (page) => tryAgain(page).click(),
  async saved(page, account) {
    await expect(messages(page)).toHaveCount(0);
    await expect(zoneList(page)).toBeEnabled();
    await expect(zoneList(page)).toHaveValue(NEW_ZONE);
    await ZONE.landed(account);
  },
  async landed({ userId }) {
    expect((await userRow(userId)).timezone).toBe(NEW_ZONE);
  },
};

const OTHERS: Control = {
  label: "Sign out other devices",
  path: "/revoke-other-sessions",
  async arrive(page) {
    const account = await onSettings(page);
    await withDb((db) =>
      db.insert(schema.session).values({
        id: randomUUID(),
        token: randomUUID(),
        userId: account.userId,
        expiresAt: new Date(Date.now() + 1000 * 60 * 60),
      }),
    );
    expect(await sessionsOf(account.userId)).toHaveLength(2);
    await ready(button(page, "Sign out other devices"));
    return account;
  },
  press: (page) => button(page, "Sign out other devices").click(),
  busy: (page) => [button(page, "Signing out other devices")],
  async failed(page) {
    await expectMessage(page, "Sign out other devices");
    await expect(button(page, "Sign out other devices")).toBeEnabled();
    await expect(page.getByText("Other devices are signed out.")).toHaveCount(0);
  },
  again: (page) => tryAgain(page).click(),
  async saved(page, account) {
    await expect(messages(page)).toHaveCount(0);
    await expect(page.getByText("Other devices are signed out.")).toBeVisible();
    await OTHERS.landed(account);
  },
  async landed({ userId }) {
    expect(await sessionsOf(userId)).toHaveLength(1);
  },
};

const stillSignedIn = (page: Page) => page.getByRole("heading", { name: "You are still signed in" });

const SIGN_OUT: Control = {
  label: "Sign out",
  path: "/sign-out",
  async arrive(page) {
    const account = await onSettings(page);
    await ready(button(page, "Sign out"));
    return account;
  },
  press: (page) => button(page, "Sign out").click(),
  busy: (page) => [button(page, "Signing you out")],
  async failed(page) {
    await expect(stillSignedIn(page)).toBeVisible();
    await expect(button(page, "Sign out")).toBeEnabled();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(messages(page)).toHaveCount(0);
  },
  again: (page) => button(page, "Sign out").click(),
  async saved(page, account) {
    await expect(page).toHaveURL(/\/sign-in$/);
    await SIGN_OUT.landed(account);
  },
  async landed({ userId }) {
    expect(await sessionsOf(userId)).toEqual([]);
  },
};

const signInFailed = (page: Page) =>
  page.getByRole("heading", { name: "That did not sign you in" });

const SIGN_IN: Control = {
  label: "Continue with Google",
  path: "/sign-in/social",
  async arrive(page) {
    await page.context().clearCookies();
    await page.goto("/sign-in");
    await ready(button(page, "Continue with Google"));
    return { userId: "", name: "", timezone: "" };
  },
  press: (page) => button(page, "Continue with Google").click(),
  busy: (page) => [button(page, "Taking you to Google")],
  async failed(page) {
    await expect(signInFailed(page)).toBeVisible();
    await expect(button(page, "Continue with Google")).toBeEnabled();
    await expect(page).toHaveURL(/\/sign-in$/);
  },
  again: (page) => button(page, "Continue with Google").click(),
  async saved(page) {
    await expect(page).toHaveURL(/^https:\/\/accounts\.google\.com\//);
  },
  // Nothing of the reader's changes until Google sends them back.
  async landed() {},
};

/** The next request to `path`, held until the test answers it. Later ones go through. */
async function hold(page: Page, path: string) {
  let take!: (route: Route) => void;
  const held = new Promise<Route>((resolve) => (take = resolve));
  await page.route(isAt(path), (route) => take(route), { times: 1 });
  return held;
}

/** Presses, and looks at the control while the request is held. */
async function pressAndHold(page: Page, control: Control) {
  const held = hold(page, control.path);
  await control.press(page);
  const route = await held;
  for (const part of control.busy(page)) await expect(part).toBeDisabled();
  return route;
}

/** An answer cut short: its head promises more than comes before the connection closes. */
let cut: { readonly url: string; asked: number; close(): void };

test.beforeAll(async () => {
  const server = createServer((_request, response) => {
    cut.asked += 1;
    response.writeHead(200, { "content-type": "application/json", "content-length": "100" });
    response.write('{"status":', () => response.socket!.destroy());
  });
  // Any free port: the app's own server has the run's.
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cut = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/cut`,
    asked: 0,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
});
test.afterAll(() => cut.close());

test.beforeEach(async ({ page }) => {
  // Its requests carry an address of their own, so one test's sign-ins don't count against
  // another's.
  await page.setExtraHTTPHeaders({ "cf-connecting-ip": `198.51.${randomInt(256)}.${randomInt(256)}` });
  await page.route("https://accounts.google.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "Stopped at Google's address." }),
  );
});

/** Each way a press can fail. Every one ends with the failure on screen. */
const FAILURES: Record<string, (page: Page, control: Control, account: Account) => Promise<void>> = {
  "offline from the start": async (page, control, account) => {
    const lost = () => page.waitForEvent("requestfailed", (request) => isAt(control.path)(new URL(request.url())));
    await page.context().setOffline(true);
    const first = lost();
    await control.press(page);
    await first;
    await control.failed(page, account);
    // Still offline: a second failure says nothing new.
    const second = lost();
    await control.again(page);
    await second;
    await control.failed(page, account);
    await page.context().setOffline(false);
  },

  "the connection dropped": async (page, control) => {
    await (await pressAndHold(page, control)).abort();
  },

  "saved, and the answer lost": async (page, control, account) => {
    const route = await pressAndHold(page, control);
    const cookies = await page.context().cookies();
    expect((await route.fetch()).status()).toBe(200);
    // The browser never gets the answer, so it keeps the cookies it had.
    await page.context().clearCookies();
    await page.context().addCookies(cookies);
    await control.landed(account);
    await route.abort();
  },

  "the answer cut short": async (page, control) => {
    const route = await pressAndHold(page, control);
    const before = cut.asked;
    await route.continue({ url: cut.url });
    await expect.poll(() => cut.asked).toBe(before + 1);
  },

  "an answer that is an error": async (page, control) => {
    const route = await pressAndHold(page, control);
    await route.fulfill({ status: 500, contentType: "application/json", body: "{}" });
  },
};

/** What an exception would say. */
const TECHNICAL = /Failed to fetch|TypeError|NetworkError|ERR_|ECONN/;

for (const control of [NAME, ZONE, OTHERS, SIGN_OUT, SIGN_IN]) {
  for (const [how, fail] of Object.entries(FAILURES)) {
    test(`${control.label}, ${how}: says so, and works again`, async ({ page }) => {
      const account = await control.arrive(page);

      await fail(page, control, account);

      await control.failed(page, account);
      expect(await page.locator("body").innerText()).not.toMatch(TECHNICAL);

      await control.again(page);
      await control.saved(page, account);
    });
  }
}

/* A reload is another tab's first look. */
for (const [control, shows] of [
  [NAME, (page: Page) => expect(nameField(page)).toHaveValue(NEW_NAME)],
  [
    ZONE,
    (page: Page) =>
      expect(page.getByText(NEW_ZONE, { exact: true }).filter({ visible: true })).toBeVisible(),
  ],
] as const) {
  test(`${control.label}: after a lost answer a reload shows what was saved`, async ({ page }) => {
    const account = await control.arrive(page);
    await FAILURES["saved, and the answer lost"]!(page, control, account);
    await control.failed(page, account);

    await page.reload();

    await shows(page);
  });
}

/* ── One save of a control at a time ──────────────────────────────────────────────── */

for (const control of [NAME, ZONE, OTHERS]) {
  for (const running of ["Try again", "the control's own press"] as const) {
    test(`${control.label}: Try again does nothing while ${running} is saving`, async ({ page }) => {
      const account = await control.arrive(page);
      await FAILURES["the connection dropped"]!(page, control, account);
      await control.failed(page, account);
      const sent: Route[] = [];
      await page.route(isAt(control.path), (route) => void sent.push(route));

      await (running === "Try again" ? control.again(page) : control.press(page));
      for (const part of control.busy(page)) await expect(part).toBeDisabled();
      await tryAgain(page).click();

      await expect.poll(() => sent.length).toBeGreaterThan(0);
      await sent[0]!.continue();
      await control.saved(page, account);
      // A second request, had one been sent, gets no answer.
      for (const route of sent.slice(1)) await route.abort();
      expect(sent).toHaveLength(1);
      await control.saved(page, account);
    });
  }
}

test("Display name: Try again sends the name last pressed, not one only typed", async ({ page }) => {
  const account = await NAME.arrive(page);
  await FAILURES["the connection dropped"]!(page, NAME, account);
  await NAME.failed(page, account);

  await nameField(page).fill("Second Name");
  await page.route(isAt(NAME.path), (route) => route.abort(), { times: 1 });
  await button(page, "Save").click();
  await expect(nameField(page)).toHaveValue(account.name);
  await expect(messages(page)).toHaveCount(1);
  await nameField(page).fill("Only Typed");
  await tryAgain(page).click();

  await expect(messages(page)).toHaveCount(0);
  await expect(nameField(page)).toHaveValue("Second Name");
  expect((await userRow(account.userId)).name).toBe("Second Name");
});

/* ── Leaving Settings before the failure ──────────────────────────────────────────── */

async function leaveWhileSaving(page: Page, control: Control) {
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  const route = await pressAndHold(page, control);
  await page.getByRole("link", { name: "Library" }).filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/library/);
  await expect(button(page, "Sign out")).toHaveCount(0);
  const lost = page.waitForEvent("requestfailed", (request) => request === route.request());
  await route.abort();
  await lost;
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
}

for (const control of [NAME, ZONE, OTHERS]) {
  test(`${control.label}: a save lost after leaving Settings is said there`, async ({ page }) => {
    const account = await control.arrive(page);

    await leaveWhileSaving(page, control);
    await expectMessage(page, control.label);
    await control.again(page);

    await expect(messages(page)).toHaveCount(0);
    await control.landed(account);
    await expect(page).toHaveURL(/\/library/);
  });
}

test("Sign out: lost after leaving Settings, nothing is shown", async ({ page }) => {
  const account = await SIGN_OUT.arrive(page);

  await leaveWhileSaving(page, SIGN_OUT);

  await expect(stillSignedIn(page)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/library/);
  expect(await sessionsOf(account.userId)).toHaveLength(1);
});
