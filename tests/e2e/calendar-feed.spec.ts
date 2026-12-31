import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  devices,
  expect,
  test,
  webkit,
  type Browser,
  type BrowserContextOptions,
  type Page,
  type Route,
} from "@playwright/test";
import { eq } from "drizzle-orm";

import { asUserId, renewCalendarFeedToken } from "@/db/access";
import * as schema from "@/db/schema";

import { withDb } from "./support/ended-session";
import { seedFixtureSession } from "./support/fixture-session";
import { seedWatchingShow, seedWatchlistFilms } from "./support/fixture-library";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #366's browser property: the link Settings hands out is a working calendar with no
 * session behind it, and *Make a new link* kills the old one.
 *
 * Its own fixture account, for `up-next-restart.spec.ts`'s reason — the feed needs a show in
 * the library, and the shared account must stay empty.
 *
 * The feed is fetched by **path** against this suite's own server, never by the URL's
 * origin: Settings writes the URL against `BETTER_AUTH_URL`, which locally is the dev server
 * on :3000, not the build under test.
 *
 * The tests from *Coming up's two buttons* down are issue #777's. A link is the whole
 * credential, so this file keeps no trace and no snapshot of a failed page, and compares
 * links by their `mark`.
 */

/* The snapshot Playwright takes as a failed test's page closes. */
process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
test.use({ trace: "off" });

/* The one a failed locator assertion takes for itself, and any link in an error's words, such
   as the address of a request that got no answer. What a failure prints and saves is made from
   these errors. They are cleaned as each is recorded, and not in an `afterEach`: a test that
   runs out of time records the assertion it was waiting on after that has run. */
