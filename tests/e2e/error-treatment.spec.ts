import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import {
  LOST_CHANGE,
  endSessions,
  expectSignIn,
  seen,
  signIn,
  watchPage,
  withDb,
} from "./support/ended-session";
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

  await page.getByRole("main").getByRole("button", { name: "Watching", exact: true }).click();
  await page.getByRole("main").getByRole("menuitem", { name: "Stop watching" }).click();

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
  const session = await seedFixtureSession();
  await page.context().addCookies([{ ...session.cookie, domain: "localhost" }]);
  const listName = "Undo list";
  const titles = await Promise.all([
    seedShowWithSeason(session.userId, { name: "First show", episodes: 2, watched: [1] }),
    seedShowWithSeason(session.userId, { name: "Second show", episodes: 2, watched: [1] }),
  ]);
  await page.goto("/lists");
  await page.getByRole("textbox", { name: "List name" }).fill(listName);
  await page.getByRole("button", { name: "New list" }).click();
  await expect(page.getByRole("link", { name: new RegExp(listName) })).toBeVisible();
  for (const title of titles) {
    await page.goto(`/titles/${title.libraryEntryId}`);
    await page.getByRole("button", { name: /^List: add / }).click();
    const added = page.waitForResponse((response) => response.request().method() === "POST");
    await page.getByRole("dialog").getByRole("button", { name: `Add to ${listName}` }).click();
    await added;
  }

  await openList(page, listName);
  const takeOff = page.getByRole("button", { name: "Take First show off this list" });
  const cross = takeOff.locator("svg");
  for (const view of ["Icons", "List"]) {
    await page.getByRole("button", { name: view, exact: true }).click();
    await page.mouse.move(0, 0);
    await expect(cross).toHaveCSS("stroke", await token(takeOff, "dim"));
    await takeOff.hover();
    await expect(cross).toHaveCSS("stroke", await token(takeOff, "danger"));
  }

  const bar = page.locator("[data-undo-bar]");
  const first = page.getByRole("button", { name: "Reorder First show, position 1 of 2" });
  const second = page.getByRole("button", { name: "Reorder First show, position 2 of 2" });
  await expect(first).toBeVisible();
  const restore = await dropActions(page);
  await takeOff.click();
  const alert = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("First show");
  await expect(first).toBeVisible();
  await expect(bar).toHaveCount(0);
  await restore();

  const reordered = page.waitForResponse((response) => response.request().method() === "POST");
  await first.press("ArrowDown");
  await reordered;
  await expect(second).toBeVisible();

  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(takeOff).toHaveCount(0);
  await expect(bar).toContainText(`Taken off ${listName}`);
  await expect(alert).toHaveCount(0);
  const responses: string[] = [];
  page.on("response", (response) => {
    if (response.request().method() === "POST") responses.push(response.url());
  });
  await bar.getByRole("button", { name: "Undo" }).click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("main")).toBeFocused();
  await expect(takeOff).toBeVisible();
  await expect.poll(() => responses.length).toBe(1);
  await page.reload();
  await expect(second).toBeVisible();
});

