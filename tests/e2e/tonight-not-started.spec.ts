import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #767, spec #722 §7 — Tonight's *Start something new*: one sideways shelf of films and
 * shows not started, newest added first, without ticks. Before it, the shows were a *Not
 * started* group of rows (#551) and the films were rows with a tick.
 *
 * ── One account per scenario ─────────────────────────────────────────────────────────
 *
 * - *mixed*: a show in Continue watching, then fourteen films and shows not started, added one
 *   after the other, and a Dropped show. The second newest has a very long word for a name and
 *   no artwork. Read only.
 * - *quiet*: two shows not started and nothing else, so the newest is featured.
 * - *starting*: a show watched two days ago, two shows not started and a film.
 * - *nothing*: a show in Continue watching and nothing to start.
 */

/** A limit that only stops a hang. */
const PATIENCE = { timeout: 30_000 };
const AUTH = path.join(__dirname, ".auth");
const TWO_DAYS_MS = 2 * 24 * 60 * 60 * 1000;
const LONG_NAME = "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch and the rest of it";

let watching: SeededTitle;
/** Oldest first. */
let added: SeededTitle[];
let dropped: SeededTitle;
let quiet: SeededTitle[];
let starting: { readonly watching: SeededTitle; readonly shows: SeededTitle[]; readonly film: SeededTitle };

function saveSession(name: string, session: Awaited<ReturnType<typeof seedFixtureSession>>) {
  writeFileSync(
    path.join(AUTH, `tonight-not-started-${name}.json`),
    JSON.stringify(toStorageState(session), null, 2),
  );
}

const unstartedShow = (userId: string) => seedShowWithSeason(userId, { episodes: 5, watched: [] });

/** The long name and no artwork for one, and lengths for the newest film and show. */
async function dress(long: SeededTitle, film: SeededTitle, show: SeededTitle) {
  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    const entries = await db
      .select({ id: schema.libraryEntry.id, titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(inArray(schema.libraryEntry.id, [long, film, show].map((one) => one.libraryEntryId)));
    const titleOf = (seeded: SeededTitle) =>
      entries.find((entry) => entry.id === seeded.libraryEntryId)!.titleId;

    await db
      .update(schema.title)
      .set({ name: LONG_NAME, posterPath: null })
      .where(eq(schema.title.id, titleOf(long)));
    await db.update(schema.title).set({ runtimeMins: 139 }).where(eq(schema.title.id, titleOf(film)));
    await db
      .update(schema.episode)
      .set({ runtimeMins: 54 })
      .where(eq(schema.episode.titleId, titleOf(show)));
  } finally {
    await pool.end();
  }
}

test.beforeAll(async () => {
  mkdirSync(AUTH, { recursive: true });

  const mixed = await seedFixtureSession();
  watching = await seedShowWithSeason(mixed.userId, { episodes: 4, watched: [1] });
  added = [];
  for (let at = 0; at < 14; at += 1) {
    added.push(at % 2 === 0 ? await seedFilm(mixed.userId) : await unstartedShow(mixed.userId));
  }
  dropped = await seedShowWithSeason(mixed.userId, { episodes: 5, watched: [], abandoned: true });
  await dress(added[12], added[10], added[13]);
  added[12] = { ...added[12], titleName: LONG_NAME };
  saveSession("mixed", mixed);

  const two = await seedFixtureSession();
  quiet = [await unstartedShow(two.userId), await unstartedShow(two.userId)];
  saveSession("quiet", two);

  const starter = await seedFixtureSession();
  starting = {
    watching: await seedShowWithSeason(starter.userId, {
      episodes: 4,
      watched: [1],
      watchedAt: new Date(Date.now() - TWO_DAYS_MS),
    }),
    shows: [await unstartedShow(starter.userId), await unstartedShow(starter.userId)],
    film: await seedFilm(starter.userId),
  };
  saveSession("starting", starter);

  const none = await seedFixtureSession();
  await seedShowWithSeason(none.userId, { episodes: 4, watched: [1] });
  saveSession("nothing", none);
});

const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const shelf = (page: Page) => page.getByRole("region", { name: "Start something new" });
const tiles = (page: Page) => shelf(page).getByRole("listitem");
const tile = (page: Page, title: SeededTitle) =>
  shelf(page).locator(`a[href="/titles/${title.libraryEntryId}"]`);
const keepWatching = (page: Page) => page.getByRole("region", { name: "Keep watching" });
const names = (page: Page) => tiles(page).locator("p:first-of-type").allTextContents();
const scrolled = (page: Page) => shelf(page).locator("ol").evaluate((track) => track.scrollLeft);

/** The sideways scroll the page itself has, which should be none. */
const overflow = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );

test.describe("a mixed library", () => {
  test.use({ storageState: path.join(AUTH, "tonight-not-started-mixed.json") });

  test("films and shows stand on one shelf, newest added first, 12 at most", async ({ page }) => {
    await page.goto("/up-next");
    // The setup: a show being watched is the pick.
    await expect(featured(page)).toContainText(watching.titleName);

    const newest = added.slice(-12).reverse();
    await expect(tiles(page)).toHaveCount(12);
    expect(await names(page)).toEqual(newest.map((one) => one.titleName));
    // Films and shows are mixed, not two runs.
    await expect(tiles(page).nth(0)).toContainText("Show · 54 min");
    await expect(tiles(page).nth(3)).toContainText("Film · 2 h 19 min");
    await expect(tiles(page).nth(5)).toContainText(/Film$/);
    await expect(shelf(page)).not.toContainText(watching.titleName);
    await expect(page.getByText(dropped.titleName)).toHaveCount(0);

    // No tick, no film row, no Not started group and no way to Library's list.
    await expect(shelf(page).getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("main").getByRole("button", { name: /^Mark / })).toHaveCount(1);
    await expect(page.getByRole("heading", { name: /^(Not started|Films to watch)$/ })).toHaveCount(0);
    await expect(page.locator('main a[href*="section=not-started"]')).toHaveCount(0);
  });

  test("the page never scrolls sideways, and a long word and no artwork keep the shape", async ({
    page,
  }) => {
    for (const width of [320, 360, 390, 1024, 1280, 1360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/up-next");
      await expect(tiles(page)).toHaveCount(12);
      // The setup: the odd one out is on the shelf.
      await expect(tile(page, added[12])).toContainText(LONG_NAME);
      await expect(tile(page, added[12]).locator("[data-initials]")).toHaveCount(1);

      expect(await overflow(page), `${width} wide`).toBe(0);
      const boxes = await tiles(page).evaluateAll((all) =>
        all.map((one) => {
          const poster = one.querySelector(".poster")!.getBoundingClientRect();
          return [one.getBoundingClientRect().width, poster.width, poster.height, one.getBoundingClientRect().height];
        }),
      );
      expect(new Set(boxes.map((box) => box.map(Math.round).join())).size, `${width} wide`).toBe(1);
    }
  });

  for (const width of [390, 1280]) {
    test(`at ${width}, every poster the keyboard reaches is wholly in view`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.goto("/up-next");
      await expect(tiles(page)).toHaveCount(12);
      await page.waitForLoadState("networkidle");

      // Into the shelf from what is above it, so the focus is the keyboard's own.
      await tiles(page).first().getByRole("link").focus();
      await page.keyboard.press("Shift+Tab");
      for (const [at, title] of added.slice(-12).reverse().entries()) {
        await page.keyboard.press("Tab");
        const link = tile(page, title);
        await expect(link, `poster ${at + 1}`).toBeFocused();
        await expect
          .poll(
            () =>
              link.evaluate((one) => {
                const box = one.getBoundingClientRect();
                const hit = (x: number, y: number) => one.contains(document.elementFromPoint(x, y));
                return (
                  hit(box.left + 2, box.top + box.height / 2) &&
                  hit(box.right - 2, box.top + box.height / 2) &&
                  hit(box.left + box.width / 2, box.bottom - 2)
                );
              }),
            { message: `poster ${at + 1} is wholly in view`, ...PATIENCE },
          )
          .toBe(true);
      }
      // The setup: there was somewhere to scroll to.
      expect(await scrolled(page)).toBeGreaterThan(0);
      expect(await overflow(page)).toBe(0);
    });
  }

  test.describe("by touch", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

    test("a swipe moves the shelf, and it keeps its place after a title and back", async ({
      page,
    }) => {
      await page.goto("/up-next");
      await expect(tiles(page)).toHaveCount(12);
      await page.waitForLoadState("networkidle");
      await tiles(page).first().scrollIntoViewIfNeeded();
      const box = (await tiles(page).nth(1).boundingBox())!;

      const session = await page.context().newCDPSession(page);
      await session.send("Input.synthesizeScrollGesture", {
        x: Math.round(box.x + box.width / 2),
        y: Math.round(box.y + 60),
        xDistance: -600,
        gestureSourceType: "touch",
      });
      // The snap has come to rest.
      await expect.poll(() => scrolled(page), PATIENCE).toBeGreaterThan(200);
      let last = -1;
      await expect
        .poll(async () => {
          const now = await scrolled(page);
          const still = now === last;
          last = now;
          return still;
        }, PATIENCE)
        .toBe(true);

      const whole = await tiles(page).evaluateAll((all) =>
        all.findIndex((one) => one.getBoundingClientRect().left >= 0),
      );
      await tiles(page).nth(whole).getByRole("link").tap();
      await expect(page).toHaveURL(/\/titles\//, PATIENCE);
      await expect(page.locator("main h1")).toBeVisible(PATIENCE);
      await page.goBack();
      await expect(tiles(page).first()).toBeAttached(PATIENCE);

      await expect.poll(() => scrolled(page), PATIENCE).toBe(last);
    });
  });

  test("under reduced motion a press opens the title with no poster flying", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/up-next");
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => {
      const seen = window as unknown as { copies: number };
      seen.copies = 0;
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.addedNodes) {
            if (node instanceof HTMLElement && node.classList.contains("poster-grow")) seen.copies += 1;
          }
        }
      }).observe(document.body, { childList: true });
    });

    await tile(page, added[13]).click();

    await expect(page.locator("main h1")).toContainText(added[13].titleName, PATIENCE);
    expect(await page.evaluate(() => (window as unknown as { copies: number }).copies)).toBe(0);
  });
});