test.beforeEach(({}, testInfo) => {
  const withoutLink = (text?: string) =>
    text?.replace(/\/api\/calendar\/[^\s"'`<]+/g, "/api/calendar/…");
  const { errors } = testInfo;
  errors.push = (...recorded) => {
    for (const error of recorded) {
      delete error.errorContext;
      error.message = withoutLink(error.message);
      error.stack = withoutLink(error.stack);
    }
    return Array.prototype.push.apply(errors, recorded);
  };
});

/** Stands for a link in an assertion, so that a failure prints this and not the link. */
const mark = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 8);

let showName: string;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  ({ titleName: showName } = await seedWatchingShow(session.userId));

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "calendar-feed-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "calendar-feed-session.json") });

async function feedPath(page: Page): Promise<string> {
  // Visible only: while the page streams, React can hold a hidden second copy.
  const text = await page.getByTestId("calendar-feed-url").filter({ visible: true }).textContent();
  if (!URL.canParse(text ?? "")) throw new Error("What Settings shows is no link.");
  return new URL(text!).pathname;
}

test("the feed serves ICS without a session, and a new link kills the old one", async ({
  page,
  playwright,
  baseURL,
}) => {
  // A request context with no cookies at all — which is what a calendar app is.
  const app = await playwright.request.newContext({
    baseURL,
    storageState: { cookies: [], origins: [] },
  });

  await page.goto("/settings");
  await page.getByRole("button", { name: "Make a calendar link" }).click();
  await expect(page.getByTestId("calendar-feed-url")).toBeVisible();
  const first = await feedPath(page);

  const served = await app.get(first, { maxRedirects: 0 });
  expect(served.status()).toBe(200);
  expect(served.headers()["content-type"]).toContain("text/calendar");
  const body = await served.text();
  expect(body.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
  expect(body.replace(/\r\n /g, "")).toContain(`SUMMARY:${showName} — S1 E2`);

  await page.getByRole("button", { name: "Make a new link" }).click();
  await expect(page.getByText("New link made. The old one no longer works.")).toBeVisible();
  const second = await feedPath(page);
  expect(mark(second)).not.toBe(mark(first));

  expect((await app.get(first, { maxRedirects: 0 })).status()).toBe(404);
  expect((await app.get(second, { maxRedirects: 0 })).status()).toBe(200);

  // And the link survives a reload.
  await page.reload();
  expect(mark(await feedPath(page))).toBe(mark(second));

  await app.dispose();
});

/**
 * Issue #601: keyboard focus while a link is being made. *Make a calendar link* is
 * unmounted when the first link lands, and focus goes to *Copy link*; *Make a new link*
 * keeps it through its write. Each write is held in the route so the test looks at the
 * in-flight state itself (`aria-disabled`, one POST seen) before it checks focus, and a
 * second press while one runs must start no second write.
 *
 * The fixture account is shared with the test above, which may have left a link: this one
 * starts by making sure there is none, which needs a fresh account, so it makes its own.
 */
test("focus follows the keyboard: Copy link after the first link, and Make a new link keeps it", async ({
  browser,
  baseURL,
}) => {
  const session = await seedFixtureSession();
  await seedWatchingShow(session.userId);
  const stateFile = path.join(__dirname, ".auth", "calendar-feed-focus-session.json");
  writeFileSync(stateFile, JSON.stringify(toStorageState(session), null, 2));
  const context = await browser.newContext({ baseURL, storageState: stateFile });
  const own = await context.newPage();

  let posts = 0;
  let gate!: Promise<void>;
  let release!: () => void;
  const hold = () => {
    gate = new Promise<void>((resolve) => (release = resolve));
  };
  await own.route("**/settings", async (route) => {
    if (route.request().method() !== "POST" || !route.request().headers()["next-action"]) {
      return route.continue();
    }
    posts += 1;
    await gate;
    return route.continue();
  });

  await own.goto("/settings");
  const make = own.getByRole("button", { name: /^Make a calendar link$|^Making a link$/ });
  const copy = own.getByRole("button", { name: "Copy link" });
  const makeNew = own.getByRole("button", { name: /^Make a new link$|^Making a new link$/ });
  await expect(own.getByTestId("calendar-feed-url")).toHaveCount(0);

  hold();
  await make.focus();
  await own.keyboard.press("Enter");
  await expect(make).toHaveAttribute("aria-disabled", "true");
  await expect(make).toHaveText("Making a link");
  expect(posts).toBe(1);
  await expect(make).toBeFocused();
  await own.keyboard.press("Enter");
  release();
  await expect(own.getByTestId("calendar-feed-url")).toBeVisible();
  await expect(make).toHaveCount(0);
  await expect(copy).toBeFocused();
  expect(posts).toBe(1);

  hold();
  await makeNew.focus();
  await own.keyboard.press("Enter");
  await expect(makeNew).toHaveAttribute("aria-disabled", "true");
  await expect(makeNew).toHaveText("Making a new link");
  expect(posts).toBe(2);
  await expect(makeNew).toBeFocused();
  await own.keyboard.press("Space");
  release();
  await expect(own.getByText("New link made. The old one no longer works.")).toBeVisible();
  await expect(makeNew).toHaveText("Make a new link");
  await expect(makeNew).toBeFocused();
  expect(posts).toBe(2);

  await context.close();
});

/* ── Coming up's two buttons (issue #777) ───────────────────────────────────────────── */

/** A limit that only stops a hang. */
const PATIENCE = { timeout: 30_000 };

const NOTHING_OPENED =
  "Nothing opened? Copy the link and add it in your calendar app. " +
  "On Android, add it in Google Calendar on the web.";
const KEEP_IT = "Anyone with this link can see your dates, so keep it to yourself.";
const WOULDNT_COPY = "This browser wouldn't copy it. Select the link and copy it yourself.";

/** The mark of the path in a link, `https` or `webcal`; what is no link marks itself. */
const markOfLink = (link: string) => mark(URL.canParse(link) ? new URL(link).pathname : link);

/** The mark of the feed's path the database holds for this account, or `null` with none. */
async function standing(userId: string): Promise<string | null> {
  const [row] = await withDb((db) =>
    db
      .select({ token: schema.user.calendarFeedToken })
      .from(schema.user)
      .where(eq(schema.user.id, userId)),
  );
  return row!.token === null ? null : mark(`/api/calendar/${row!.token}.ics`);
}

/** What *Make a new link* does, without Settings. Returns the new link's mark. */
async function makeNewLink(userId: string): Promise<string> {
  await withDb((db) => renewCalendarFeedToken(asUserId(userId), db));
  return (await standing(userId))!;
}

/** A signed-in context of its own account, with `films` dates on Coming up. */
async function account(browser: Browser, baseURL: string | undefined, films = 1) {
  const session = await seedFixtureSession();
  if (films > 0) await seedWatchlistFilms(session.userId, films);
  const context = await browser.newContext({
    baseURL,
    storageState: toStorageState(session) as BrowserContextOptions["storageState"],
    permissions: ["clipboard-read", "clipboard-write"],
  });
  return { context, userId: session.userId };
}

const addButton = (page: Page) => page.getByRole("button", { name: "Add to my calendar" });
const copyButton = (page: Page) => page.getByRole("button", { name: /^(Copy link|Copied)$/ });
const buttonFor = (page: Page, kind: "add" | "copy") =>
  kind === "add" ? addButton(page) : copyButton(page);
const shownLink = (page: Page) => page.getByTestId("coming-up-calendar-link");
const message = (page: Page) => page.getByRole("alert").filter({ hasText: "Calendar link" });

/** Both buttons take a press again. */
async function answered(page: Page) {
  await expect(addButton(page)).toHaveAttribute("aria-disabled", "false", PATIENCE);
  await expect(copyButton(page)).toHaveAttribute("aria-disabled", "false");
}

/**
 * The addresses the page asked to have opened as `webcal://`. It is a stand-in for the
 * opening: Chromium says what was asked for, and no test here has an app to open it.
 */
async function webcalAsked(page: Page): Promise<string[]> {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Page.enable");
  const asked: string[] = [];
  devtools.on("Page.frameRequestedNavigation", (event) => {
    if (event.url.startsWith("webcal://")) asked.push(event.url);
  });
  return asked;
}

const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());
const setClipboard = (page: Page, text: string) =>
  page.evaluate((value) => navigator.clipboard.writeText(value), text);

/** The clipboard refuses every write, as a browser that won't copy does. */
const refuseClipboard = (page: Page) =>
  page.evaluate(() => {
    const refuse = () => Promise.reject(new DOMException("No.", "NotAllowedError"));
    navigator.clipboard.write = refuse;
    navigator.clipboard.writeText = refuse;
  });

/** Holds every server action Coming up sends from here on. */
async function holdAsks(page: Page) {
  const held: Route[] = [];
  let sent = 0;
  await page.route("**/coming-up", (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) return route.fallback();
    sent += 1;
    held.push(route);
  });
  return {
    sent: () => sent,
    next: async () => {
      await expect.poll(() => held.length, PATIENCE).toBeGreaterThan(0);
      return held.shift()!;
    },
  };
}

