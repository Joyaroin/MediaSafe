import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { and, eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import {
  LOST_CHANGE,
  endSessions,
  expectSignIn,
  seen,
  signIn,
  signInElsewhere,
  watchPage,
  withDb,
} from "./support/ended-session";
import {
  seedShowWithSeason,
  seedWatchlistFilms,
  type SeededTitle,
} from "./support/fixture-library";

/**
 * Issue #697: the server has ended the session and the cookie is still there, so a press is
 * answered by a redirect to sign-in. Nothing is raised or reported, and sign-in says a change
 * was lost after a write and not after a read. Welcome and Import are in
 * `error-treatment.spec.ts`; the writes a store makes, one by one, in
 * `tests/signed-out.test.ts`. The last tests are issue #669: the cookie is gone, so the gate
 * answers the press.
 *
 * Every test has its own account. The search and catalogue ones look up TMDB.
 */

/** Every failure any of these surfaces could put up. */
const FAILURES = ["That did not save", "This did not load", "MediaSafe does not know whether"];

const sentence = (page: Page) => page.getByText(LOST_CHANGE);

/** The note a lost write leaves for sign-in, as the tab holds it. */
const note = (page: Page) => page.evaluate(() => sessionStorage.getItem("mediasafe:lost-change"));

/** Sign-in, arrived at with nothing raised and nothing reported. */
async function expectQuietSignIn(page: Page, { lost }: { lost: boolean }) {
  await expectSignIn(page);
  await expect(sentence(page)).toHaveCount(lost ? 1 : 0);
  expect(await seen(page)).toEqual({ reports: [], failure: false });
  for (const failure of FAILURES) await expect(page.getByText(failure)).toHaveCount(0);
}

/** Ends the session, then presses. */
async function pressSignedOut(
  page: Page,
  userId: string,
  press: () => Promise<unknown>,
  { lost = true } = {},
) {
  await watchPage(page, FAILURES);
  await endSessions(userId);
  await press();
  await expectQuietSignIn(page, { lost });
}

const isAction = (method: string, headers: Record<string, string>) =>
  method === "POST" && headers["next-action"] !== undefined;

/** Resolves when the next server action has answered. */
const answered = (page: Page) =>
  page.waitForResponse((response) =>
    isAction(response.request().method(), response.request().headers()),
  );

/** Every server action is handed to `handle` until the page is unrouted. */
const onActions = (page: Page, handle: (route: Route) => unknown) =>
  page.route("**/*", (route) =>
    isAction(route.request().method(), route.request().headers())
      ? handle(route)
      : route.fallback(),
  );

/** Holds every server action. `next()` is the one in hand, once it has been asked for. */
async function holdActions(page: Page) {
  const held: Route[] = [];
  await onActions(page, (route) => held.push(route));
  return {
    next: async () => {
      await expect.poll(() => held.length).toBeGreaterThan(0);
      return held.shift()!;
    },
  };
}

/**
 * Holds the page load of sign-in that a lost write asks for, until the returned call. Next can
 * draw sign-in in the old document meanwhile: `drawn: false` holds that too.
 */
async function holdSignIn(page: Page, { drawn = true } = {}) {
  const loads: Route[] = [];
  const draws: Route[] = [];
  let open = false;
  await page.route(/\/sign-in(\?|$)/, (route) => {
    const request = route.request();
    if (open || request.method() !== "GET") return route.fallback();
    if (request.isNavigationRequest()) return loads.push(route);
    return drawn ? route.fallback() : draws.push(route);
  });
  return {
    asked: (times = 1) => expect.poll(() => loads.length).toBe(times),
    release: async () => {
      open = true;
      // One the browser has given up on since can't be answered.
      for (const route of [...loads, ...draws]) await route.continue().catch(() => {});
    },
  };
}

/* ── The title page ─────────────────────────────────────────────────────────────────── */

/**
 * The title's two TMDB reads that fail for a made-up show. They can be drawn after the page's
 * `load`, and `watchPage` would count one drawn later as a new failure.
 */
const readsDrawn = (page: Page) =>
  expect(page.locator("main").getByText("This did not load")).toHaveCount(2);

/** The synopsis's own *Try again*: the cast has one too. */
const synopsisAgain = (page: Page) =>
  page
    .getByRole("main")
    .getByRole("heading", { name: "Synopsis", exact: true })
    .locator("xpath=..")
    .getByRole("button", { name: "Try again" });

async function onTitle(page: Page, { abandoned = false } = {}) {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 2, watched: [1], abandoned });
  await page.goto(`/titles/${show.libraryEntryId}`);
  await readsDrawn(page);
  return { userId, show };
}

const openState = (page: Page, name = "Watching") =>
  page.getByRole("main").getByRole("button", { name, exact: true }).click();

test("Stop watching", async ({ page }) => {
  const { userId } = await onTitle(page);
  await openState(page);
  await pressSignedOut(page, userId, () =>
    page.getByRole("main").getByRole("menuitem", { name: "Stop watching" }).click(),
  );
});

test("Pick it up again", async ({ page }) => {
  const { userId } = await onTitle(page, { abandoned: true });
  await openState(page, "Dropped");
  await pressSignedOut(page, userId, () =>
    page.getByRole("main").getByRole("menuitem", { name: "Pick it up again" }).click(),
  );
});

test("marking an episode watched, and nothing is written", async ({ page }) => {
  const { userId } = await onTitle(page);
  await pressSignedOut(page, userId, () =>
    page.getByRole("button", { name: /^Mark .* watched$/ }).first().click(),
  );
  const watches = await withDb((db) =>
    db.select().from(schema.watch).where(eq(schema.watch.userId, userId)),
  );
  expect(watches).toHaveLength(1);
});