test.describe("with nothing in Continue watching", () => {
  test.use({ storageState: path.join(AUTH, "tonight-not-started-quiet.json") });

  test("features the newest show, left off the shelf, and moves on to S1 E2", async ({ page }) => {
    const [older, newest] = quiet;
    await page.goto("/up-next");

    await expect(featured(page)).toContainText(newest.titleName);
    await expect(tiles(page)).toHaveCount(1);
    await expect(shelf(page)).toContainText(older.titleName);
    await expect(page.getByText(newest.titleName)).toHaveCount(1);

    await featured(page)
      .getByRole("button", { name: /Season 1, Episode 1 — / })
      .click();

    // After the hold it moves on to the next episode, and the shelf is as it was.
    await expect(
      featured(page).getByRole("button", { name: /Season 1, Episode 2 — / }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(featured(page)).toContainText(newest.titleName);
    await expect(tiles(page)).toHaveCount(1);
  });
});

test.describe("started from its title's page, the shelf having no tick", () => {
  test.use({ storageState: path.join(AUTH, "tonight-not-started-starting.json") });

  test("a show leads and a film is gone, and a later watch outranks the show", async ({ page }) => {
    const [, started] = starting.shows;
    await page.goto("/up-next");
    await expect(featured(page)).toContainText(starting.watching.titleName);
    await expect(tiles(page)).toHaveCount(3);

    await tile(page, started).click();
    await expect(page).toHaveURL(`/titles/${started.libraryEntryId}`, PATIENCE);
    // The page's main button: its episode's row has one of the same name.
    await page.getByRole("button", { name: /^Mark Season 1, Episode 1 — / }).first().click();
    await expect(page.getByText("Mark S1 E2 watched")).toBeVisible(PATIENCE);
    await page.goBack();

    // The latest watch leads, and is off the shelf.
    await expect(featured(page)).toContainText(started.titleName, PATIENCE);
    await expect(featured(page)).toContainText("S1 E2");
    await expect(tile(page, started)).toHaveCount(0);
    await expect(tiles(page)).toHaveCount(2);

    await tile(page, starting.film).click();
    await expect(page).toHaveURL(`/titles/${starting.film.libraryEntryId}`, PATIENCE);
    await page.getByText("Mark watched", { exact: true }).click();
    await expect(page.getByText("Watch again")).toBeVisible(PATIENCE);
    await page.goBack();

    await expect(featured(page)).toContainText(started.titleName, PATIENCE);
    await expect(tile(page, starting.film)).toHaveCount(0);
    await expect(tiles(page)).toHaveCount(1);

    // A later watch of the other show, from its row: the started one drops to Keep watching.
    const other = keepWatching(page).locator("li", {
      has: page.getByRole("link", { name: new RegExp(starting.watching.titleName) }),
    });
    await other.getByRole("button", { name: /Season 1, Episode 2 — .* watched$/ }).click();
    await expect(other).toContainText("S1 E3", { timeout: 10_000 });

    await expect(async () => {
      await page.reload();
      await expect(featured(page)).toContainText("S1 E3", { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await expect(featured(page)).toContainText(starting.watching.titleName);
    await expect(keepWatching(page)).toContainText(started.titleName);
    await expect(tile(page, started)).toHaveCount(0);
  });
});

test.describe("with nothing to start", () => {
  test.use({ storageState: path.join(AUTH, "tonight-not-started-nothing.json") });

  test("the shelf isn't there", async ({ page }) => {
    await page.goto("/up-next");
    await expect(featured(page)).toBeVisible();
    await expect(page.getByRole("heading", { name: "Start something new" })).toHaveCount(0);
  });
});