async function openComingUp(page: Page) {
  await page.goto("/coming-up");
  await expect(addButton(page)).toBeVisible(PATIENCE);
}

test("opening Coming up makes no link, and with nothing coming up there are no buttons", async ({
  browser,
  baseURL,
}) => {
  const full = await account(browser, baseURL);
  const page = await full.context.newPage();
  await openComingUp(page);
  await page.waitForLoadState("networkidle");
  await expect(copyButton(page)).toBeVisible();
  expect(await standing(full.userId)).toBeNull();
  await full.context.close();

  const empty = await account(browser, baseURL, 0);
  const bare = await empty.context.newPage();
  await bare.goto("/coming-up");
  await expect(bare.getByRole("heading", { name: "No release dates yet" })).toBeVisible(PATIENCE);
  await expect(addButton(bare)).toHaveCount(0);
  await expect(copyButton(bare)).toHaveCount(0);
  await empty.context.close();
});

for (const [first, second] of [
  ["add", "copy"],
  ["copy", "add"],
] as const) {
  test(`with no link, the second button waits for ${first} and then uses the same link`, async ({
    browser,
    baseURL,
  }) => {
    const { context, userId } = await account(browser, baseURL);
    const page = await context.newPage();
    const webcal = await webcalAsked(page);
    await openComingUp(page);
    await setClipboard(page, "before");
    const asks = await holdAsks(page);

    await buttonFor(page, first).focus();
    await page.keyboard.press("Enter");
    const ask = await asks.next();
    await expect(addButton(page)).toHaveAttribute("aria-disabled", "true");
    await expect(copyButton(page)).toHaveAttribute("aria-disabled", "true");
    await expect(buttonFor(page, first)).toBeFocused();
    await page.keyboard.press("Enter");
    await buttonFor(page, second).focus();
    await page.keyboard.press("Enter");
    await ask.continue();
    await answered(page);
    await expect(buttonFor(page, second)).toBeFocused();
    const made = (await standing(userId))!;
    expect(made).not.toBeNull();
    const got = async (kind: "add" | "copy") =>
      kind === "add" ? markOfLink(webcal.at(-1) ?? "") : markOfLink(await clipboard(page));
    await expect.poll(() => got(first), PATIENCE).toBe(made);
    // Nothing of the second button's happened.
    expect(webcal.length).toBe(first === "add" ? 1 : 0);
    if (first === "add") expect(mark(await clipboard(page))).toBe(mark("before"));

    // Pressed again, after the answer. A press made while waiting and not ignored would be
    // queued, and sent ahead of this one: this one's button would then not get its link.
    await page.keyboard.press("Enter");
    await (await asks.next()).continue();
    await answered(page);
    await expect.poll(() => got(second), PATIENCE).toBe(made);
    expect(asks.sent()).toBe(2);
    expect(await standing(userId)).toBe(made);
    await expect(buttonFor(page, second)).toBeFocused();
    await context.close();
  });
}