test("a title's Try again still takes it off after the reader has left the list", async ({ page }) => {
  const userId = await signIn(page);
  const shows = [
    await seedShowWithSeason(userId, { name: "First show", episodes: 2, watched: [1] }),
    await seedShowWithSeason(userId, { name: "Second show", episodes: 2, watched: [1] }),
  ];
  await withDb(async (db) => {
    const [list] = await db.insert(schema.list).values({ userId, name: "Leaving list" }).returning();
    for (const [index, show] of shows.entries()) {
      const [entry] = await db
        .select()
        .from(schema.libraryEntry)
        .where(eq(schema.libraryEntry.id, show.libraryEntryId));
      await db.insert(schema.listMembership)
        .values({ userId, listId: list!.id, titleId: entry!.titleId, position: index + 1 });
    }
  });

  await openList(page, "Leaving list");
  const takeOff = page.getByRole("button", { name: "Take First show off this list" });
  const held = await holdAction(page);
  await takeOff.click();
  const route = await held.arrived;
  await page.getByRole("link", { name: "Library", exact: true }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Leaving list" })).toHaveCount(0);

  await neverArrives(route);
  const alert = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(alert).toContainText("First show");

  let sent = 0;
  await onActions(page, (action, nth) => {
    sent = nth;
    return action.fallback();
  });
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toHaveCount(0);
  const bar = page.locator("[data-undo-bar]");
  await expect(bar).toContainText("First show");
  await expect(bar).toContainText("Taken off Leaving list");
  expect(sent).toBe(1);

  await openList(page, "Leaving list");
  await expect(page.getByRole("button", { name: "Take Second show off this list" })).toBeVisible();
  await expect(takeOff).toHaveCount(0);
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
  await page.getByRole("main").getByRole("button", { name: "Watching", exact: true }).click();

  const item = page.getByRole("main").getByRole("menuitem", { name: /Remove .* from your library/ });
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

const answeredAt = (userId: string) =>
  withDb(async (db) => {
    const [row] = await db.select().from(schema.user).where(eq(schema.user.id, userId));
    return row!.importOfferAnsweredAt;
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
  await expect(page.getByText(LOST_CHANGE)).toBeVisible();
  expect(await seen(page)).toEqual({ reports: [], failure: false });
});

/* With no cookie the gate answers the action with the same redirect (#669). */
test("Welcome: a cookie that is gone goes to sign-in, with no failure and no report", async ({
  page,
}) => {
  const userId = await signIn(page, { answeredImportOffer: false });
  await page.goto("/welcome");
  const { bring } = welcome(page);
  await expect(bring).toBeEnabled();
  await watchPage(page, [WELCOME_FAILURE, "That did not save"]);

  await page.context().clearCookies();
  await bring.click();

  await expectSignIn(page);
  await expect(page.getByText(LOST_CHANGE)).toBeVisible();
  await expect(page.getByText("That did not save")).toHaveCount(0);
  expect(await seen(page)).toEqual({ reports: [], failure: false });
  expect(await answeredAt(userId)).toBeNull();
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
  await expect(page.getByRole("main").getByRole("status")).toHaveText(counts);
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
  await expect(page.getByText(LOST_CHANGE)).toBeVisible();
  expect(await seen(page)).toEqual({ reports: [], failure: false });
  expect((await written(userId)).entries).toHaveLength(1);
});

test("Import: a cookie that is gone goes to sign-in, keeping the chunk already saved", async ({
  page,
}) => {
  test.setTimeout(3 * WIDE);
  const userId = await openImport(page);
  await watchPage(page, [IMPORT_FAILURE, "That did not save"]);

  let sent = 0;
  await onActions(page, async (route, nth) => {
    sent = nth;
    // Gone between the first chunk and the second.
    if (nth === 2) await page.context().clearCookies();
    await route.fallback();
  });
  await choose(page, twoChunks());

  await expect(page).toHaveURL(/\/sign-in$/, { timeout: WIDE });
  await expectSignIn(page);
  await expect(page.getByText(LOST_CHANGE)).toBeVisible();
  await expect(page.getByText("That did not save")).toHaveCount(0);
  expect(await seen(page)).toEqual({ reports: [], failure: false });
  expect(sent).toBe(2);
  expect((await written(userId)).entries).toHaveLength(1);
});

test("Undo keeps its room while failed saves scroll", async ({ page }) => {
  test.setTimeout(120_000);
  const session = await seedFixtureSession();
  await page.context().addCookies([{
    ...session.cookie, domain: "localhost",
  }]);
  const titleName = "W".repeat(96);
  const title = await seedShowWithSeason(session.userId, {
    name: titleName,
    episodeName: "<>" + "M".repeat(120),
    episodes: 8,
    watched: [1],
  });
  const sizes = [
    { width: 390, height: 664 },
    { width: 844, height: 390 },
    { width: 640, height: 360 },
    { width: 1360, height: 900 },
  ];
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(sizes[3]);
  await page.goto(`/titles/${title.libraryEntryId}`);

  const alerts = page.getByRole("alert").filter({ hasText: "That did not save" });
  const episode = (n: number) => page.getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: new RegExp(`^Mark Season 1, Episode ${n} —`) });
  const restore = await dropActions(page);
  for (const n of [2, 3, 4, 5, 6]) {
    await episode(n).press("Enter");
    await expect(alerts).toHaveCount(n - 1);
    await expect(episode(n)).toBeVisible();
  }
  await restore();
  const failures = page.getByRole("region", { name: "Failed saves" });
  await page.setViewportSize(sizes[2]);
  const heightWithoutUndo = await failures.evaluate((node) => node.clientHeight);
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  const mark = episode(8);
  await mark.press("Enter");
  await expect(mark).toHaveCount(0);

  const bar = page.locator("[data-undo-bar]");
  const undo = bar.getByRole("button", { name: "Undo", exact: true });
  const also = bar.getByRole("button", { name: "Also mark 6 earlier" });
  await expect(bar).toContainText(titleName);
  await expect(page.getByRole("status").filter({ hasText: titleName })).toHaveCount(1);
  expect(await failures.evaluate((node) => node.clientHeight)).toBeLessThan(heightWithoutUndo);
  const snapshots = process.env.UNDO_SCREENSHOTS;

  for (const count of [5, 2, 1, 0]) {
    for (const size of sizes) {
      await page.setViewportSize(size);
      const tabs = page.locator("nav.phone-tab-bar");
      await expect(alerts).toHaveCount(count);
      await expect(bar).toHaveCount(1);
      await expect(bar).toBeInViewport({ ratio: 1 });
      await expect(undo).toBeInViewport({ ratio: 1 });
      await expect(undo).toBeEnabled();
      await expect(also).toBeInViewport({ ratio: 1 });

      const box = (await bar.boundingBox())!;
      const button = (await undo.boundingBox())!;
      expect((await also.boundingBox())!.y).toBeGreaterThanOrEqual(button.y + button.height);
      // The title and what happened are one line each, and the title is longer than its own.
      expect(
        await bar.locator("p").evaluateAll((names) =>
          names.map((name) =>
            Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)),
          ),
        ),
      ).toEqual([1, 1]);
      expect(
        await bar.locator("p").first().evaluate((name) => name.scrollWidth > name.clientWidth),
      ).toBe(true);
      const floor = size.width < 1024 ? (await tabs.boundingBox())!.y : size.height;
      expect(box.y + box.height).toBeLessThan(floor);
      if (count > 0) {
        const failed = (await failures.boundingBox())!;
        expect(box.y + box.height).toBeLessThan(failed.y);
        expect(failed.y + failed.height).toBeLessThanOrEqual(floor);
      } else if (size.width < 1024) {
        expect(floor - box.y - box.height).toBeCloseTo(12);
      }
      // Check both hit testing and horizontal containment without letting click auto-scroll.
      expect(await undo.evaluate((node) => {
        const rect = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
      })).toBe(true);
      expect(await bar.evaluate((node) => node.scrollWidth)).toBeLessThanOrEqual(Math.ceil(box.width));
      if (count === 5 || size.width === 390 || size.width === 1360) {
        if (snapshots) await page.screenshot({ path: path.join(snapshots, `failures-${count}-${size.width}.png`) });
      }
    }

    if (count === 5) {
      await page.setViewportSize(sizes[2]);
      const scrollTop = () => failures.evaluate((node) => node.scrollTop);
      const observeScroll = async () => {
        await failures.evaluate((node) => node.scrollTo({ top: 0, behavior: "instant" }));
        await expect.poll(scrollTop).toBe(0);
        await failures.evaluate((node) => {
          node.removeAttribute("data-scroll-ended");
          function ended() {
            if (node.scrollTop === 0) return;
            node.setAttribute("data-scroll-ended", "true");
            node.removeEventListener("scrollend", ended);
          }
          node.addEventListener("scrollend", ended);
        });
      };
      const expectScrolled = async () => {
        await expect(failures).toHaveAttribute("data-scroll-ended", "true");
        expect(await scrollTop()).toBeGreaterThan(0);
      };
      expect(await failures.evaluate((node) => node.scrollHeight > node.clientHeight)).toBe(true);
      await observeScroll();
      await page.mouse.move(100, (await failures.boundingBox())!.y + 12);
      await page.mouse.wheel(0, 300);
      await expectScrolled();
      await failures.focus();
      await expect(failures).toBeFocused();
      await observeScroll();
      await page.keyboard.press("PageDown");
      await expectScrolled();
      await observeScroll();
      const client = await page.context().newCDPSession(page);
      const y = Math.floor((await failures.boundingBox())!.y + 70);
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart", touchPoints: [{ x: 100, y }],
      });
      for (const dy of [12, 28, 50]) {
        await client.send("Input.dispatchTouchEvent", {
          type: "touchMove", touchPoints: [{ x: 100, y: y - dy }],
        });
      }
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await client.detach();
      await expectScrolled();
      if (snapshots) {
        await page.screenshot({ path: path.join(snapshots, "landscape-scrolled.png") });
      }
      await failures.focus();
      for (const alert of await alerts.all()) {
        for (const name of ["Try again", "Dismiss"]) {
          await page.keyboard.press("Tab");
          const control = alert.getByRole("button", { name });
          await expect(control).toBeFocused();
          await expect(control).toBeInViewport();
        }
      }
    }

    const dismissals = count === 5 ? 3 : count > 0 ? 1 : 0;
    for (let i = 0; i < dismissals; i += 1) {
      await alerts.first().getByRole("button", { name: "Dismiss" }).click();
      // Progress the exit animation, leaving the six-second offer well within its window.
      await page.clock.runFor(300);
      await expect(alerts).toHaveCount(count - i - 1);
    }
  }

  await page.setViewportSize(sizes[0]);
  const box = (await bar.boundingBox())!;
  const beside = { x: 5, y: box.y + box.height / 2 };
  await page.evaluate(({ x, y }) => {
    document.querySelector("main")!.addEventListener("click", () => {
      document.querySelector("main")!.dataset.pressedBesideUndo = "true";
    }, { once: true });
    const target = document.elementFromPoint(x, y);
    if (!target?.closest("main")) throw new Error("No page content beside Undo");
  }, beside);
  await page.mouse.click(beside.x, beside.y);
  await expect(page.getByRole("main")).toHaveAttribute("data-pressed-beside-undo", "true");

  const undone = page.waitForResponse((response) => response.request().method() === "POST");
  await undo.click();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("main")).toBeFocused();
  await expect(mark).toBeVisible();
  await expect(mark).toBeEnabled();
  await undone;
  await page.reload();
  await expect(mark).toBeEnabled();
});

