import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Cookie, type Locator, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * An error looks like an error, not a button (spec #638, section 3; #641), as a browser
 * paints it: a failure that appears after a press has a `danger` line, a warning sign and
 * `text` words; its *Try again* is solid `text`; a destructive control keeps `text` words.
 * `tests/error-treatment.test.ts` holds the surfaces that can be drawn without a browser.
 *
 * Its own fixture account, and serial: the tests down to #659's share one list and one show.
 */

let show: SeededTitle;
const LIST = "Comfort shows";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  show = await seedShowWithSeason(session.userId, { episodes: 2, watched: [1] });

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "error-treatment-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "error-treatment-session.json") });

/** A colour token as this element resolves it, in the form computed styles come back in. */
const token = (element: Locator, name: string) =>
  element.evaluate((node, token) => {
    const probe = document.createElement("span");
    probe.style.color = `var(--color-${token})`;
    node.appendChild(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, name);

/** Every server action from here on fails on the wire, until the returned function is run. */
async function dropActions(page: Page): Promise<() => Promise<void>> {
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"]
      ? route.abort("failed")
      : route.fallback(),
  );
  return () => page.unroute("**/*");
}

/** The three cues: the line round `panel`, its one sign, and words that are `text`. */
async function expectError(panel: Locator, words: Locator) {
  await expect(words).toHaveCSS("color", await token(panel, "text"));
  const line = await panel.evaluate((node) => getComputedStyle(node).boxShadow);
  expect(line).toContain(await token(panel, "danger"));
  expect(line).toContain("inset");

  const sign = panel.locator("[data-warning-sign]");
  await expect(sign).toHaveCount(1);
  await expect(sign).toBeVisible();
  await expect(sign).toHaveAttribute("aria-hidden", "true");
  await expect(sign).toHaveCSS("stroke", await token(panel, "danger"));
}

/** A solid `text` button: `ground` words on `text`, and a change under a pointer. */
async function expectSolid(page: Page, button: Locator) {
  const text = await token(button, "text");
  await page.mouse.move(0, 0);
  await expect(button).toHaveCSS("background-color", text);
  await expect(button).toHaveCSS("color", await token(button, "ground"));

  await button.hover();
  await expect(button).not.toHaveCSS("background-color", text);
  await expect(button).toHaveCSS("color", await token(button, "ground"));
}

for (const scheme of ["light", "dark"] as const) {
  test(`a failed read in the list picker has all three cues, and Try again reads again (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`/titles/${show.libraryEntryId}`);

    const restore = await dropActions(page);
    await page.getByRole("button", { name: /^List: add / }).click();

    const dialog = page.getByRole("dialog");
    const panel = dialog.locator("section", { hasText: "This did not load" });
    await expect(panel).toBeVisible();
    await expectError(panel, panel.getByRole("heading", { name: "This did not load" }));
    const again = panel.getByRole("button", { name: "Try again" });
    await expectSolid(page, again);

    await restore();
    await again.click();
    await expect(panel).toBeHidden();
  });
}

test("a lost write raises one toast with all three cues and a solid Try again", async ({ page }) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await dropActions(page);

  await page.getByLabel("More actions").filter({ visible: true }).click();
  await page.getByRole("button", { name: "Give up on this show" }).click();

  const toast = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(toast).toBeVisible();
  await expectError(toast, toast.getByRole("heading", { name: "That did not save" }));
  const again = toast.getByRole("button", { name: "Try again" });
  await expectSolid(page, again);

  // A retry that fails again raises no second toast.
  const retried = page.waitForEvent("requestfailed");
  await again.click();
  await retried;
  await expect(toast).toHaveCount(1);
});

test("a failed sign-in has all three cues", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/sign-in?error=access_denied");

  const panel = page.locator("section", { hasText: "That did not sign you in" });
  await expectError(panel, panel.getByRole("heading", { name: "That did not sign you in" }));
  await context.close();
});

test("a duplicate list name is text with the sign, and the field keeps its danger line", async ({
  page,
}) => {
  await page.goto("/lists");
  const field = page.getByRole("textbox", { name: "List name" });
  await field.fill(LIST);
  await page.getByRole("button", { name: "New list" }).click();
  await expect(page.getByRole("link", { name: new RegExp(LIST) })).toBeVisible();

  await field.fill(LIST);
  await page.getByRole("button", { name: "New list" }).click();

  const error = page.getByRole("alert").filter({ hasText: "You already have a list called" });
  await expect(error).toBeVisible();
  await expect(error).toHaveCSS("color", await token(error, "text"));
  await expect(error.locator("[data-warning-sign]")).toHaveCSS("stroke", await token(error, "danger"));
  const well = field.locator("..");
  await expect
    .poll(() => well.evaluate((node) => getComputedStyle(node).boxShadow))
    .toContain(await token(well, "danger"));
});

test("a list name as long as the field takes, with no space in it, wraps inside the error", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/lists");
  const field = page.getByRole("textbox", { name: "List name" });
  const long = "W".repeat(60);
  await field.fill(long);
  await page.getByRole("button", { name: "New list" }).click();
  await expect(page.getByRole("link", { name: new RegExp(long) })).toBeVisible();
  await field.fill(long);
  await page.getByRole("button", { name: "New list" }).click();

  const error = page.getByRole("alert").filter({ hasText: "You already have a list called" });
  await expect(error).toContainText(long);
  await expect(error.locator("[data-warning-sign]")).toBeVisible();
  const box = await error.evaluate((node) => ({
    over: node.scrollWidth - node.clientWidth,
    right: node.getBoundingClientRect().right,
    lines: node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight),
  }));
  // The name really was too wide for one line.
  expect(box.lines).toBeGreaterThan(2);
  expect(box.over).toBeLessThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(390);
});

const openList = async (page: Page, name: string) => {
  await page.goto("/library?view=lists");
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
};

test("a destructive menu item has a danger icon and text words", async ({ page }) => {
  await openList(page, LIST);
  await page.getByLabel(`More for ${LIST}`).filter({ visible: true }).click();

  const item = page.getByRole("button", { name: "Delete list" });
  await expect(item).toHaveCSS("color", await token(item, "text"));
  await expect(item.locator("svg")).toHaveCSS("fill", await token(item, "danger"));

  // The dialog's own button: the line at rest, text words, and `sunk` under a pointer.
  await item.click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Delete list" });
  await expectDestructive(page, confirm);
});

test("renaming a list to a name already taken says so in text, with the sign", async ({ page }) => {
  await page.goto("/lists");
  await page.getByRole("textbox", { name: "List name" }).fill("Rainy days");
  await page.getByRole("button", { name: "New list" }).click();
  await expect(page.getByRole("link", { name: /Rainy days/ })).toBeVisible();
  await openList(page, "Rainy days");

  await page.getByLabel("More for Rainy days").filter({ visible: true }).click();
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "List name" }).fill(LIST);
  await page.getByRole("button", { name: "Save" }).click();

  const error = page.getByRole("alert").filter({ hasText: "You already have a list with that name." });
  await expect(error).toBeVisible();
  await expect(error).toHaveCSS("color", await token(error, "text"));
  await expect(error.locator("[data-warning-sign]")).toHaveCSS("stroke", await token(error, "danger"));
});

test("the take-off cross turns danger under a pointer, in both list views", async ({ page }) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await page.getByRole("button", { name: /^List: add / }).click();
  const added = page.waitForResponse((response) => response.request().method() === "POST");
  await page.getByRole("dialog").getByRole("button", { name: `Add to ${LIST}` }).click();
  await added;

  await openList(page, LIST);
  const takeOff = page.getByRole("button", { name: `Take ${show.titleName} off this list` });
  const cross = takeOff.locator("svg");
  for (const view of ["Icons", "List"]) {
    await page.getByRole("button", { name: view, exact: true }).click();
    await page.mouse.move(0, 0);
    await expect(cross).toHaveCSS("stroke", await token(takeOff, "dim"));
    await takeOff.hover();
    await expect(cross).toHaveCSS("stroke", await token(takeOff, "danger"));
  }
});

async function expectDestructive(page: Page, button: Locator) {
  const text = await token(button, "text");
  await page.mouse.move(0, 0);
  await expect(button).toHaveCSS("color", text);
  await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await button.evaluate((node) => getComputedStyle(node).boxShadow)).toContain(
    await token(button, "danger"),
  );

  await button.hover();
  await expect(button).toHaveCSS("background-color", await token(button, "sunk"));
  await expect(button).toHaveCSS("color", text);
}

test("the title menu's Remove has a danger icon, and its page's button keeps text words", async ({
  page,
}) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await page.getByLabel("More actions").filter({ visible: true }).click();

  const item = page.getByRole("link", { name: /Remove .* from your library/ });
  await expect(item).toHaveCSS("color", await token(item, "text"));
  await expect(item.locator("svg")).toHaveCSS("fill", await token(item, "danger"));

  await item.click();
  const remove = page.getByRole("button", { name: `Remove ${show.titleName}` });
  await expectDestructive(page, remove);

  // Its failure: all three cues, above the same button, which does not change.
  await dropActions(page);
  await remove.click();
  const panel = page.locator('section[role="alert"]', { hasText: "does not know whether" });
  await expectError(panel, panel.getByRole("heading"));
  await expect(panel.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("the watch menu's Unwatch has a danger icon and text words", async ({ page }) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await page
    .getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: /watched\. Change this watch$/ })
    .first()
    .click();

  const item = page.getByRole("dialog").getByRole("button", { name: /^Unwatch/ });
  const label = item.locator("span").first();
  await expect(label).toHaveCSS("color", await token(item, "text"));
  await expect(label.locator("svg")).toHaveCSS("fill", await token(item, "danger"));
});

test("delete account: the armed button keeps text words, and a failed delete has all three cues", async ({
  page,
}) => {
  await page.goto("/settings/delete-account");
  await page.getByRole("textbox").fill("delete");
  const button = page.getByRole("button", { name: "Delete my account" });
  await expect(button).toBeEnabled();
  await expectDestructive(page, button);

  await dropActions(page);
  await button.click();
  const panel = page.locator('section[role="alert"]', { hasText: "does not know whether your account" });
  await expectError(panel, panel.getByRole("heading"));
});

test("a failed sign-out has all three cues, above a button that does not change", async ({ page }) => {
  await page.goto("/settings");
  const button = page.getByRole("button", { name: "Sign out", exact: true });
  const rest = await button.getAttribute("class");
  await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 500, body: "{}" }));
  await button.click();

  const panel = page.locator('section[role="alert"]', { hasText: "You are still signed in" });
  await expectError(panel, panel.getByRole("heading"));
  await expect(button).toHaveAttribute("class", rest!);
});

/*
 * A dropped connection on Welcome or Import (#659). Each test below has its own account.
 *
 * The import ones send a real file to the real server, which looks every title up on TMDB.
 */

/** Only stops a hang: a chunk of the import is 25 TMDB lookups. */
const WIDE = 90_000;

async function signIn(page: Page, options?: Parameters<typeof seedFixtureSession>[0]) {
  const session = await seedFixtureSession(options);
  await page.context().clearCookies();
  await page.context().addCookies(toStorageState(session).cookies as Cookie[]);
  return session.userId;
}

async function withDb<T>(run: (db: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>) {
  const pool = createPool(requireDatabaseUrl());
  try {
    return await run(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

const answeredAt = (userId: string) =>
  withDb(async (db) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.id, userId));
    return row!.importOfferAnsweredAt;
  });

/** The session row goes and the browser keeps its cookie: what an expired session is. */
const endSessions = (userId: string) =>
  withDb(async (db) => {
    const gone = await db.delete(schema.session).where(eq(schema.session.userId, userId)).returning();
    expect(gone).toHaveLength(1);
  });

/** What this account holds, one item per row, so a row written twice shows. */
const written = (userId: string) =>
  withDb(async (db) => ({
    entries: (
      await db.select().from(schema.libraryEntry).where(eq(schema.libraryEntry.userId, userId))
    ).map((row) => row.titleId),
    watches: (await db.select().from(schema.watch).where(eq(schema.watch.userId, userId)))
      .map((row) => row.sourceKey)
      .sort(),
  }));

/** Hands each server action to `handle`, numbered from 1, until the next call replaces it. */
async function onActions(page: Page, handle: (route: Route, nth: number) => unknown) {
  await page.unroute("**/*");
  let nth = 0;
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"]
      ? handle(route, ++nth)
      : route.fallback(),
  );
}

const neverArrives = (route: Route) => route.abort("failed");

/** The server does the work and answers; the browser never gets the answer. */
async function answerLost(route: Route) {
  const response = await route.fetch({ timeout: WIDE });
  expect(await response.text()).toContain('"ok":true');
  await route.abort("failed");
}

const serverCrashes = (route: Route) =>
  route.fulfill({ status: 500, contentType: "text/plain", body: "boom-exception-text" });

/** The next action is held: `arrived` is its route, for the test to answer. */
async function holdAction(page: Page) {
  let held!: (route: Route) => void;
  const arrived = new Promise<Route>((resolve) => (held = resolve));
  await onActions(page, (route) => held(route));
  return { arrived };
}

/**
 * Records what the page hands to Sentry, and whether `failure` was ever on screen. Whether
 * there is a DSN is set here, not left to `.env`: without one nothing is reported at all.
 */
async function watchPage(page: Page, failure: string, { dsn = true } = {}) {
  await page.evaluate(({ failure, dsn }) => {
    const seen = { reports: [] as string[], failure: false };
    Object.assign(window, { seen });

    type Client = {
      getDsn: () => object | undefined;
      captureException: (error: unknown) => string;
    };
    type Carrier = { defaultCurrentScope: { getClient: () => Client } };
    const sentry = (window as unknown as { __SENTRY__: Record<string, unknown> }).__SENTRY__;
    const client = (sentry[sentry.version as string] as Carrier).defaultCurrentScope.getClient();
    client.getDsn = () => (dsn ? {} : undefined);
    client.captureException = (error) => String(seen.reports.push(String(error)));

    new MutationObserver(() => {
      if (document.body.textContent?.includes(failure)) seen.failure = true;
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
  }, { failure, dsn });
}

const seen = (page: Page) =>
  page.evaluate(() => (window as unknown as { seen: { reports: string[]; failure: boolean } }).seen);

async function expectSignIn(page: Page) {
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
}

const WELCOME_FAILURE = "That did not go through";
const IMPORT_FAILURE = "The import stopped";

const welcome = (page: Page) => ({
  bring: page.getByRole("button", { name: /^Bring(ing)? your library in/ }),
  empty: page.getByRole("button", { name: /^(Start with an empty|Setting up your) library/ }),
  panel: page.locator('section[role="alert"]', { hasText: WELCOME_FAILURE }),
});

async function expectWelcomeFailure(page: Page) {
  const { bring, empty, panel } = welcome(page);
  await expect(panel).toBeVisible();
  await expect(panel.locator("p").first()).toHaveText(
    "MediaSafe could not confirm your answer. Try again.",
  );
  await expectError(panel, panel.getByRole("heading"));
  await expect(bring).toHaveText("Bring your library in");
  await expect(bring).toBeEnabled();
  await expect(empty).toHaveText("Start with an empty library");
  await expect(empty).toBeEnabled();
  await expect(page).toHaveURL(/\/welcome$/);
}

test("Welcome: a request that never arrives, a crash and a refusal each show the failure and free both buttons", async ({
  page,
}) => {
  const userId = await signIn(page, { answeredImportOffer: false });
  await page.goto("/welcome");
  const { bring, empty, panel } = welcome(page);
  await expect(bring).toBeEnabled();
  await watchPage(page, WELCOME_FAILURE);

  // Still on its way: both buttons wait, and no failure yet.
  const held = await holdAction(page);
  await bring.click();
  const route = await held.arrived;
  await expect(bring).toHaveText("Bringing your library in");
  await expect(bring).toBeDisabled();
  await expect(empty).toBeDisabled();
  await expect(panel).toHaveCount(0);

  await neverArrives(route);
  await expectWelcomeFailure(page);
  await expect(panel).toContainText("Reference");
  expect((await seen(page)).reports).toHaveLength(1);
  expect((await seen(page)).failure).toBe(true);
  expect(await answeredAt(userId)).toBeNull();

  await onActions(page, serverCrashes);
  await bring.click();
  await expect.poll(async () => (await seen(page)).reports.length).toBe(2);
  await expectWelcomeFailure(page);
  await expect(page.locator("body")).not.toContainText("boom-exception-text");

  // A refusal is the server's own "not ok", written here over its real answer.
  await onActions(page, async (route) => {
    const response = await route.fetch();
    const body = await response.text();
    expect(body).toContain('{"ok":true}');
    await route.fulfill({ response, body: body.replace('{"ok":true}', '{"ok":false,"reference":"refused-ref"}') });
  });
  await bring.click();
  await expect(panel).toContainText("refused-ref");
  await expectWelcomeFailure(page);

  await page.unroute("**/*");
  await bring.click();
  await expect(page).toHaveURL(/\/import$/);
});

test("Welcome: an answer lost after the server saved it shows the failure, and a reload moves on", async ({
  page,
}) => {
  const userId = await signIn(page, { answeredImportOffer: false });
  await page.goto("/welcome");
  const { empty, panel } = welcome(page);
  await expect(empty).toBeEnabled();
  await watchPage(page, WELCOME_FAILURE, { dsn: false });

  await onActions(page, answerLost);
  await empty.click();
  await expectWelcomeFailure(page);
  // With no DSN there is no real reference, so none is shown.
  await expect(panel).not.toContainText("Reference");
  expect((await seen(page)).reports).toHaveLength(0);
  expect(await answeredAt(userId)).not.toBeNull();

  await page.unroute("**/*");
  await page.reload();
  await expect(page).toHaveURL(/\/library$/);
});

test("Welcome: when the next screen does not load after a saved answer, nothing is lost", async ({
  page,
}) => {
  const userId = await signIn(page, { answeredImportOffer: false });
  await page.goto("/welcome");
  const { empty } = welcome(page);
  await expect(empty).toBeEnabled();

  // The answer goes through; every page read after it is dropped.
  await page.route("**/*", (route) =>
    route.request().method() === "GET" ? route.abort("failed") : route.fallback(),
  );
  const dropped = page.waitForEvent("requestfailed");
  await empty.click();
  await dropped;
  await expect.poll(() => answeredAt(userId)).not.toBeNull();

  await page.unroute("**/*");
  // Retried: the app's own full-page load can still be on its way.
  await expect(async () => {
    await page.goto("/welcome");
    await expect(page).toHaveURL(/\/library$/);
  }).toPass({ timeout: WIDE });
});

test("Welcome: a session the server has ended goes to sign-in, with no failure and no report", async ({
  page,
}) => {
  const userId = await signIn(page, { answeredImportOffer: false });
  await page.goto("/welcome");
  const { bring } = welcome(page);
  await expect(bring).toBeEnabled();
  await watchPage(page, WELCOME_FAILURE);

  await endSessions(userId);
  await bring.click();

  await expectSignIn(page);
  expect(await seen(page)).toEqual({ reports: [], failure: false });
});

/* With no cookie the proxy answers the action, not `requireUserId()`: there is no redirect the
 * router reads, so it fails like any other call. A reload goes to sign-in. */
test("Welcome: a cookie that is gone shows the failure, and a reload goes to sign-in", async ({
  page,
}) => {
  const userId = await signIn(page, { answeredImportOffer: false });
  await page.goto("/welcome");
  const { bring } = welcome(page);
  await expect(bring).toBeEnabled();

  await page.context().clearCookies();
  await bring.click();
  await expectWelcomeFailure(page);
  expect(await answeredAt(userId)).toBeNull();

  await page.reload();
  await expectSignIn(page);
});

/* Two real shows with one watch each, and 24 ids TMDB does not have, so there are two chunks:
 * the first holds the first real show, the second holds only the last. The local database is
 * shared, so these are two nothing else seeds: a made-up row under a real id would have the
 * server refuse the chunk. */
const show1 = { tmdbId: 4613, episodeId: 334391 }; // Band of Brothers, S1E1
const show2 = { tmdbId: 61617, episodeId: 1018596 }; // Over the Garden Wall, S1E1

function importFile(shows: { tmdbId: number; episodeId: number }[], unknown = 0) {
  const title = (tmdbId: number) => ({ tmdb_id: tmdbId, kind: "show", abandoned: false });
  const [first, ...rest] = shows;
  return {
    name: "library.json",
    mimeType: "application/json",
    buffer: Buffer.from(
      JSON.stringify({
        source: "e2e",
        titles: [
          title(first!.tmdbId),
          ...Array.from({ length: unknown }, (_, i) => title(900_000_000 + i)),
          ...rest.map((show) => title(show.tmdbId)),
        ],
        watches: shows.map((show) => ({
          tmdb_id: show.tmdbId,
          tmdb_episode_id: show.episodeId,
          watched_at: null,
          key: `${show.episodeId}:1`,
        })),
      }),
    ),
  };
}

const twoChunks = () => importFile([show1, show2], 24);
const BOTH_WATCHES = [`${show1.episodeId}:1`, `${show2.episodeId}:1`].sort();

async function openImport(page: Page) {
  expect(
    process.env.TMDB_READ_ACCESS_TOKEN,
    "The import tests need TMDB_READ_ACCESS_TOKEN in .env: the server looks each title up on TMDB.",
  ).toBeTruthy();
  const userId = await signIn(page);
  await page.goto("/import");
  await expect(page.getByText("Choose your file")).toBeVisible();
  await watchPage(page, IMPORT_FAILURE);
  return userId;
}

const choose = (page: Page, file: ReturnType<typeof importFile>) =>
  page.locator('input[type="file"]').setInputFiles(file);

async function expectStopped(page: Page, counts: string) {
  const panel = page.locator("section", { hasText: IMPORT_FAILURE });
  await expect(panel).toBeVisible({ timeout: WIDE });
  await expect(panel.locator("p").first()).toHaveText(
    "Something went wrong partway through your file. What was already written stays written. Running it again is safe.",
  );
  await expectError(panel, panel.getByRole("heading", { name: IMPORT_FAILURE }));
  await expect(panel.getByRole("status")).toHaveText(counts);
  await expect(page.getByRole("heading", { name: "Importing your library" })).toHaveCount(0);
  return { panel, again: panel.getByRole("button", { name: "Try again" }) };
}

async function expectDone(page: Page, counts: string) {
  await expect(page.getByRole("heading", { name: "Import done" })).toBeVisible({ timeout: WIDE });
  await expect(page.getByRole("status")).toHaveText(counts);
}

test("Import: a request that never arrives stops the run, in the first chunk, a later one and on Try again", async ({
  page,
}) => {
  test.setTimeout(5 * WIDE);
  const userId = await openImport(page);

  // Still on its way: the run is on screen, and no failure yet.
  const held = await holdAction(page);
  await choose(page, twoChunks());
  const route = await held.arrived;
  const running = page.getByRole("heading", { name: "Importing your library" });
  await expect(running).toBeVisible();
  await expect(page.getByRole("heading", { name: IMPORT_FAILURE })).toHaveCount(0);

  await neverArrives(route);
  const first = await expectStopped(page, "0 of 26 titles · 0 watches · 0 marked dropped");
  await expect(first.panel).toContainText("Reference");
  expect((await seen(page)).reports).toHaveLength(1);
  expect((await seen(page)).failure).toBe(true);
  expect((await written(userId)).entries).toHaveLength(0);

  await onActions(page, (route, nth) => (nth === 2 ? neverArrives(route) : route.fallback()));
  await first.again.click();
  const later = await expectStopped(page, "1 of 26 titles · 1 watches · 0 marked dropped");
  expect((await written(userId)).entries).toHaveLength(1);

  // A new run counts from zero, so the failed one shows nothing added.
  await onActions(page, neverArrives);
  await later.again.click();
  await expect.poll(async () => (await seen(page)).reports.length).toBe(3);
  const retried = await expectStopped(page, "0 of 26 titles · 0 watches · 0 marked dropped");

  await onActions(page, serverCrashes);
  await retried.again.click();
  await expect.poll(async () => (await seen(page)).reports.length).toBe(4);
  const crashed = await expectStopped(page, "0 of 26 titles · 0 watches · 0 marked dropped");
  await expect(page.locator("body")).not.toContainText("boom-exception-text");

  await page.unroute("**/*");
  await crashed.again.click();
  await expectDone(page, "1 of 26 titles · 1 watches · 0 marked dropped");
  const held2 = await written(userId);
  expect(held2.entries).toHaveLength(2);
  expect(held2.watches).toEqual(BOTH_WATCHES);
});

test("Import: an answer lost after the server saved it stops the run, and Try again writes nothing twice", async ({
  page,
}) => {
  test.setTimeout(5 * WIDE);
  const userId = await openImport(page);

  await onActions(page, (route, nth) => (nth === 2 ? answerLost(route) : route.fallback()));
  await choose(page, twoChunks());
  const stopped = await expectStopped(page, "1 of 26 titles · 1 watches · 0 marked dropped");
  // The server did save the chunk whose answer never came back.
  expect((await written(userId)).watches).toEqual(BOTH_WATCHES);

  await page.unroute("**/*");
  await stopped.again.click();
  await expectDone(page, "0 of 26 titles · 0 watches · 0 marked dropped");
  const after = await written(userId);
  expect(after.entries).toHaveLength(2);
  expect(new Set(after.entries).size).toBe(2);
  expect(after.watches).toEqual(BOTH_WATCHES);
});

test("Import: a refused chunk says the same sentence", async ({ page }) => {
  test.setTimeout(3 * WIDE);
  await openImport(page);

  // A watch of an episode its show does not have: the server refuses the whole chunk.
  await choose(page, importFile([{ tmdbId: show1.tmdbId, episodeId: 999_999_999 }]));
  await expectStopped(page, "0 of 1 titles · 0 watches · 0 marked dropped");

  // A reload starts over from a freshly chosen file.
  await page.reload();
  await expect(page.getByText("Choose your file")).toBeVisible();
});

test("Import: a session the server has ended goes to sign-in, with no failure and no report", async ({
  page,
}) => {
  test.setTimeout(3 * WIDE);
  const userId = await openImport(page);

  // Ended between the first chunk and the second.
  await onActions(page, async (route, nth) => {
    if (nth === 2) await endSessions(userId);
    await route.fallback();
  });
  await choose(page, twoChunks());

  await expect(page).toHaveURL(/\/sign-in$/, { timeout: WIDE });
  await expectSignIn(page);
  expect(await seen(page)).toEqual({ reports: [], failure: false });
  expect((await written(userId)).entries).toHaveLength(1);
});

test("Import: a cookie that is gone stops the run, and a reload goes to sign-in", async ({ page }) => {
  test.setTimeout(3 * WIDE);
  const userId = await openImport(page);

  await onActions(page, async (route, nth) => {
    // Gone between the first chunk and the second.
    if (nth === 2) await page.context().clearCookies();
    await route.fallback();
  });
  await choose(page, twoChunks());

  await expectStopped(page, "1 of 26 titles · 1 watches · 0 marked dropped");
  expect((await written(userId)).entries).toHaveLength(1);

  await page.unroute("**/*");
  await page.reload();
  await expectSignIn(page);
});