test("with a link already made, each button hands out that one, and the lines say what happened", async ({
  browser,
  baseURL,
}) => {
  const { context, userId } = await account(browser, baseURL);
  const made = await makeNewLink(userId);
  const page = await context.newPage();
  const webcal = await webcalAsked(page);
  await openComingUp(page);
  await setClipboard(page, "before");
  await expect(page.getByText(NOTHING_OPENED)).toHaveCount(0);
  await expect(page.getByText(KEEP_IT)).toHaveCount(0);

  await addButton(page).click();
  await expect.poll(() => webcal.length, PATIENCE).toBe(1);
  expect(markOfLink(webcal[0]!)).toBe(made);
  await expect(page.getByText(NOTHING_OPENED)).toBeVisible();

  await copyButton(page).click();
  await expect(copyButton(page)).toHaveAccessibleName("Copied", PATIENCE);
  await expect(page.getByText(KEEP_IT)).toBeVisible();
  // The first line stays: it says to do what was just done.
  await expect(page.getByText(NOTHING_OPENED)).toBeVisible();
  expect(markOfLink(await clipboard(page))).toBe(made);
  await expect(shownLink(page)).toHaveCount(0);
  expect(await standing(userId)).toBe(made);
  await context.close();
});

test("after Make a new link in another tab, both buttons use the new one", async ({
  browser,
  baseURL,
}) => {
  const { context, userId } = await account(browser, baseURL);
  const old = await makeNewLink(userId);
  const page = await context.newPage();
  const webcal = await webcalAsked(page);
  await openComingUp(page);
  await copyButton(page).click();
  await expect(copyButton(page)).toHaveAccessibleName("Copied", PATIENCE);
  expect(markOfLink(await clipboard(page))).toBe(old);

  const settings = await context.newPage();
  await settings.goto("/settings");
  await settings.getByRole("button", { name: "Make a new link" }).click();
  await expect(settings.getByText("New link made. The old one no longer works.")).toBeVisible(
    PATIENCE,
  );
  const renewed = (await standing(userId))!;
  expect(renewed).not.toBe(old);

  await page.bringToFront();
  await copyButton(page).click();
  await expect.poll(async () => markOfLink(await clipboard(page)), PATIENCE).toBe(renewed);
  await answered(page);
  await addButton(page).click();
  await expect.poll(() => webcal.length, PATIENCE).toBe(1);
  expect(markOfLink(webcal[0]!)).toBe(renewed);
  expect(await standing(userId)).toBe(renewed);
  await context.close();
});