test("Remove from library", async ({ page }) => {
  const { userId, show } = await onTitle(page);
  await page.goto(`/titles/${show.libraryEntryId}/remove`);
  await pressSignedOut(page, userId, () =>
    page.getByRole("button", { name: `Remove ${show.titleName}` }).click(),
  );
});

test("a removal that lands leaves no note", async ({ page }) => {
  const { show } = await onTitle(page);
  await page.goto(`/titles/${show.libraryEntryId}/remove`);
  await page.getByRole("button", { name: `Remove ${show.titleName}` }).click();
  await expect(page).toHaveURL(/\/library$/);
  expect(await note(page)).toBeNull();
});

test("a title's details, read again, are a read", async ({ page }) => {
  const { userId } = await onTitle(page);
  // The fixture show's TMDB id is made up, so its details have failed to load already.
  const again = synopsisAgain(page);
  await expect(again).toBeVisible();
  await pressSignedOut(page, userId, () => again.click(), { lost: false });
});

/* ── Lists ──────────────────────────────────────────────────────────────────────────── */

const LIST = "Comfort shows";

/** A list holding `titles` shows, written to the database. */
async function seedList(userId: string, titles = 0) {
  const shows: SeededTitle[] = [];
  for (let i = 0; i < titles; i += 1) {
    shows.push(await seedShowWithSeason(userId, { episodes: 1, watched: [] }));
  }
  const listId = await withDb(async (db) => {
    const [list] = await db.insert(schema.list).values({ userId, name: LIST }).returning();
    for (const [index, show] of shows.entries()) {
      const [entry] = await db
        .select()
        .from(schema.libraryEntry)
        .where(
          and(
            eq(schema.libraryEntry.userId, userId),
            eq(schema.libraryEntry.id, show.libraryEntryId),
          ),
        );
      await db
        .insert(schema.listMembership)
        .values({ listId: list!.id, titleId: entry!.titleId, userId, position: index + 1 });
    }
    return list!.id;
  });
  return { listId, shows };
}

test("the list picker: adding a title to a list", async ({ page }) => {
  const userId = await signIn(page);
  await seedList(userId);
  const show = await seedShowWithSeason(userId, { episodes: 1, watched: [] });
  await page.goto(`/titles/${show.libraryEntryId}`);
  await page.getByRole("button", { name: /^List: add / }).click();
  const add = page.getByRole("dialog").getByRole("button", { name: `Add to ${LIST}` });
  await expect(add).toBeVisible();
  await pressSignedOut(page, userId, () => add.click());
});

test("the list picker: making a list and adding to it", async ({ page }) => {
  const { userId } = await onTitle(page);
  await page.getByRole("button", { name: /^List: add / }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Name a list above")).toBeVisible();
  await dialog.getByRole("textbox", { name: "List name" }).fill(LIST);
  await pressSignedOut(page, userId, () =>
    dialog.getByRole("button", { name: "New list" }).click(),
  );
});

test("the list picker: opening it is a read, and says nothing", async ({ page }) => {
  const { userId } = await onTitle(page);
  await pressSignedOut(
    page,
    userId,
    () => page.getByRole("button", { name: /^List: add / }).click(),
    { lost: false },
  );
});

/** A hold on a grid cell, which opens the selection bar. */
async function holdSelect(page: Page, cell: Locator) {
  // A loaded page fades in from its loading screen, and a hold begun then is lost.
  await expect
    .poll(() =>
      cell.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const fading = !!(document as { activeViewTransition?: unknown }).activeViewTransition;
        return el.contains(hit) && !fading;
      }),
    )
    .toBe(true);
  const box = (await cell.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.getByRole("navigation", { name: "Selected titles" })).toBeVisible();
  await page.mouse.up();
}

async function onSelection(page: Page) {
  const userId = await signIn(page);
  await seedList(userId);
  const show = await seedShowWithSeason(userId, { episodes: 1, watched: [] });
  await page.goto("/library?view=show&section=not-started");
  await holdSelect(page, page.getByRole("button", { name: new RegExp(show.titleName) }));
  const open = page
    .getByRole("navigation", { name: "Selected titles" })
    .getByRole("button", { name: "Add to list" });
  return { userId, open };
}

test("adding a selection to a list", async ({ page }) => {
  const { userId, open } = await onSelection(page);
  await open.click();
  const add = page.getByRole("dialog").getByRole("button", { name: `Add to ${LIST}` });
  await expect(add).toBeVisible();
  await pressSignedOut(page, userId, () => add.click());
});

test("opening the selection's list picker is a read, and says nothing", async ({ page }) => {
  const { userId, open } = await onSelection(page);
  await pressSignedOut(page, userId, () => open.click(), { lost: false });
});

test("New list", async ({ page }) => {
  const userId = await signIn(page);
  await page.goto("/library?view=lists");
  await page.getByRole("textbox", { name: "List name" }).fill(LIST);
  await pressSignedOut(page, userId, () => page.getByRole("button", { name: "New list" }).click());
});

async function onList(page: Page, titles = 0) {
  const userId = await signIn(page);
  const { listId, shows } = await seedList(userId, titles);
  await page.goto(`/lists/${listId}`);
  await expect(page.getByRole("heading", { level: 1, name: LIST })).toBeVisible();
  return { userId, shows };
}

const listMenu = (page: Page) =>
  page.getByLabel(`More for ${LIST}`).filter({ visible: true }).click();

test("Delete list", async ({ page }) => {
  const { userId } = await onList(page);
  await listMenu(page);
  await page.getByRole("button", { name: "Delete list" }).click();
  await pressSignedOut(page, userId, () =>
    page.getByRole("dialog").getByRole("button", { name: "Delete list" }).click(),
  );
});

test("renaming a list", async ({ page }) => {
  const { userId } = await onList(page);
  await listMenu(page);
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "List name" }).fill("Rainy days");
  await pressSignedOut(page, userId, () => page.getByRole("button", { name: "Save" }).click());
});