for (const [length, name, episodeName] of [
  ["short", "Severance", "Good News About Hell"],
  ["long", "W".repeat(96), "M".repeat(120)],
] as const) {
  test(`at 200% text the bar's buttons are whole and can be pressed, with a ${length} name`, async ({
    page,
  }) => {
    const userId = await signIn(page);
    const show = await seedShowWithSeason(userId, { name, episodeName, episodes: 130, watched: [1] });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.goto(`/titles/${show.libraryEntryId}`);
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 1000));
    const bar = page.locator("[data-undo-bar]");
    const buttons = [
      bar.getByRole("button", { name: /^Also mark \d+ earlier$/ }),
      bar.getByRole("button", { name: "Undo", exact: true }),
    ];
    // Its last row is the most it can offer to mark.
    await page.getByRole("region", { name: "Episodes" })
      .getByRole("button", { name: /^Mark Season 1, Episode 130 —/ }).press("Enter");
    await expect(buttons[0]).toHaveText("Also mark 128 earlier");

    for (const percent of [100, 200]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = `${size}%`;
      }, percent);
      for (const size of [{ width: 390, height: 664 }, { width: 640, height: 360 }]) {
        await page.setViewportSize(size);
        await expect(bar).toBeInViewport({ ratio: 1 });
        const box = (await bar.boundingBox())!;
        const tabs = await page.locator("nav.phone-tab-bar").evaluate(
          (nav) => parseFloat(getComputedStyle(nav).getPropertyValue("--tab-bar-height")) || 0,
        );
        expect(box.y + box.height).toBeLessThanOrEqual(size.height - tabs);
        for (const button of buttons) {
          await expect(button).toBeInViewport({ ratio: 1 });
          const { missed, words } = await button.evaluate((node) => {
            const own = node.getBoundingClientRect();
            const at = (x: number, y: number) => node.contains(document.elementFromPoint(x, y));
            const middle = { x: own.x + own.width / 2, y: own.y + own.height / 2 };
            return {
              missed: [
                at(own.left + 2, middle.y), at(own.right - 2, middle.y),
                at(middle.x, own.top + 2), at(middle.x, own.bottom - 2),
              ].filter((hit) => !hit).length,
              words: node.scrollWidth - node.clientWidth,
            };
          });
          expect(missed).toBe(0);
          expect(words).toBeLessThanOrEqual(0);
        }
        const [also, undo] = await Promise.all(buttons.map(async (one) => (await one.boundingBox())!));
        expect(also!.y).toBeGreaterThanOrEqual(undo!.y + undo!.height);
        // The words gave way, and some of them are still there to read.
        expect((await bar.locator("p").first().boundingBox())!.width).toBeGreaterThan(40);
      }
    }
  });
}