test("two tabs pressed at once with no link make one", async ({ browser, baseURL }) => {
  const { context, userId } = await account(browser, baseURL);
  const one = await context.newPage();
  const webcal = await webcalAsked(one);
  await openComingUp(one);
  const two = await context.newPage();
  await openComingUp(two);
  const asksOfOne = await holdAsks(one);
  const asksOfTwo = await holdAsks(two);

  await addButton(one).click();
  await copyButton(two).click();
  const held = [await asksOfOne.next(), await asksOfTwo.next()];
  expect(await standing(userId)).toBeNull();
  await Promise.all(held.map((route) => route.continue()));
  await answered(one);
  await answered(two);

  const made = (await standing(userId))!;
  expect(made).not.toBeNull();
  await expect.poll(() => webcal.length, PATIENCE).toBe(1);
  expect(markOfLink(webcal[0]!)).toBe(made);
  expect(markOfLink(await clipboard(two))).toBe(made);
  await context.close();
});

test("Settings' Make a calendar link keeps a link Coming up has made since", async ({
  browser,
  baseURL,
}) => {
  const { context, userId } = await account(browser, baseURL);
  const settings = await context.newPage();
  await settings.goto("/settings");
  const make = settings.getByRole("button", { name: "Make a calendar link" });
  await expect(make).toBeVisible(PATIENCE);

  const page = await context.newPage();
  await openComingUp(page);
  await copyButton(page).click();
  await expect(copyButton(page)).toHaveAccessibleName("Copied", PATIENCE);
  const made = (await standing(userId))!;

  await settings.bringToFront();
  await make.click();
  const url = settings.getByTestId("calendar-feed-url");
  await expect(url).toBeVisible(PATIENCE);
  expect(markOfLink((await url.textContent()) ?? "")).toBe(made);
  expect(await standing(userId)).toBe(made);
  await context.close();
});

test("the clipboard is written inside the press, before the link has answered", async ({
  browser,
  baseURL,
}) => {
  const { context, userId } = await account(browser, baseURL);
  const page = await context.newPage();
  await openComingUp(page);
  await setClipboard(page, "before");
  await page.evaluate(() => {
    const write = navigator.clipboard.write.bind(navigator.clipboard);
    const calls: string[] = [];
    Object.assign(window, { calls });
    navigator.clipboard.write = (items) => {
      // `window.event` is set only while a handler of that event runs.
      calls.push(window.event?.type ?? "after the press");
      return write(items);
    };
  });
  const asks = await holdAsks(page);

  await copyButton(page).click();
  const ask = await asks.next();
  expect(await page.evaluate(() => (window as unknown as { calls: string[] }).calls)).toEqual([
    "click",
  ]);
  await expect(copyButton(page)).toHaveAccessibleName("Copy link");
  await ask.continue();
  await expect(copyButton(page)).toHaveAccessibleName("Copied", PATIENCE);
  expect(markOfLink(await clipboard(page))).toBe(await standing(userId));
  await context.close();
});

test("a clipboard that takes no promise is given the text", async ({ browser, baseURL }) => {
  const { context, userId } = await account(browser, baseURL);
  const page = await context.newPage();
  await openComingUp(page);
  await setClipboard(page, "before");
  await page.evaluate(() => Object.assign(window, { ClipboardItem: undefined }));

  await copyButton(page).click();
  await expect(copyButton(page)).toHaveAccessibleName("Copied", PATIENCE);
  expect(markOfLink(await clipboard(page))).toBe(await standing(userId));
  await context.close();
});