test("moving a title in a list", async ({ page }) => {
  const { userId, shows } = await onList(page, 2);
  await page.getByRole("button", { name: "List", exact: true }).click();
  const handle = page.getByRole("button", {
    name: `Reorder ${shows[0]!.titleName}, position 1 of 2`,
  });
  await expect(handle).toBeVisible();
  await pressSignedOut(page, userId, () => handle.press("ArrowDown"));
});

test("taking a title off a list", async ({ page }) => {
  const { userId, shows } = await onList(page, 1);
  const takeOff = page.getByRole("button", { name: `Take ${shows[0]!.titleName} off this list` });
  await expect(takeOff).toBeVisible();
  await pressSignedOut(page, userId, () => takeOff.click());
});

test("undoing a take-off", async ({ page }) => {
  const { userId, shows } = await onList(page, 1);
  const taken = answered(page);
  await page.getByRole("button", { name: `Take ${shows[0]!.titleName} off this list` }).click();
  await taken;
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  await pressSignedOut(page, userId, () => undo.click());
});

/* ── Search and the catalogue ───────────────────────────────────────────────────────── */

/* A film nothing seeds, so the fixture accounts never own it. */
const FILM = { query: "Arrival", tmdbId: 329865 };

async function searchRow(page: Page) {
  const userId = await signIn(page);
  await page.goto("/search");
  await page.getByLabel("Search films and shows").fill(FILM.query);
  const row = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("button", { name: `Add ${FILM.query} to your library` }) })
    .first();
  await expect(row).toBeVisible();
  // The row is found by its title from here on: its *Add* goes once the film is held.
  const held = page
    .getByRole("listitem")
    .filter({ has: page.getByRole("link", { name: /is in your library/ }) });
  return { userId, row, held };
}

test("a search is a read, and says nothing", async ({ page }) => {
  const userId = await signIn(page);
  await page.goto("/search");
  await pressSignedOut(
    page,
    userId,
    () => page.getByLabel("Search films and shows").fill(FILM.query),
    { lost: false },
  );
});

test("adding from search", async ({ page }) => {
  const { userId, row } = await searchRow(page);
  await pressSignedOut(page, userId, () => row.getByRole("button", { name: /^Add/ }).click());
});

async function addedFromSearch(page: Page) {
  const { userId, row, held } = await searchRow(page);
  const added = answered(page);
  await row.getByRole("button", { name: /^Add/ }).click();
  await added;
  const seenIt = held.getByRole("button", { name: /^Seen it/ });
  await expect(seenIt).toBeVisible();
  return { userId, seenIt };
}

test("Seen it, on a search row", async ({ page }) => {
  const { userId, seenIt } = await addedFromSearch(page);
  await pressSignedOut(page, userId, () => seenIt.click());
});

test("taking Seen it back, on a search row", async ({ page }) => {
  const { userId, seenIt } = await addedFromSearch(page);
  const marked = answered(page);
  await seenIt.click();
  await marked;
  await expect(seenIt).toHaveAttribute("aria-pressed", "true");
  await pressSignedOut(page, userId, () => seenIt.click());
});

for (const [name, label] of [
  ["Add, on a title not owned", /^Add .* to your library$/],
  ["I've seen it, on a title not owned", /^I've seen it: /],
] as const) {
  test(name, async ({ page }) => {
    const userId = await signIn(page);
    await page.goto(`/catalogue/film/${FILM.tmdbId}`);
    const button = page.getByRole("button", { name: label });
    await expect(button).toBeVisible();
    await pressSignedOut(page, userId, () => button.click());
  });
}

/* ── Settings and You ───────────────────────────────────────────────────────────────── */

async function onSettings(page: Page) {
  const userId = await signIn(page);
  await page.goto("/settings");
  return userId;
}

test("making a calendar link", async ({ page }) => {
  const userId = await onSettings(page);
  await pressSignedOut(page, userId, () =>
    page.getByRole("button", { name: "Make a calendar link" }).click(),
  );
});

for (const name of ["Add to my calendar", "Copy link"]) {
  test(`${name}, on Coming up`, async ({ page }) => {
    const userId = await signIn(page);
    await seedWatchlistFilms(userId, 1);
    await page.goto("/coming-up");
    const button = page.getByRole("button", { name });
    await expect(button).toBeVisible();
    await pressSignedOut(page, userId, () => button.click());
  });
}

test("switching last watched on", async ({ page }) => {
  const userId = await onSettings(page);
  await pressSignedOut(page, userId, () =>
    page.getByRole("switch", { name: /Sharing is/ }).click(),
  );
});

test("Delete my account", async ({ page }) => {
  const userId = await onSettings(page);
  await page.goto("/settings/delete-account");
  await page.getByRole("textbox").fill("delete");
  await pressSignedOut(page, userId, () =>
    page.getByRole("button", { name: "Delete my account" }).click(),
  );
});

test("an account that is deleted leaves no note", async ({ page }) => {
  await onSettings(page);
  await page.goto("/settings/delete-account");
  await page.getByRole("textbox").fill("delete");
  await watchPage(page, FAILURES);
  await page.getByRole("button", { name: "Delete my account" }).click();
  await expectQuietSignIn(page, { lost: false });
});

test("Start again, on You", async ({ page }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 2, watched: [1], abandoned: true });
  await page.goto("/you");
  const again = page.getByRole("button", { name: `Start ${show.titleName} again` });
  await expect(again).toBeVisible();
  await pressSignedOut(page, userId, () => again.click());
});

/* Signs out from Settings. */
async function signOut(page: Page) {
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expectSignIn(page);
}

/* ── The arrival ────────────────────────────────────────────────────────────────────── */

async function loseAWrite(page: Page) {
  const userId = await onSettings(page);
  await pressSignedOut(page, userId, () =>
    page.getByRole("button", { name: "Make a calendar link" }).click(),
  );
}