test("Undo clears the desktop selection bar and restores keyboard focus on expiry", async ({ page }) => {
  test.setTimeout(60_000);
  const session = await seedFixtureSession();
  await page.context().addCookies([{ ...session.cookie, domain: "localhost" }]);
  const show = await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "light" });
  await page.goto(`/titles/${show.libraryEntryId}`);
  const primary = page.getByRole("link", { name: "Library", exact: true }).filter({ visible: true });
  const mark = page.getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: /^Mark Season 1, Episode 2 —/ });
  const bar = page.locator("[data-undo-bar]");
  const undo = bar.getByRole("button", { name: "Undo", exact: true });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await mark.click();
  await expect(bar).toContainText(show.titleName);
  await primary.click();
  await page.getByRole("link", { name: /in Watching, see all/i }).click();
  const cell = page.getByRole("button", { name: new RegExp(show.titleName) });
  await expect(cell).toHaveClass(/\bselect-none\b/);
  await cell.click({ trial: true });
  await expect(cell).toBeVisible();
  const cellBox = (await cell.boundingBox())!;
  await page.mouse.move(cellBox.x + cellBox.width / 2, cellBox.y + cellBox.height / 2);
  await page.mouse.down();
  await expect(cell).toHaveAttribute("data-holding", "true");
  await page.clock.runFor(500);
  await expect(cell).toHaveAttribute("aria-pressed", "true");
  await page.mouse.up();
  const selection = page.getByRole("navigation", { name: "Selected titles" });
  await expect(selection).toBeVisible();
  const box = (await bar.boundingBox())!;
  expect(box.y + box.height).toBeLessThan((await selection.boundingBox())!.y);
  if (process.env.UNDO_SCREENSHOTS) {
    await page.screenshot({ path: path.join(process.env.UNDO_SCREENSHOTS, "desktop-selection.png") });
  }

  await selection.getByRole("button", { name: "Done" }).click();
  await page.clock.runFor(300);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await primary.focus();
    for (let i = 0; i < 24; i += 1) {
      await page.keyboard.press("Tab");
      if (await undo.evaluate((button) => button === document.activeElement)) break;
    }
    await expect(undo).toBeFocused();
    await expect(undo).toHaveCSS("outline-color", await token(bar, "text"));
    await expect(undo).toHaveCSS("outline-width", "2px");
    await expect(bar.locator("> div")).toHaveCSS("animation-name", "none");
    if (process.env.UNDO_SCREENSHOTS) {
      const width = colorScheme === "light" ? 1360 : 390;
      await page.setViewportSize({ width, height: 664 });
      await page.screenshot({ path: path.join(process.env.UNDO_SCREENSHOTS, `focus-${colorScheme}.png`) });
    }
  }

  await page.clock.runFor(6000);
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole("main")).toBeFocused();
});