test("a refused copy shows the link to select, until the next press", async ({
  browser,
  baseURL,
}) => {
  const { context, userId } = await account(browser, baseURL);
  const page = await context.newPage();
  await openComingUp(page);
  await refuseClipboard(page);
  /* What is announced is what arrives in a region that was already there. */
  const announcers = page.getByRole("main").locator('[aria-live="polite"]');
  await announcers.evaluateAll((all) => all.forEach((one) => one.setAttribute("data-before", "")));

  await copyButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(shownLink(page)).toBeVisible(PATIENCE);
  await answered(page);
  const made = (await standing(userId))!;
  expect(markOfLink((await shownLink(page).textContent()) ?? "")).toBe(made);
  expect(await shownLink(page).evaluate((el) => getComputedStyle(el).userSelect)).toBe("all");
  await expect(page.getByText(WOULDNT_COPY)).toBeVisible();
  await expect(page.locator("[data-before]").filter({ hasText: WOULDNT_COPY })).toHaveCount(1);
  // The link itself is not read out.
  await expect(page.locator("[aria-live]").filter({ has: shownLink(page) })).toHaveCount(0);
  await expect(copyButton(page)).toHaveAccessibleName("Copy link");
  await expect(page.getByText(KEEP_IT)).toHaveCount(0);
  await expect(copyButton(page)).toBeFocused();

  const asks = await holdAsks(page);
  for (const next of [copyButton(page), addButton(page)]) {
    await next.click();
    const ask = await asks.next();
    // Gone at the press, before its answer.
    await expect(shownLink(page)).toHaveCount(0);
    await expect(page.getByText(WOULDNT_COPY)).toHaveCount(0);
    await ask.continue();
    await answered(page);
    if (next === copyButton(page)) continue;
    await copyButton(page).click();
    await (await asks.next()).continue();
    await expect(shownLink(page)).toBeVisible(PATIENCE);
  }
  await context.close();
});

for (const kind of ["add", "copy"] as const) {
  test(`a failed ${kind} raises one message, keeps focus, and Try again does it`, async ({
    browser,
    baseURL,
  }) => {
    const { context, userId } = await account(browser, baseURL);
    const page = await context.newPage();
    const webcal = await webcalAsked(page);
    await openComingUp(page);
    await setClipboard(page, "before");
    const asks = await holdAsks(page);

    // No answer at all.
    await buttonFor(page, kind).focus();
    await page.keyboard.press("Enter");
    await (await asks.next()).abort();
    await expect(message(page)).toContainText("That did not save", PATIENCE);
    await answered(page);
    await expect(buttonFor(page, kind)).toBeFocused();

    // A server that breaks. The one message is still the one.
    await page.keyboard.press("Enter");
    await (await asks.next()).fulfill({ status: 500, contentType: "text/plain", body: "" });
    await answered(page);
    await expect(message(page)).toHaveCount(1);
    await expect(buttonFor(page, kind)).toBeFocused();
    await expect(shownLink(page)).toHaveCount(0);
    await expect(page.getByText(NOTHING_OPENED)).toHaveCount(0);
    await expect(page.getByText(KEEP_IT)).toHaveCount(0);
    await expect(copyButton(page)).toHaveAccessibleName("Copy link");
    expect(webcal.length).toBe(0);
    expect(mark(await clipboard(page))).toBe(mark("before"));
    expect(await standing(userId)).toBeNull();

    await message(page).getByRole("button", { name: "Try again" }).click();
    await (await asks.next()).continue();
    await expect(message(page)).toHaveCount(0, PATIENCE);
    await answered(page);
    const made = (await standing(userId))!;
    if (kind === "add") {
      await expect.poll(() => webcal.length, PATIENCE).toBe(1);
      expect(markOfLink(webcal[0]!)).toBe(made);
      await expect(page.getByText(NOTHING_OPENED)).toBeVisible();
    } else {
      expect(markOfLink(await clipboard(page))).toBe(made);
      await expect(copyButton(page)).toHaveAccessibleName("Copied");
    }
    await context.close();
  });
}

/** Away by the sidebar, as a reader goes: the same document, so the press is still running. */
async function leave(page: Page) {
  await page.locator('aside nav[aria-label="Primary"] a[href="/up-next"]').click();
  await expect(page).toHaveURL(/\/up-next$/, PATIENCE);
  await expect(addButton(page)).toHaveCount(0);
}