test("the sentence is for one arrival: not a second visit, nor after signing in and out", async ({
  page,
}) => {
  await loseAWrite(page);
  await expect(sentence(page)).toHaveText(LOST_CHANGE);
  // The page's own note text.
  const pageNote = page.getByText(/^Sign in with Google to reach your library/);
  expect(await sentence(page).getAttribute("class")).toBe(await pageNote.getAttribute("class"));

  await page.reload();
  await expectSignIn(page);
  await expect(sentence(page)).toHaveCount(0);

  await signIn(page);
  await page.goto("/settings");
  await signOut(page);
  await expect(sentence(page)).toHaveCount(0);
});

test("a note sign-in never showed goes with a sign-out", async ({ page }) => {
  await onSettings(page);
  await page.evaluate(() => sessionStorage.setItem("mediasafe:lost-change", "1"));
  await signOut(page);
  await expect(sentence(page)).toHaveCount(0);
});

test("the installed app's sign-in says it too, beside its instruction", async ({ page }) => {
  await page.addInitScript(() =>
    Object.defineProperty(navigator, "standalone", { value: true }),
  );
  const userId = await onSettings(page);
  await watchPage(page, FAILURES);
  await endSessions(userId);
  await page.getByRole("button", { name: "Make a calendar link" }).click();

  await expect(page.getByRole("heading", { name: "Sign in from your browser" })).toBeVisible();
  await expect(sentence(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Continue with Google" })).toHaveCount(0);
  expect(await seen(page)).toEqual({ reports: [], failure: false });
});

test("a redirect that loads a whole page keeps the sentence", async ({ page }) => {
  await onSettings(page);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  // The gate's answer to a signed-out action: no page to apply, so the router loads sign-in
  // from scratch.
  await onActions(page, async (route) => {
    await page.context().clearCookies();
    await route.fulfill({
      status: 303,
      contentType: "text/plain",
      headers: { "x-action-redirect": "/sign-in;push" },
      body: "",
    });
  });
  await page.getByRole("button", { name: "Make a calendar link" }).click();

  await expectSignIn(page);
  await expect(sentence(page)).toBeVisible();
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(false);
});

test("two writes lost at once say it once", async ({ page }) => {
  const userId = await onSettings(page);
  const actions = await holdActions(page);
  const signInPage = await holdSignIn(page);
  await watchPage(page, FAILURES);
  await endSessions(userId);
  await page.getByRole("button", { name: "Make a calendar link" }).click();
  await page.getByRole("switch", { name: /Sharing is/ }).click();

  // Next sends one action at a time, so the second is asked for once the first has answered.
  await (await actions.next()).continue();
  const second = await actions.next();
  const failed = answered(page);
  await second.continue();
  // It fails while sign-in is still loading, in the document that would raise its toast. Next
  // refuses the answer on its headers and never reads its body, so it is not waited for to end.
  // The page can't be asked while its next load is held: the watcher is given time to tell.
  await failed;
  await page.waitForTimeout(500);
  await signInPage.release();

  await expectQuietSignIn(page, { lost: true });
  await page.reload();
  await expectSignIn(page);
  await expect(sentence(page)).toHaveCount(0);
});

test("a read and a write lost at once: the write is still said", async ({ page }) => {
  const { userId } = await onTitle(page);
  const again = synopsisAgain(page);
  await expect(again).toBeVisible();
  const actions = await holdActions(page);
  await watchPage(page, FAILURES);
  await endSessions(userId);
  await again.click();
  await page.getByRole("button", { name: /^Mark .* watched$/ }).first().click();

  await (await actions.next()).continue();
  await (await actions.next()).continue();
  await expectQuietSignIn(page, { lost: true });
});

/* ── The reader leaves before the answer ────────────────────────────────────────────── */

/** On a title's page, reached from the library, so *Back* stays in the same document. */
async function onTitleFromLibrary(page: Page) {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 2, watched: [1] });
  await page.goto("/library");
  await page.getByRole("button", { name: new RegExp(show.titleName) }).click();
  await expect(page).toHaveURL(new RegExp(`/titles/${show.libraryEntryId}`));
  const mark = page.getByRole("button", { name: /^Mark .* watched$/ }).first();
  await expect(mark).toBeVisible();
  // The fixture show's TMDB id is made up: its details have failed to load before we watch.
  await readsDrawn(page);
  return { userId, show, mark };
}

/*
 * Next drops a redirect that comes once the reader has gone Back, but its window listener for
 * a rejected promise nothing caught goes to sign-in for one, so the reader does get there.
 */
test("a mark answered after Back is still said on sign-in", async ({ page }) => {
  const { userId, mark } = await onTitleFromLibrary(page);
  const actions = await holdActions(page);
  await watchPage(page, FAILURES);
  await endSessions(userId);
  await mark.click();
  const answer = await actions.next();

  await page.goBack();
  await expect(page).toHaveURL(/\/library$/);
  await answer.continue();

  await expectQuietSignIn(page, { lost: true });
  await page.reload();
  await expectSignIn(page);
  await expect(sentence(page)).toHaveCount(0);
});

test("Back pressed while sign-in loads still ends there, and it is said", async ({ page }) => {
  const { userId, mark } = await onTitleFromLibrary(page);
  const signInPage = await holdSignIn(page);
  await watchPage(page, FAILURES);
  await endSessions(userId);
  await mark.click();
  await signInPage.asked();

  // Not waited for: what it goes to is the sign-in page still held here.
  const back = page.goBack().catch(() => {});
  await signInPage.asked(2);
  await signInPage.release();
  await back;

  await expectQuietSignIn(page, { lost: true });
});