test("Also mark 2 earlier from Undo marks both gaps and survives a reload", async ({ page }) => {
  const session = await seedFixtureSession();
  await page.context().addCookies([{ ...session.cookie, domain: "localhost" }]);
  const title = await seedShowWithSeason(session.userId, { episodes: 4, watched: [1] });
  await page.goto(`/titles/${title.libraryEntryId}`);
  const mark = (n: number) => page.getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: new RegExp(`^Mark Season 1, Episode ${n} —`) });
  const watched = (n: number) => page.getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: new RegExp(`^Season 1, Episode ${n} —.*Change this watch`) });
  await expect(mark(2)).toBeEnabled();
  await expect(mark(3)).toBeEnabled();
  await mark(4).click();
  const bar = page.locator("[data-undo-bar]");
  const also = bar.getByRole("button", { name: "Also mark 2 earlier" });
  await expect(also).toBeVisible();
  const main = page.getByRole("main");
  await expect(main.getByRole("button", { name: "Watching", exact: true })).toBeVisible();

  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"] ||
      !request.postData()?.includes('"upToEpisodeId"')) return route.fallback();
    await pending;
    await route.continue();
  });
  await also.click();
  await expect(bar).toHaveCount(0);
  await expect(watched(2)).toBeDisabled();
  await expect(watched(3)).toBeDisabled();
  release();
  await expect(watched(2)).toBeEnabled();
  await expect(watched(3)).toBeEnabled();
  const caughtUp = main.getByRole("button", { name: "Waiting for new episodes", exact: true });
  await expect(caughtUp).toBeVisible();
  await page.reload();
  await expect(caughtUp).toBeVisible();
  await expect(watched(2)).toBeEnabled();
  await expect(watched(3)).toBeEnabled();
});

/* ── A list's hand order (#756): once every answer is in, the screen is the server's ── */

/** A new account's list of these titles, open in its rows, where they are moved by hand. */
async function openOrder(page: Page, names: readonly string[]) {
  const userId = await signIn(page);
  const shows: SeededTitle[] = [];
  for (const name of names) {
    shows.push(await seedShowWithSeason(userId, { name, episodes: 1, watched: [] }));
  }
  const listId = await withDb(async (db) => {
    const [list] = await db.insert(schema.list).values({ userId, name: "By hand" }).returning();
    for (const [index, show] of shows.entries()) {
      const [entry] = await db
        .select()
        .from(schema.libraryEntry)
        .where(eq(schema.libraryEntry.id, show.libraryEntryId));
      await db
        .insert(schema.listMembership)
        .values({ userId, listId: list!.id, titleId: entry!.titleId, position: index + 1 });
    }
    return list!.id;
  });

  await page.goto(`/lists/${listId}`);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(handles(page)).toHaveCount(names.length);
  return listId;
}