test("a press the reader walks away from still copies or opens, and leaves them where they went", async ({
  browser,
  baseURL,
}) => {
  const { context, userId } = await account(browser, baseURL);
  const page = await context.newPage();
  const webcal = await webcalAsked(page);
  await openComingUp(page);
  await setClipboard(page, "before");
  const asks = await holdAsks(page);

  await copyButton(page).click();
  const copy = await asks.next();
  await leave(page);
  await copy.continue();
  await expect.poll(async () => (await clipboard(page)) !== "before", PATIENCE).toBe(true);
  expect(markOfLink(await clipboard(page))).toBe(await standing(userId));

  await page.goBack();
  await expect(addButton(page)).toBeVisible(PATIENCE);
  await addButton(page).click();
  const add = await asks.next();
  await leave(page);
  await add.continue();
  await expect.poll(() => webcal.length, PATIENCE).toBe(1);
  expect(markOfLink(webcal[0]!)).toBe(await standing(userId));
  await expect(page).toHaveURL(/\/up-next$/);
  await expect(message(page)).toHaveCount(0);
  await context.close();
});

test("a press that fails after the reader has left can still be tried from its message", async ({
  browser,
  baseURL,
}) => {
  const { context, userId } = await account(browser, baseURL);
  const page = await context.newPage();
  await openComingUp(page);
  await setClipboard(page, "before");
  const asks = await holdAsks(page);
  // The retry is sent from where the reader went.
  let retries = 0;
  await page.route("**/up-next", (route) => {
    const request = route.request();
    if (request.method() === "POST" && request.headers()["next-action"]) retries += 1;
    return route.fallback();
  });

  await copyButton(page).click();
  const ask = await asks.next();
  await leave(page);
  await ask.abort();
  await expect(message(page)).toBeVisible(PATIENCE);
  const tryAgain = message(page).getByRole("button", { name: "Try again" });
  await tryAgain.click();
  await expect(message(page)).toHaveCount(0, PATIENCE);
  expect(retries).toBe(1);
  expect(markOfLink(await clipboard(page))).toBe(await standing(userId));

  // And where the browser won't copy either, there is nowhere to show the link: the
  // message stays.
  await page.goBack();
  await expect(addButton(page)).toBeVisible(PATIENCE);
  await refuseClipboard(page);
  await copyButton(page).click();
  const second = await asks.next();
  await leave(page);
  await second.abort();
  await expect(message(page)).toBeVisible(PATIENCE);
  // A press while one runs is ignored, so a second retry sent means the first has ended.
  await expect
    .poll(async () => {
      await tryAgain.click();
      return retries;
    }, PATIENCE)
    .toBe(3);
  await expect(message(page)).toBeVisible();
  await context.close();
});

/**
 * Playwright's WebKit also lets a write made after the answer through, so this can't show
 * Safari's rule about the press: the test of the press, above, shows where the call is made.
 */
test("in WebKit, Safari's engine, the clipboard takes a link still on its way", async ({
  baseURL,
}) => {
  test.skip(!existsSync(webkit.executablePath()), "Playwright's WebKit is not installed here");
  const session = await seedFixtureSession();
  await seedWatchlistFilms(session.userId, 1);
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({
      ...devices["Desktop Safari"],
      baseURL,
      storageState: toStorageState(session) as BrowserContextOptions["storageState"],
    });
    const page = await context.newPage();
    await openComingUp(page);
    await page.evaluate(() => {
      const writeText = navigator.clipboard.writeText.bind(navigator.clipboard);
      Object.assign(window, { asText: 0 });
      navigator.clipboard.writeText = (text) => {
        (window as unknown as { asText: number }).asText += 1;
        return writeText(text);
      };
    });
    const asks = await holdAsks(page);

    await copyButton(page).click();
    await (await asks.next()).continue();
    await expect(copyButton(page)).toHaveAccessibleName("Copied", PATIENCE);
    await expect(shownLink(page)).toHaveCount(0);
    // The promise was taken: the text was not written again once the link had answered.
    expect(await page.evaluate(() => (window as unknown as { asText: number }).asText)).toBe(0);
  } finally {
    await browser.close();
  }
});