test("a mark answered once sign-in is on screen does not make a later drop a sign-out", async ({
  page,
}) => {
  const { userId, show, mark } = await onTitleFromLibrary(page);
  const actions = await holdActions(page);
  await watchPage(page, FAILURES);
  const signInAgain = await signInElsewhere(page);
  const sessions = await endSessions(userId);
  await mark.click();
  const answer = await actions.next();

  await page.clock.setSystemTime(Date.now() + 6 * 60_000);
  const read = page.waitForRequest((request) =>
    new URL(request.url()).pathname === "/library" && request.headers().rsc === "1",
  );
  await page.getByRole("link", { name: "Library" }).filter({ visible: true }).first().click();
  await read;
  await expectSignIn(page);
  await expect(sentence(page)).toHaveCount(0);
  await answer.continue();
  await expectQuietSignIn(page, { lost: true });

  await signInAgain(sessions);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/titles/${show.libraryEntryId}`));
  await page.unrouteAll();
  await onActions(page, (route) => route.abort("failed"));
  await openState(page);
  await page.getByRole("main").getByRole("menuitem", { name: "Stop watching" }).click();

  await expect(page.getByRole("alert").filter({ hasText: "That did not save" })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/titles/${show.libraryEntryId}`));
});

test("a reader signed in again before sign-in loads is told by a toast, once", async ({ page }) => {
  const userId = await onSettings(page);
  const signInPage = await holdSignIn(page);
  const signInAgain = await signInElsewhere(page);
  const sessions = await endSessions(userId);
  await page.getByRole("button", { name: "Make a calendar link" }).click();
  await signInPage.asked();
  await signInAgain(sessions);
  await signInPage.release();

  await expect(page).toHaveURL(/\/up-next$/);
  const toast = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("Your last change");
  await expect(toast.getByRole("button", { name: "Try again" })).toHaveCount(0);

  await page.goto("/settings");
  await expect(page.getByRole("button", { name: "Make a calendar link" })).toBeVisible();
  await expect(toast).toHaveCount(0);
  await signOut(page);
  await expect(sentence(page)).toHaveCount(0);
});

test("a Try again pressed after the session ended goes to sign-in, with no second toast", async ({
  page,
}) => {
  const userId = await onSettings(page);
  await onActions(page, (route) => route.abort("failed"));
  await page.getByRole("button", { name: "Make a calendar link" }).click();
  const toast = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(toast).toBeVisible();
  await page.unrouteAll();

  await endSessions(userId);
  await toast.getByRole("button", { name: "Try again" }).click();
  await expectSignIn(page);
  await expect(sentence(page)).toHaveCount(1);
  // The write the toast was about is the one the sentence is about.
  await expect(toast).toHaveCount(0);
});