const handles = (page: Page) => page.getByRole("button", { name: /^Reorder / });
const handle = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^Reorder ${name},`) });
const lostAlerts = (page: Page) =>
  page.locator('[role="alert"]:not([data-leaving])', { hasText: "That did not save" });

/** The names on screen, top to bottom. */
const onScreen = (page: Page) =>
  handles(page).evaluateAll((nodes) =>
    nodes.map((node) => /^Reorder (.*), position/.exec(node.getAttribute("aria-label")!)![1]!),
  );

/** The names the server holds, in order. */
const inDatabase = (listId: string) =>
  withDb(async (db) =>
    (
      await db
        .select({ name: schema.title.name, position: schema.listMembership.position })
        .from(schema.listMembership)
        .innerJoin(schema.title, eq(schema.title.id, schema.listMembership.titleId))
        .where(eq(schema.listMembership.listId, listId))
    )
      .sort((a, b) => a.position - b.position)
      .map((row) => row.name),
  );

/** The screen holds `order`, and so does a fresh read of the page. */
async function expectAsReloaded(page: Page, order: readonly string[]) {
  await expect.poll(() => onScreen(page)).toEqual(order);
  await page.unroute("**/*");
  await page.reload();
  await expect.poll(() => onScreen(page)).toEqual(order);
}

test("a move lost again after its alert was dismissed says so again", async ({ page }) => {
  await openOrder(page, ["Heat", "Ronin", "Fargo"]);
  const held = await holdAction(page);
  const alert = lostAlerts(page);
  const announced = page.locator('[aria-live="polite"]', { hasText: "moved to position" });

  await handle(page, "Heat").press("ArrowDown");
  const route = await held.arrived;
  await expect(announced).toHaveText("Heat moved to position 2 of 3.");
  await expect.poll(() => onScreen(page)).toEqual(["Ronin", "Heat", "Fargo"]);
  await expect(handle(page, "Heat")).toBeFocused();
  await neverArrives(route);
  await expect(alert).toHaveCount(1);
  await expect.poll(() => onScreen(page)).toEqual(["Heat", "Ronin", "Fargo"]);
  await expect(handle(page, "Heat")).toBeFocused();
  await alert.getByRole("button", { name: "Dismiss" }).click();
  await expect(alert).toHaveCount(0);

  await onActions(page, neverArrives);
  await handle(page, "Heat").press("ArrowDown");
  await expect(alert).toHaveCount(1);
  await expect(alert).toContainText("Heat");
  await expectAsReloaded(page, ["Heat", "Ronin", "Fargo"]);
});

test("a drag that was lost shows where Try again put it", async ({ page }) => {
  const listId = await openOrder(page, ["Heat", "Ronin", "Fargo"]);
  await onActions(page, neverArrives);
  const alert = lostAlerts(page);

  const from = (await handle(page, "Heat").boundingBox())!;
  const to = (await handle(page, "Fargo").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + to.height, { steps: 8 });
  await page.mouse.up();
  await expect(alert).toContainText("Heat");
  await expect.poll(() => onScreen(page)).toEqual(["Heat", "Ronin", "Fargo"]);

  const held = await holdAction(page);
  await alert.getByRole("button", { name: "Try again" }).click();
  const route = await held.arrived;
  await expect.poll(() => onScreen(page)).toEqual(["Ronin", "Fargo", "Heat"]);
  await route.continue();
  await expect(alert).toHaveCount(0);
  await expect.poll(() => inDatabase(listId)).toEqual(["Ronin", "Fargo", "Heat"]);
  await expectAsReloaded(page, ["Ronin", "Fargo", "Heat"]);
});

test("a drag by touch moves the row, and it stays", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const listId = await openOrder(page, ["Heat", "Ronin", "Fargo"]);
  const from = (await handle(page, "Heat").boundingBox())!;
  const to = (await handle(page, "Fargo").boundingBox())!;
  const client = await page.context().newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", y?: number) =>
    client.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: y === undefined ? [] : [{ x: from.x + from.width / 2, y }],
    });

  await touch("touchStart", from.y + from.height / 2);
  await touch("touchMove", (from.y + to.y) / 2);
  await touch("touchMove", to.y + to.height);
  await touch("touchEnd");
  await expect.poll(() => inDatabase(listId)).toEqual(["Ronin", "Fargo", "Heat"]);
  await expectAsReloaded(page, ["Ronin", "Fargo", "Heat"]);
});

test("Undo brings back the only title of a list it left empty", async ({ page }) => {
  const listId = await openOrder(page, ["Heat"]);
  await page.getByRole("button", { name: "Take Heat off this list" }).click();
  // The page has been read again, with nothing on the list, before Undo is pressed.
  await expect(handles(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "List", exact: true })).toHaveCount(0);
  await page.locator("[data-undo-bar]").getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => inDatabase(listId)).toEqual(["Heat"]);
  await expectAsReloaded(page, ["Heat"]);
  await expect(lostAlerts(page)).toHaveCount(0);
});

test("Undo puts a title back first with one write", async ({ page }) => {
  const listId = await openOrder(page, ["Heat", "Ronin", "Fargo"]);
  await page.getByRole("button", { name: "Take Heat off this list" }).click();
  await expect.poll(() => inDatabase(listId)).toEqual(["Ronin", "Fargo"]);
  // Only the first action is let through: any after it stays held, and never arrives.
  const held = await holdAction(page);
  let sent = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.headers()["next-action"]) sent += 1;
  });
  await page.locator("[data-undo-bar]").getByRole("button", { name: "Undo" }).press("Enter");
  const route = await held.arrived;
  await expect.poll(() => onScreen(page)).toEqual(["Heat", "Ronin", "Fargo"]);
  const answered = page.waitForResponse((response) => response.request() === route.request());
  await route.continue();
  await answered;

  await expect.poll(() => inDatabase(listId)).toEqual(["Heat", "Ronin", "Fargo"]);
  await expect.poll(() => onScreen(page)).toEqual(["Heat", "Ronin", "Fargo"]);
  expect(sent).toBe(1);
  await expect(lostAlerts(page)).toHaveCount(0);
  await expectAsReloaded(page, ["Heat", "Ronin", "Fargo"]);
});

test("an Undo that was lost puts the title back first from Try again", async ({ page }) => {
  const listId = await openOrder(page, ["Heat", "Ronin", "Fargo"]);
  await page.getByRole("button", { name: "Take Heat off this list" }).click();
  await expect.poll(() => inDatabase(listId)).toEqual(["Ronin", "Fargo"]);
  await onActions(page, (route, nth) => (nth === 1 ? neverArrives(route) : route.fallback()));
  await page.locator("[data-undo-bar]").getByRole("button", { name: "Undo" }).press("Enter");
  const alert = lostAlerts(page);
  await expect(alert).toContainText("Heat");
  await expect.poll(() => onScreen(page)).toEqual(["Ronin", "Fargo"]);
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toHaveCount(0);

  await expect.poll(() => inDatabase(listId)).toEqual(["Heat", "Ronin", "Fargo"]);
  await expectAsReloaded(page, ["Heat", "Ronin", "Fargo"]);
});

test("a move the server did and never answered is put right by the next that lands", async ({ page }) => {
  const listId = await openOrder(page, ["Heat", "Ronin", "Fargo"]);
  await onActions(page, (route, nth) => (nth === 1 ? answerLost(route) : route.fallback()));

  await handle(page, "Heat").press("ArrowDown");
  await expect(lostAlerts(page)).toHaveCount(1);
  await expect.poll(() => onScreen(page)).toEqual(["Heat", "Ronin", "Fargo"]);
  expect(await inDatabase(listId)).toEqual(["Ronin", "Heat", "Fargo"]);

  await handle(page, "Fargo").press("ArrowUp");
  await expect.poll(() => inDatabase(listId)).toEqual(["Ronin", "Fargo", "Heat"]);
  await expectAsReloaded(page, ["Ronin", "Fargo", "Heat"]);
});

test("Try again on a list left and come back to shows the move", async ({ page }) => {
  const listId = await openOrder(page, ["Heat", "Ronin", "Fargo"]);
  await onActions(page, (route, nth) => (nth === 1 ? neverArrives(route) : route.fallback()));
  await handle(page, "Heat").press("ArrowDown");
  const alert = lostAlerts(page);
  await expect(alert).toHaveCount(1);

  await page.getByRole("link", { name: "Library", exact: true }).filter({ visible: true }).click();
  await expect(handles(page)).toHaveCount(0);
  await page.goBack();
  await expect.poll(() => onScreen(page)).toEqual(["Heat", "Ronin", "Fargo"]);
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(alert).toHaveCount(0);
  await expect.poll(() => inDatabase(listId)).toEqual(["Ronin", "Heat", "Fargo"]);
  await expectAsReloaded(page, ["Ronin", "Heat", "Fargo"]);
});

/* The answer to a move can come after the reader has left the list: the order is then asked
   for again, or the list was left with the old one. */
for (const answered of ["after the reader is back", "while the reader is away"] as const) {
  test(`a move answered ${answered} is on the list when they see it`, async ({ page }) => {
    const listId = await openOrder(page, ["Heat", "Ronin", "Fargo"]);
    const held = await holdAction(page);
    await handle(page, "Heat").press("ArrowDown");
    const route = await held.arrived;
    await page.getByRole("link", { name: "Library", exact: true }).filter({ visible: true }).click();
    await expect(handles(page)).toHaveCount(0);

    const back = async () => {
      await page.goBack();
      await expect(handles(page)).toHaveCount(3);
    };
    if (answered === "after the reader is back") await back();
    await route.continue();
    await expect.poll(() => inDatabase(listId)).toEqual(["Ronin", "Heat", "Fargo"]);
    if (answered === "while the reader is away") await back();

    await expect.poll(() => onScreen(page)).toEqual(["Ronin", "Heat", "Fargo"]);
  });
}

/** A write the page has made: `to` is a place from 1. */
interface Write {
  readonly kind: "move" | "take-off" | "add";
  readonly title: string;
  readonly to?: number;
}

/** What `db/access.ts` does with it: an add past the end goes at the end; a move of a title
 *  not held, or to a place past the end, is left. */
function made(order: readonly string[], write: Write): readonly string[] {
  const held = order.includes(write.title);
  if (write.kind === "add") return held ? order : order.toSpliced(write.to! - 1, 0, write.title);
  if (!held || (write.to !== undefined && write.to > order.length)) return order;
  const rest = order.filter((name) => name !== write.title);
  if (write.kind !== "take-off") rest.splice(write.to! - 1, 0, write.title);
  return rest;
}

for (const seed of [756, 1149, 4021]) {
  test(`any moves, losses and retries with a take-off and Undo end as a reload (seed ${seed})`, async ({
    page,
  }) => {
    // Two dozen steps, each waited for: the limit only stops a hang.
    test.setTimeout(WIDE);
    console.log(`A list's hand order: seed ${seed}`);
    let state = seed;
    const random = (below: number) => {
      state = (state * 48271) % 2147483647;
      return state % below;
    };

    const names = ["Heat", "Ronin", "Fargo", "Alien", "Brazil"];
    const listId = await openOrder(page, names);
    const held: Route[] = [];
    await onActions(page, (route) => void held.push(route));

    let server: readonly string[] = names;
    let writes: Write[] = [];
    /** Each standing alert's title, and the place its *Try again* would send it. */
    const alerts = new Map<string, number>();
    const count = { lost: 0, retried: 0, overlapped: 0, takenOff: 0, putBack: 0 };

    const screen = () => writes.reduce(made, server);
    const move = (title: string, to: number) => {
      if (writes.length > 0) count.overlapped += 1;
      writes.push({ kind: "move", title, to });
    };

    /** The oldest write is answered: it reaches the server, or is lost on the way there. */
    async function answer(lose: boolean) {
      const write = writes[0]!;
      await expect.poll(() => held.length, { timeout: WIDE }).toBe(1);
      const route = held.shift()!;
      await (lose ? neverArrives(route) : route.continue());

      const landed =
        !lose &&
        (write.kind === "take-off" ||
          write.kind === "add" ||
          (server.includes(write.title) && write.to! <= server.length));
      const from = server.indexOf(write.title) + 1;
      if (landed) server = made(server, write);
      writes = writes.filter((one) => one !== write);

      if (write.kind === "move") {
        if (landed) alerts.delete(write.title);
        else alerts.set(write.title, write.to!);
        if (lose) count.lost += 1;
      }
      if (write.kind === "take-off") {
        // Undo, at once: its bar is up for six seconds.
        await page.locator("[data-undo-bar]").getByRole("button", { name: "Undo" }).press("Enter");
        writes.push({ kind: "add", title: write.title, to: from });
        count.putBack += 1;
      }
    }

    /** The screen is the server's order with the writes still out made to it. */
    async function settled() {
      await expect.poll(() => onScreen(page), { timeout: WIDE }).toEqual(screen());
      await expect(lostAlerts(page)).toHaveCount(alerts.size, { timeout: WIDE });
      for (const title of alerts.keys()) {
        await expect(lostAlerts(page).filter({ hasText: title })).toHaveCount(1);
      }
    }

    for (let step = 0; step < 24; step += 1) {
      const shown = screen();
      const roll = random(8);
      if (step === 6) {
        const title = shown[random(shown.length)]!;
        if (writes.length > 0) count.overlapped += 1;
        await page.getByRole("button", { name: `Take ${title} off this list` }).press("Enter");
        writes.push({ kind: "take-off", title });
        count.takenOff += 1;
      } else if (roll < 3 || writes.length === 0) {
        const from = random(shown.length);
        const down = from === 0 || (from < shown.length - 1 && random(2) === 0);
        await handle(page, shown[from]!).press(down ? "ArrowDown" : "ArrowUp");
        move(shown[from]!, down ? from + 2 : from);
      } else if (roll === 3 && alerts.size > 0) {
        const [title, to] = [...alerts][random(alerts.size)]!;
        await lostAlerts(page).filter({ hasText: title }).getByRole("button", { name: "Try again" }).click();
        move(title, to);
        count.retried += 1;
      } else {
        const write = writes[0]!;
        await answer(write.kind === "move" && (count.lost === 0 || random(3) === 0));
      }
      await settled();
    }
    while (writes.length > 0) {
      await answer(writes[0]!.kind === "move" && random(3) === 0);
      await settled();
    }

    // The run did what its name says.
    expect(count).toMatchObject({ takenOff: 1, putBack: 1 });
    expect(count.lost).toBeGreaterThan(0);
    expect(count.retried).toBeGreaterThan(0);
    expect(count.overlapped).toBeGreaterThan(0);
    await expect.poll(() => inDatabase(listId), { timeout: WIDE }).toEqual(server);
    await expectAsReloaded(page, await inDatabase(listId));
  });
}