test("a dropped connection on Delete list and New list is a message, and the button comes back", async ({
  page,
}) => {
  await onList(page);
  const thrown: string[] = [];
  page.on("pageerror", (error) => thrown.push(error.message));
  await onActions(page, (route) => route.abort("failed"));
  const toast = page.getByRole("alert").filter({ hasText: "That did not save" });

  await listMenu(page);
  await page.getByRole("button", { name: "Delete list" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Delete list" }).click();
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText(LIST);
  await expect(dialog.getByRole("button", { name: "Delete list" })).toBeEnabled();

  await page.unrouteAll();
  await page.goto("/library?view=lists");
  await onActions(page, (route) => route.abort("failed"));
  await page.getByRole("textbox", { name: "List name" }).fill("Rainy days");
  await page.getByRole("button", { name: "New list" }).click();
  await expect(toast).toHaveCount(1);
  await expect(toast).toContainText("Rainy days");
  await expect(page.getByRole("button", { name: "New list" })).toBeEnabled();

  expect(thrown).toEqual([]);
  await expect(page).toHaveURL(/\/library\?view=lists$/);
  expect(await note(page)).toBeNull();
});

test("a write that lands leaves no note", async ({ page }) => {
  await onSettings(page);
  await page.getByRole("button", { name: "Make a calendar link" }).click();
  await expect(page.getByRole("button", { name: "Copy link" })).toBeVisible();
  expect(await note(page)).toBeNull();
});

/* ── The cookie is gone ─────────────────────────────────────────────────────────────── */

/** The browser drops its cookie, as a sign-out in another tab does, then presses. */
async function pressWithNoCookie(
  page: Page,
  press: () => Promise<unknown>,
  { lost = true } = {},
) {
  await watchPage(page, FAILURES);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  await page.context().clearCookies();
  const answer = answered(page);
  await press();
  await expectQuietSignIn(page, { lost });
  // It was the press's action that was answered, and by a redirect to sign-in.
  expect((await answer).headers()["x-action-redirect"]).toBe("/sign-in;push");
  // A fresh load, so focus starts at the top of it.
  expect(
    await page.evaluate(() => ({
      sameDocument: "sameDocument" in window,
      focused: document.activeElement?.tagName,
    })),
  ).toEqual({ sameDocument: false, focused: "BODY" });
}

test("Stop watching, with no cookie", async ({ page }) => {
  const { userId } = await onTitle(page);
  await openState(page);
  await pressWithNoCookie(page, () =>
    page.getByRole("main").getByRole("menuitem", { name: "Stop watching" }).click(),
  );
  const entries = await withDb((db) =>
    db.select().from(schema.libraryEntry).where(eq(schema.libraryEntry.userId, userId)),
  );
  expect(entries.map((entry) => entry.abandonedAt)).toEqual([null]);
});

test("a search with no cookie is a read, and says nothing", async ({ page }) => {
  await signIn(page);
  await page.goto("/search");
  await pressWithNoCookie(
    page,
    () => page.getByLabel("Search films and shows").fill(FILM.query),
    { lost: false },
  );
});

test("two quick presses with no cookie end on one sign-in page", async ({ page }) => {
  const userId = await onSettings(page);
  const actions = await holdActions(page);
  const signInPage = await holdSignIn(page);
  await watchPage(page, FAILURES);
  await page.context().clearCookies();
  await page.getByRole("button", { name: "Make a calendar link" }).click();
  await page.getByRole("switch", { name: /Sharing is/ }).click();

  const first = await actions.next();
  const redirected = answered(page);
  await first.continue();
  expect((await redirected).headers()["x-action-redirect"]).toBe("/sign-in;push");

  // Next sends the second one now, from `/sign-in`, and drops the redirect it is answered with.
  const second = await actions.next();
  expect(new URL(second.request().url()).pathname).toBe("/sign-in");
  const failed = answered(page);
  await second.continue();
  expect((await failed).headers()["x-action-redirect"]).toBeUndefined();
  // As in *two writes lost at once*: the page can't be asked while its next load is held.
  await page.waitForTimeout(500);
  await signInPage.release();

  await expectQuietSignIn(page, { lost: true });
  // Neither press ran its action: not the one posted to `/sign-in`, which the gate exempts.
  const [account] = await withDb((db) =>
    db.select().from(schema.user).where(eq(schema.user.id, userId)),
  );
  expect([account!.calendarFeedToken, account!.lastWatchedToken]).toEqual([null, null]);
  await page.reload();
  await expectSignIn(page);
  await expect(sentence(page)).toHaveCount(0);
});

test("a read, then a write, with no cookie: the write is still said", async ({ page }) => {
  await onTitle(page);
  const again = synopsisAgain(page);
  await expect(again).toBeVisible();
  const actions = await holdActions(page);
  const signInPage = await holdSignIn(page);
  await watchPage(page, FAILURES);
  await page.context().clearCookies();
  await again.click();
  await page.getByRole("button", { name: /^Mark .* watched$/ }).first().click();

  await (await actions.next()).continue();
  const second = await actions.next();
  expect(new URL(second.request().url()).pathname).toBe("/sign-in");
  const failed = answered(page);
  await second.continue();
  await failed;
  await page.waitForTimeout(500);
  await signInPage.release();

  await expectQuietSignIn(page, { lost: true });
});

test("a Try again pressed with no cookie goes to sign-in, with no second toast", async ({
  page,
}) => {
  await onSettings(page);
  await onActions(page, (route) => route.abort("failed"));
  await page.getByRole("button", { name: "Make a calendar link" }).click();
  const toast = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(toast).toBeVisible();
  await page.unrouteAll();

  // Watched from here, so one raised before the page goes is seen too.
  await watchPage(page, FAILURES);
  await page.context().clearCookies();
  await toast.getByRole("button", { name: "Try again" }).click();
  await expectQuietSignIn(page, { lost: true });
});

test("a mark with no cookie, answered after Back, is still said on sign-in", async ({ page }) => {
  const { mark } = await onTitleFromLibrary(page);
  const actions = await holdActions(page);
  await watchPage(page, FAILURES);
  await page.context().clearCookies();
  await mark.click();
  const answer = await actions.next();

  await page.goBack();
  await expect(page).toHaveURL(/\/library$/);
  await answer.continue();

  await expectQuietSignIn(page, { lost: true });
});

/* ── On the way to sign-in, the page takes no more presses ──────────────────────────── */

/** Every server action the page sends from here on. */
function countActions(page: Page) {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (isAction(request.method(), request.headers())) sent.push(request.url());
  });
  return sent;
}

/**
 * Keeps every value `expression` has in the page from now on. The page can't be asked while its
 * next load is held, so it writes them to the tab's storage, where the next page finds them.
 */
async function keepWatch(page: Page, expression: string) {
  await page.evaluate((expression) => {
    const values: string[] = [];
    const look = () => {
      const value = JSON.stringify((0, eval)(expression));
      if (value === values.at(-1)) return;
      values.push(value);
      sessionStorage.setItem("test:watched", JSON.stringify(values));
    };
    look();
    setInterval(look, 20);
  }, expression);
  return () =>
    page.evaluate(() =>
      (JSON.parse(sessionStorage.getItem("test:watched")!) as string[]).map(
        (value) => JSON.parse(value) as unknown,
      ),
    );
}

/** Where to press `target` with the mouse, once a press there would reach it. */
async function pointOn(target: Locator) {
  await target.scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      target.evaluate((el) => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const fading = !!(document as { activeViewTransition?: unknown }).activeViewTransition;
        return el.contains(hit) && !fading;
      }),
    )
    .toBe(true);
  const box = (await target.boundingBox())!;
  return [box.x + box.width / 2, box.y + box.height / 2] as const;
}

/**
 * A read pressed on a title's page with no cookie, and answered: sign-in is asked for and
 * held. `mark` is where the mark is once the read has begun, and it has focus.
 */
async function readWithNoCookie(page: Page) {
  const actions = await holdActions(page);
  const signInPage = await holdSignIn(page, { drawn: false });
  await watchPage(page, FAILURES);
  const sent = countActions(page);
  await page.context().clearCookies();
  await synopsisAgain(page).click();
  const read = await actions.next();
  const button = page.getByRole("button", { name: /^Mark .* watched$/ }).first();
  const mark = await pointOn(button);
  await button.focus();
  return {
    mark,
    signInPage,
    sent,
    answer: async () => {
      await read.continue();
      await signInPage.asked();
      await page.unroute("**/*");
      expect(sent).toHaveLength(1);
    },
  };
}

/** Whether the page takes presses. */
const PRESSABLE = "!document.documentElement.inert";

const FOCUSED = `document.activeElement === document.body
  ? "nothing"
  : document.activeElement.textContent`;

/** What every button says: a write taken changes one, sent or still waiting to be. */
const BUTTONS = `[...document.querySelectorAll("button")]
  .map((button) => button.ariaLabel ?? button.textContent)`;

const settle = (page: Page) => page.waitForTimeout(300);

test("a write pressed while sign-in loads is not taken, so none is lost unsaid", async ({ page }) => {
  await onTitle(page);
  const { mark, signInPage, sent, answer } = await readWithNoCookie(page);
  const buttons = await keepWatch(page, BUTTONS);
  await answer();
  // By key first: the mark has focus.
  await page.keyboard.press("Enter");
  await page.mouse.click(...mark);
  await settle(page);
  expect(sent).toHaveLength(1);

  await signInPage.release();
  await expectQuietSignIn(page, { lost: false });
  expect(await buttons()).toHaveLength(1);
  expect(await page.evaluate(() => document.activeElement?.tagName)).toBe("BODY");
});

test("nor is one in an open dialog, whose own read was what sent the page", async ({ page }) => {
  await onTitle(page);
  const actions = await holdActions(page);
  const signInPage = await holdSignIn(page, { drawn: false });
  await watchPage(page, FAILURES);
  await page.context().clearCookies();
  await page.getByRole("button", { name: /^List: add / }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "List name" }).fill(LIST);
  const create = await pointOn(dialog.getByRole("button", { name: "New list" }));
  const buttons = await keepWatch(page, BUTTONS);
  await (await actions.next()).continue();
  await signInPage.asked();

  await page.mouse.click(...create);
  await settle(page);

  await signInPage.release();
  await expectQuietSignIn(page, { lost: false });
  expect(await buttons()).toHaveLength(1);
});

test("nor is a painted stroke let go while sign-in loads", async ({ page }) => {
  await onTitle(page);
  const { mark, signInPage, sent, answer } = await readWithNoCookie(page);
  await page.mouse.move(...mark);
  await page.mouse.down();
  // The hold a stroke begins with.
  await page.waitForTimeout(700);
  const buttons = await keepWatch(page, BUTTONS);
  await answer();
  await page.mouse.up();
  await settle(page);
  expect(sent).toHaveLength(1);

  await signInPage.release();
  await expectQuietSignIn(page, { lost: false });
  expect(await buttons()).toHaveLength(1);
});

test("a toast already up can still be read while sign-in loads", async ({ page }) => {
  await onTitle(page);
  await onActions(page, (route) => route.abort("failed"));
  await page.getByRole("button", { name: /^Mark .* watched$/ }).first().click();
  const toast = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(toast).toBeVisible();
  const retry = await pointOn(toast.getByRole("button", { name: "Try again" }));
  await page.unrouteAll();

  const signInPage = await holdSignIn(page, { drawn: false });
  const sent = countActions(page);
  await page.evaluate(() =>
    document.addEventListener("click", (event) => {
      if ((event.target as Element).closest("[role=alert]")) Object.assign(window, { retried: true });
    }),
  );
  const toastStands = await keepWatch(
    page,
    `(() => {
      const toast = [...document.querySelectorAll("[role=alert]")]
        .find((one) => one.textContent.includes("That did not save"));
      const box = toast.getBoundingClientRect();
      return toast.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        box.top >= 0 && box.bottom <= innerHeight && !("retried" in window);
    })()`,
  );
  await page.context().clearCookies();
  await synopsisAgain(page).click();
  await signInPage.asked();
  await page.mouse.click(...retry);
  await settle(page);

  expect(sent).toHaveLength(1);
  await signInPage.release();
  await expectSignIn(page);
  expect(await toastStands()).toEqual([true]);
});

/**
 * A finger on a watched row of a title's page, whose menu opens once it has been down for half
 * a second, and one on the menu's *Rewatch*.
 */
async function holdWatchedRow(page: Page) {
  const change = page.getByRole("button", { name: /Change this watch/ }).first();
  const row = page.getByRole("listitem").filter({ has: change });
  await pointOn(row);
  const box = (await row.boundingBox())!;
  const at = { x: box.x + 12, y: box.y + box.height / 2 };

  // Opened by its button first, to see where everything is.
  await change.click();
  const menu = page.getByRole("dialog");
  const [x, y] = await pointOn(menu.getByRole("button", { name: /^Rewatch/ }));
  // Lifting the finger presses what is drawn under it, and must not press the menu (#731).
  expect(
    await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("button"), at),
  ).toBeNull();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  expect(
    await row.evaluate((el, { x, y }) => el.contains(document.elementFromPoint(x, y)), at),
  ).toBe(true);

  const cdp = await page.context().newCDPSession(page);
  const down = (point: { x: number; y: number }) =>
    cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  const up = () => cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  return {
    down: () => down(at),
    lift: async () => {
      await up();
      await settle(page);
    },
    tapRewatch: async () => {
      await down({ x, y });
      await up();
    },
  };
}

/** A press on the menu's *Rewatch* closes it. */
const MENU_OPEN = `document.querySelector("dialog[open]") !== null`;

test.describe("a menu that opens while sign-in loads", () => {
  test.use({ hasTouch: true });

  /** The menu, opened by a finger that was down before the page was sent to sign-in, and still is. */
  async function openedOnTheWay(page: Page) {
    const read = await readWithNoCookie(page);
    const row = await holdWatchedRow(page);
    const menuOpen = await keepWatch(page, MENU_OPEN);
    await row.down();
    await read.answer();
    await page.waitForTimeout(900);
    return { ...read, ...row, menuOpen };
  }
  type Opened = Awaited<ReturnType<typeof openedOnTheWay>>;

  for (const [how, press] of [
    [
      "a tap",
      async ({ lift, tapRewatch }: Opened) => {
        await lift();
        await tapRewatch();
      },
    ],
    // Before the finger is lifted, which takes focus off the item the menu opened with.
    [
      "Enter",
      async ({ lift }: Opened, page: Page) => {
        await page.keyboard.press("Enter");
        await lift();
      },
    ],
  ] as const) {
    test(`takes no presses either: ${how}`, async ({ page }) => {
      await onTitle(page);
      const opened = await openedOnTheWay(page);
      const { signInPage, sent, menuOpen } = opened;
      await press(opened, page);
      await settle(page);
      expect(sent).toHaveLength(1);

      await signInPage.release();
      await expectQuietSignIn(page, { lost: false });
      // It opened, and nothing in it was pressed.
      expect(await menuOpen()).toEqual([false, true]);
    });
  }

  test("takes them again when the load is stopped, and a write is said", async ({ page }) => {
    await onTitle(page);
    const { signInPage, sent, lift, tapRewatch } = await openedOnTheWay(page);
    await lift();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Page.stopLoading");
    await settle(page);
    await tapRewatch();
    await settle(page);
    expect(await page.evaluate(MENU_OPEN)).toBe(true);
    expect(await page.evaluate(FOCUSED)).toBe("nothing");

    await expect.poll(() => page.evaluate(PRESSABLE), { timeout: 12_000 }).toBe(true);
    // Focus is back on the menu's first item, where opening it put it.
    expect(await page.evaluate(FOCUSED)).toMatch(/^Rewatch/);
    await signInPage.release();
    await tapRewatch();
    await expectQuietSignIn(page, { lost: true });
    expect(sent).toHaveLength(2);
  });

  test("goes with its page on Back, and the one behind takes presses", async ({ page }) => {
    const { show } = await onTitleFromLibrary(page);
    const cookies = await page.context().cookies();
    const { signInPage, menuOpen, lift } = await openedOnTheWay(page);
    await lift();

    const back = page.goBack().catch(() => {});
    await expect(page).toHaveURL(/\/library$/);
    await signInPage.release();
    await back;
    await page.context().addCookies(cookies);
    await settle(page);
    await page.mouse.click(
      ...(await pointOn(page.getByRole("button", { name: new RegExp(show.titleName) }))),
    );
    await expect(page).toHaveURL(new RegExp(`/titles/${show.libraryEntryId}`));
    expect(await menuOpen()).toEqual([false, true, false]);
  });
});

/* ── The reader stays after all, and the page takes presses again ───────────────────── */

test("Back calls the load off: the page it goes to takes presses", async ({ page }) => {
  const { show } = await onTitleFromLibrary(page);
  const signInAgain = await page.context().cookies();
  const { signInPage, answer } = await readWithNoCookie(page);
  const pressable = await keepWatch(page, PRESSABLE);
  await answer();
  await settle(page);

  // Not waited for: Playwright takes the load it calls off for its own.
  const back = page.goBack().catch(() => {});
  await expect(page).toHaveURL(/\/library$/);
  await signInPage.release();
  await back;
  await page.context().addCookies(signInAgain);
  await settle(page);
  await expect(page).toHaveURL(/\/library$/);
  await page.mouse.click(
    ...(await pointOn(page.getByRole("button", { name: new RegExp(show.titleName) }))),
  );
  await expect(page).toHaveURL(new RegExp(`/titles/${show.libraryEntryId}`));
  expect(await pressable()).toEqual([true, false, true]);
});

test("a load that is stopped: the page takes presses again after a time, and a write is said", async ({
  page,
}) => {
  await onTitle(page);
  const { mark, sent, signInPage, answer } = await readWithNoCookie(page);
  await answer();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Page.stopLoading");
  await settle(page);
  await page.mouse.click(...mark);
  await settle(page);
  expect(sent).toHaveLength(1);

  await expect.poll(() => page.evaluate(PRESSABLE), { timeout: 12_000 }).toBe(true);
  // Focus is back on what had it.
  expect(await page.evaluate(() => document.activeElement?.ariaLabel)).toMatch(/^Mark .* watched$/);
  await signInPage.release();
  await page.mouse.click(...mark);
  await expectQuietSignIn(page, { lost: true });
  expect(sent).toHaveLength(2);
});

test("a load that fails takes the page with it, and the one after takes presses", async ({
  page,
}) => {
  await onTitle(page);
  const cookies = await page.context().cookies();
  await page.route("**/sign-in", (route) => route.abort("internetdisconnected"));
  await page.context().clearCookies();
  await synopsisAgain(page).click();
  // The browser's own error page.
  await expect
    .poll(() => page.evaluate(() => location.protocol).catch(() => ""))
    .toBe("chrome-error:");

  await page.unroute("**/sign-in");
  await page.context().addCookies(cookies);
  await page.goBack().catch(() => {});
  await page.mouse.click(
    ...(await pointOn(page.getByRole("link", { name: "Library" }).filter({ visible: true }).first())),
  );
  await expect(page).toHaveURL(/\/library/);
});

test("sign-in drawn inside the same document takes presses", async ({ page }) => {
  const { userId } = await onTitle(page);
  await watchPage(page, FAILURES);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  await endSessions(userId);
  await synopsisAgain(page).click();
  await expectQuietSignIn(page, { lost: false });
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  await expect.poll(() => page.evaluate(PRESSABLE)).toBe(true);

  const asked = page.waitForRequest("**/api/auth/sign-in/social");
  await page.route("**/api/auth/sign-in/social", (route) => route.abort());
  await page.mouse.click(
    ...(await pointOn(page.getByRole("button", { name: "Continue with Google" }))),
  );
  await asked;
});

test("a reader signed in again before sign-in loads is sent on to a page that takes presses", async ({
  page,
}) => {
  await onTitle(page);
  const cookies = await page.context().cookies();
  const { signInPage, answer } = await readWithNoCookie(page);
  await answer();
  await page.context().addCookies(cookies);
  await signInPage.release();

  await expect(page).toHaveURL(/\/up-next$/);
  await page.mouse.click(
    ...(await pointOn(page.getByRole("link", { name: "Library" }).filter({ visible: true }).first())),
  );
  await expect(page).toHaveURL(/\/library/);
});
