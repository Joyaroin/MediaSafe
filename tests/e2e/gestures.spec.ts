import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { and, eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { HOLD_MS } from "@/app/(signed-in)/library/use-hold-to-select";

import { signIn, withDb } from "./support/ended-session";
import { test } from "./support/fake-title";
import { seedFixtureSession } from "./support/fixture-session";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFilm } from "./support/fixture-film";
import { toStorageState } from "./support/storage-state";

/**
 * Charcoal 14, issue #408 — swipe to mark and paint to mark (handoff §11.3), in a browser.
 * The rules are `tests/swipe-to-mark.test.ts` and `tests/paint-to-mark.test.ts`; this holds
 * the bindings to them: what a drag records, what it leaves alone, and the stroke's one Undo.
 *
 * A mouse drives both: the bindings read pointer events, which a mouse sends as a finger
 * does. Its own fixture account, serial, because each test is a write the next one reads.
 */

let swiped: SeededTitle;
let featuredShow: SeededTitle;
let painted: SeededTitle;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  painted = await seedShowWithSeason(session.userId, { episodes: 7, watched: [1] });
  swiped = await seedShowWithSeason(session.userId, { episodes: 4, watched: [1] });
  // Watched last, so it is Tonight's featured show and `swiped` is a row under it.
  featuredShow = await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "gestures-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "gestures-session.json") });

/** A Server Action — every write in this application is one. */
const isAction = (request: Request) =>
  request.method() === "POST" && request.headers()["next-action"] !== undefined;

const row = (page: Page, show: SeededTitle) =>
  page.locator("li", { has: page.getByRole("link", { name: new RegExp(show.titleName) }) });
const markRow = (show: SeededTitle, episode: number) =>
  `Mark ${show.titleName}, Season 1, Episode ${episode} — Fixture Episode ${episode}, watched`;

/** Press at `from`, move by `dx`/`dy` in small steps, and report the tick before letting go. */
async function drag(page: Page, target: Locator, dx: number, dy: number) {
  await target.scrollIntoViewIfNeeded();
  const box = (await target.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
}

test.describe("swipe a row to mark", () => {
  test("a swipe short of 40px records nothing, and the row does not move", async ({ page }) => {
    await page.goto("/up-next");
    await expect(page.locator("[data-featured]").filter({ visible: true })).toContainText(
      featuredShow.titleName,
    );
    const target = row(page, swiped);
    await expect(target).toBeVisible();
    const before = await target.boundingBox();

    await drag(page, target, 30, 0);
    // The wash has grown under the finger, but the row itself stayed put.
    const wash = await target
      .locator("[data-swipe-wash]")
      .evaluate((layer) => layer.getBoundingClientRect().width);
    expect(wash).toBeGreaterThan(20);
    expect(wash).toBeLessThan(40);
    expect((await target.boundingBox())!.x).toBe(before!.x);
    await page.mouse.up();

    await expect(target.getByRole("button", { name: markRow(swiped, 2) })).toBeVisible();
    await expect(page.locator("[data-undo-bar]")).toHaveCount(0);
    // The claimed drag's click is swallowed: the row's link did not navigate.
    await expect(page).toHaveURL(/\/up-next$/);
  });

  test("a mostly vertical drag is the list's, and records nothing", async ({ page }) => {
    await page.goto("/up-next");
    const target = row(page, swiped);
    await drag(page, target, 45, 120);
    await page.mouse.up();

    await expect(target.getByRole("button", { name: markRow(swiped, 2) })).toBeVisible();
    await expect(page.locator("[data-undo-bar]")).toHaveCount(0);
  });

  test("a press inside the back-gesture edge is left alone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/up-next");
    const target = row(page, swiped);
    const box = (await target.boundingBox())!;

    await page.mouse.move(10, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(150, box.y + box.height / 2, { steps: 12 });
    await page.mouse.up();

    await expect(page.locator("[data-undo-bar]")).toHaveCount(0);
  });

  test("past 40px the tick fills, and letting go records the episode", async ({ page }) => {
    await page.goto("/up-next");
    const target = row(page, swiped);

    await drag(page, target, 80, 0);
    // Armed: the tick is drawn filled, as letting go will record.
    await expect(
      target.getByRole("button", { name: markRow(swiped, 2) }).locator("span").first(),
    ).toHaveClass(/\bbg-text\b/);
    const marked = page.waitForResponse((response) => isAction(response.request()));
    await page.mouse.up();

    // From here it is the mark from a row: the hold, and Undo in the shared message.
    await expect(
      page.locator("[data-undo-bar]").getByRole("button", { name: /^Undo marking/ }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/up-next$/);
    /* In its row, or on the card: once the save lands the show just watched is the pick. */
    await expect(page.getByRole("button", { name: markRow(swiped, 3) })).toBeVisible();

    await marked;
    await page.reload();
    // Now the show watched most recently, so it is featured rather than a row.
    await expect(page.getByRole("button", { name: markRow(swiped, 3) })).toBeVisible();
  });
});

test.describe("paint to mark", () => {
  // Tall enough that the whole season is on screen at once: a stroke is drawn over rows the
  // reader can see, and a mouse cannot press outside the viewport.
  test.use({
    viewport: { width: 1280, height: 1800 },
    contextOptions: { reducedMotion: "reduce" },
  });

  const episodes = (page: Page) => page.getByRole("region", { name: "Episodes" });
  const tick = (page: Page, episode: number) =>
    episodes(page).getByRole("button", {
      name: `Mark Season 1, Episode ${episode} — Fixture Episode ${episode} watched`,
    });
  const episodeRow = (page: Page, episode: number) =>
    episodes(page).locator("li", { hasText: `Fixture Episode ${episode}` });

  const bar = (page: Page) => page.locator("[data-undo-bar]:not([data-leaving])");
  const failed = (page: Page) => page.getByRole("alert").filter({ hasText: "That did not save" });

  async function beginPaint(page: Page, from: number, through: number) {
    // The synopsis arrives at its own height, which moves the rows and ends a hold.
    await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
    await episodeRow(page, through).scrollIntoViewIfNeeded();
    const startTick = tick(page, from);
    await expect(episodeRow(page, from)).toContainText("Up next");
    await startTick.click({ trial: true });
    const start = (await startTick.boundingBox())!;
    const last = (await episodeRow(page, through).boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await expect(startTick.locator("[data-hold-ring]")).toHaveCount(1);
    await expect(startTick).toHaveAttribute("data-painting", "");
    await page.mouse.move(start.x + start.width / 2, last.y + last.height / 2, { steps: 16 });
    await expect(tick(page, through).locator(".bg-text")).toBeVisible();
  }

  async function paint(page: Page, from: number, through: number) {
    await beginPaint(page, from, through);
    await page.mouse.up();
  }

  /** A hold on a tick a stroke can't start from, dragged down the list: nothing begins. */
  async function paintsNothing(page: Page, from: number, through: number) {
    await episodeRow(page, through).scrollIntoViewIfNeeded();
    const held = tick(page, from);
    await held.click({ trial: true });
    const start = (await held.boundingBox())!;
    const last = (await episodeRow(page, through).boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await expect(episodes(page).locator("[data-hold-ring]")).toHaveCount(0);
    await page.waitForTimeout(HOLD_MS + 200);
    await expect(episodes(page).locator("[data-hold-ring], [data-painting]")).toHaveCount(0);
    const endY = through === from ? start.y + start.height + 30 : last.y + last.height / 2;
    await page.mouse.move(start.x + start.width / 2, endY, { steps: 16 });
    await expect(episodes(page).locator("[data-painting]")).toHaveCount(0);
    await page.mouse.up();
  }

  /** The watches of one episode, counted in the database. */
  const watchesOf = (show: SeededTitle, episodeNo: number) =>
    withDb(async (db) => {
      const rows = await db
        .select({ id: schema.watch.id })
        .from(schema.watch)
        .innerJoin(schema.episode, eq(schema.episode.id, schema.watch.episodeId))
        .where(
          and(eq(schema.watch.libraryEntryId, show.libraryEntryId), eq(schema.episode.episodeNo, episodeNo)),
        );
      return rows.length;
    });

  async function holdWrite(page: Page, field: "upToEpisodeId" | "episodeId" | "sourceKey" | "target") {
    let capture!: (route: Route) => void;
    const captured = new Promise<Route>((resolve) => { capture = resolve; });
    type Outcome = "continue" | "abort" | "drop answer";
    let resume!: (outcome: Outcome) => void;
    const decision = new Promise<Outcome>((resolve) => { resume = resolve; });
    let holding = false;
    async function hold(route: Route) {
      if (holding || !isAction(route.request()) || !route.request().postData()?.includes(`"${field}"`)) {
        return route.fallback();
      }
      holding = true;
      capture(route);
      const outcome = await decision;
      if (outcome === "continue") return route.continue();
      if (outcome === "drop answer") expect((await route.fetch()).ok()).toBe(true);
      return route.abort("failed");
    }
    await page.route("**/*", hold);
    return {
      captured,
      async release(outcome: Outcome = "continue") {
        await captured;
        resume(outcome);
      },
    };
  }

  /** Numbers below `count`, the same ones for the same seed. */
  function drawFrom(seed: number) {
    let next = seed;
    return (count: number) => {
      next = (Math.imul(next, 1664525) + 1013904223) >>> 0;
      return Math.floor((next / 2 ** 32) * count);
    };
  }

  const watchForTwoBars = (page: Page) =>
    page.addInitScript(() => {
      new MutationObserver(() => {
        if (document.querySelectorAll("[data-undo-bar]").length > 1) {
          document.documentElement.dataset.duplicateUndo = "true";
        }
      }).observe(document, { childList: true, subtree: true });
    });

  /** To a title from wherever the page is, without loading the app again: marks, a held save
   *  and the bar all stay. */
  async function reopen(page: Page, show: SeededTitle) {
    await page.getByRole("link", { name: "Library", exact: true }).filter({ visible: true }).click();
    await expect(page).toHaveURL(/\/library/);
    await page.getByRole("button", { name: new RegExp(show.titleName) }).click();
    await expect(page).toHaveURL(new RegExp(show.libraryEntryId));
    await expect(page.getByRole("heading", { level: 1, name: show.titleName })).toBeVisible();
    // The synopsis arrives on its own and moves the rows under it, away from a held pointer.
    await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
  }

  /** Every row as it reads: its words, *Up next* and the count of watches among them, and
   *  whether it is ticked. */
  const rowsOf = (page: Page) =>
    episodes(page).locator("li").evaluateAll((rows) =>
      rows.map((row) => {
        const button = row.querySelector("button");
        const words = row.textContent;
        const ticked = button?.getAttribute("aria-haspopup") === "dialog";
        return `${words}${ticked ? " [ticked]" : ""}${!button || button.disabled ? " [busy]" : ""}`;
      }),
    );

  /** The rows once nothing is still saving or being drawn. */
  async function settledRows(page: Page) {
    await expect(episodes(page).locator("li")).toHaveCount(8);
    await expect.poll(async () => (await rowsOf(page)).filter((row) => row.includes("[busy]"))).toEqual([]);
    return rowsOf(page);
  }

  const seasonMark = (page: Page) => episodes(page).getByRole("button", { name: /^Mark (season|the rest)$/ });
  const confirmMark = (page: Page) => page.getByRole("dialog").getByRole("button", { name: /^Record / });
  const earlierOffer = (page: Page) => bar(page).getByRole("button", { name: /^Also mark/ });

  const keepUndoOpen = (page: Page) => page.addInitScript(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
      real(run, ms === 6000 ? 2 ** 30 : ms, ...rest)) as typeof window.setTimeout;
  });

  async function chooseSeason(page: Page, season: number) {
    const chip = page.getByRole("group", { name: "Choose a season" })
      .getByRole("button", { name: new RegExp(`^Season ${season}(?:\\s|$)`) });
    await chip.click();
    await expect(chip).toHaveAttribute("aria-pressed", "true");
  }

  async function watchScreens(
    page: Page, state: string, folder = process.env.WATCH_742_SCREENSHOTS, prepare?: () => Promise<void>,
  ) {
    if (!folder) return;
    mkdirSync(folder, { recursive: true });
    const viewport = page.viewportSize()!;
    for (const [name, width, height] of [["desktop", 1360, 1024], ["phone", 390, 844]] as const) {
      await page.setViewportSize({ width, height });
      await prepare?.();
      await page.screenshot({ path: path.join(folder, `${state}-${name}.png`) });
    }
    await page.setViewportSize(viewport);
  }

  async function matchesReload(page: Page) {
    const rows = await settledRows(page);
    await page.reload();
    expect(await settledRows(page)).toEqual(rows);
  }

  test("retrying Undo after a dropped reply keeps the earlier watches and returns focus to main", async ({ page, tmdb }) => {
    const userId = await signIn(page);
    const fixture = tmdb({ backdrop: false, cast: false, crew: false, services: 0 });
    const show = await seedShowWithSeason(userId, {
      episodes: 8, watched: [], name: "Evening Series", tmdbId: fixture.tmdbId,
    });
    const { episodeId, newest } = await withDb(async (db) => {
      const [episode] = await db.select({ id: schema.episode.id, titleId: schema.episode.titleId })
        .from(schema.episode)
        .innerJoin(schema.libraryEntry, eq(schema.libraryEntry.titleId, schema.episode.titleId))
        .where(and(eq(schema.libraryEntry.id, show.libraryEntryId), eq(schema.episode.episodeNo, 1)));
      await db.update(schema.title).set({ posterPath: null }).where(eq(schema.title.id, episode.titleId));
      const rows = await db.insert(schema.watch).values([null, new Date("2024-01-01"), new Date("2025-01-01")]
        .map((watchedAt, index) => ({
          userId, libraryEntryId: show.libraryEntryId, titleId: episode.titleId, episodeId: episode.id,
          watchedAt, source: "e2e-fixture", sourceKey: `${show.libraryEntryId}-${index}`,
        }))).returning({ id: schema.watch.id, watchedAt: schema.watch.watchedAt });
      return { episodeId: episode.id, newest: rows.find(({ watchedAt }) => watchedAt?.getUTCFullYear() === 2025)!.id };
    });
    const row = episodeRow(page, 1);
    const screens = (state: string) => {
      const folder = process.env.WATCH_797_SCREENSHOTS;
      return folder ? watchScreens(page, state, folder,
        () => row.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }))) : undefined;
    };
    await page.goto(`/titles/${show.libraryEntryId}`);
    await expect(page.getByRole("main").getByText("A show the fixture made up.")).toBeVisible();
    await expect(row).toContainText("×3");
    const first = await holdWrite(page, "target");
    await row.getByRole("button", { name: /Change this watch/ }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await screens("undo-menu");
    await page.getByRole("dialog").getByRole("button", { name: /^Undo/ }).click();
    const params = JSON.parse((await first.captured).request().postData()!)[0];
    expect(params).toEqual({ libraryEntryId: show.libraryEntryId, episodeId, target: `id:${newest}` });
    await expect(row).toContainText("×2");
    expect(await watchesOf(show, 1)).toBe(3);
    await screens("undo-pending");
    await first.release("drop answer");

    const retry = failed(page).getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    await expect(row).toContainText("×3");
    expect(await watchesOf(show, 1)).toBe(2);
    await screens("undo-reply-dropped");

    const resent = await holdWrite(page, "target");
    await retry.focus();
    await expect(retry).toBeFocused();
    await retry.press("Enter");
    expect(JSON.parse((await resent.captured).request().postData()!)[0]).toEqual(params);
    await expect(retry).toBeFocused();
    await expect(row).toContainText("×2");
    await screens("undo-retry-pending");
    await resent.release();
    await expect(failed(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    await expect(row).toContainText("×2");
    expect(await watchesOf(show, 1)).toBe(2);
    await screens("undo-retry-saved");
    await matchesReload(page);
  });

  test("a landed season save takes the lost tick alert down and returns focus to main", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const mark = await holdWrite(page, "episodeId");
    await tick(page, 2).click();
    expect((await mark.captured).request().postData()).toContain('"onlyIfUnwatched":true');
    await mark.release("abort");

    const retry = failed(page).getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    expect(await watchesOf(show, 2)).toBe(0);
    await watchScreens(page, "lost-tick");
    const bulk = await holdWrite(page, "upToEpisodeId");
    await seasonMark(page).click();
    await confirmMark(page).click();
    expect(JSON.parse((await bulk.captured).request().postData()!)[0].upToEpisodeId).toBeTruthy();
    await retry.focus();
    await expect(retry).toBeFocused();
    await watchScreens(page, "season-pending");
    await bulk.release();
    await expect(failed(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    await expect(retry).toHaveCount(0);
    expect(await watchesOf(show, 2)).toBe(1);
    await watchScreens(page, "season-saved");
    await matchesReload(page);
  });

  test("a lost Mark the rest raises its alert, and its Try again returns focus to main", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const first = await holdWrite(page, "upToEpisodeId");
    await seasonMark(page).click();
    await confirmMark(page).click();
    await first.captured;
    // Both pressed before the first is answered, so neither is sent until it is.
    const rest = await holdWrite(page, "upToEpisodeId");
    await episodeRow(page, 1).click({ button: "right" });
    await page.getByRole("dialog").getByRole("button", { name: /^Unwatch/ }).click();
    await seasonMark(page).click();
    await confirmMark(page).click();
    await first.release();
    expect((await rest.captured).request().postData()).toContain('"upToEpisodeId"');
    expect(await watchesOf(show, 1), "the Mark season and the Unwatch have landed").toBe(0);
    expect(await watchesOf(show, 2)).toBe(1);
    await expect(failed(page)).toHaveCount(0);
    await rest.release("abort");

    const retry = failed(page).getByRole("button", { name: "Try again" });
    await expect(failed(page)).toHaveCount(1);
    expect(await watchesOf(show, 1)).toBe(0);
    await watchScreens(page, "lost-rest");
    await retry.focus();
    await expect(retry).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(failed(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    expect(await watchesOf(show, 1)).toBe(1);
    await watchScreens(page, "rest-saved");
    await matchesReload(page);
  });

  test("a season save covers a pending tick that its confirmation did not count", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const mark = await holdWrite(page, "episodeId");
    const bulk = await holdWrite(page, "upToEpisodeId");
    await tick(page, 2).click();
    await mark.captured;
    await seasonMark(page).click();
    await expect(confirmMark(page)).toHaveText("Record 6 episodes");
    await confirmMark(page).click();
    await expect(tick(page, 2)).toHaveCount(0);
    expect(await watchesOf(show, 2)).toBe(0);
    await mark.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await bulk.captured;
    await expect(tick(page, 2)).toHaveCount(0);
    expect(await watchesOf(show, 2)).toBe(0);
    await bulk.release();
    await expect(failed(page)).toHaveCount(0);
    expect(await watchesOf(show, 2)).toBe(1);
    await matchesReload(page);
  });

  test("a season confirmation keeps the count it opened with after a pending tick is lost", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const mark = await holdWrite(page, "episodeId");
    await tick(page, 2).click();
    await mark.captured;
    await seasonMark(page).click();
    await expect(confirmMark(page)).toHaveText("Record 6 episodes");
    await mark.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expect(confirmMark(page)).toHaveText("Record 6 episodes");
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(tick(page, 2)).toBeEnabled();
    expect(await watchesOf(show, 2)).toBe(0);
  });

  test("a tick after a stroke's lost answer matches a reload without a rewatch", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const stroke = await holdWrite(page, "upToEpisodeId");
    await paint(page, 2, 3);
    await stroke.captured;
    await stroke.release("drop answer");
    await expect(failed(page)).toHaveCount(1);
    await expect(tick(page, 2)).toBeEnabled();
    expect(await watchesOf(show, 2)).toBe(1);
    await watchScreens(page, "stroke-answer-lost");
    await tick(page, 2).click();
    await expect(bar(page)).toContainText("S1 E2");
    expect(await watchesOf(show, 2)).toBe(1);
    // The next answered save of episode 3 reconciles its own gap. Held, so the alert is looked
    // at before that answer and after it, however fast the save is.
    const last = await holdWrite(page, "episodeId");
    await tick(page, 3).click();
    await last.captured;
    await expect(failed(page)).toHaveCount(1);
    // Standing: a resolved alert stays in the page while it fades.
    await expect(failed(page)).not.toHaveAttribute("data-leaving", "true");
    await last.release();
    await expect(bar(page)).toContainText("S1 E3");
    await expect(failed(page)).toHaveCount(0);
    expect(await watchesOf(show, 3)).toBe(1);
    await matchesReload(page);
  });

  test("the active stroke refuses the title's main tick, list ticks and watch menu", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const mainTick = page.getByRole("button", { name: "Mark Season 1, Episode 2 — Fixture Episode 2 watched", exact: true }).first();
    await expect(mainTick).toBeEnabled();
    await expect(mainTick).toHaveText(/Mark S1 E2 watched/i);
    const saves: Request[] = [];
    page.on("request", (request) => { if (isAction(request)) saves.push(request); });

    await beginPaint(page, 2, 3);
    await mainTick.press("Enter");
    const other = (await tick(page, 4).boundingBox())!;
    const touch = await page.context().newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", {
      type: "touchStart",
      touchPoints: [{ x: other.x + other.width / 2, y: other.y + other.height / 2 }],
    });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await episodeRow(page, 1).getByRole("button", { name: /Change this watch/ }).press("Enter");
    await seasonMark(page).press("Enter");
    await expect(page.getByRole("dialog", { includeHidden: false })).toHaveCount(0);
    await expect(tick(page, 2)).toHaveAttribute("data-painting", "");
    const folder = process.env.WATCH_742_SCREENSHOTS;
    if (folder) {
      mkdirSync(folder, { recursive: true });
      await page.screenshot({ path: path.join(folder, "painting-desktop.png") });
    }
    expect(await watchesOf(show, 2)).toBe(0);
    expect(await watchesOf(show, 4)).toBe(0);
    expect(saves).toHaveLength(0);
    const saved = page.waitForResponse((response) => isAction(response.request()));
    await page.mouse.up();
    expect((await saved).request().postData()).toContain('"upToEpisodeId"');
    await expect(bar(page)).toContainText("2 episodes marked");
    expect(saves).toHaveLength(1);
    expect(await watchesOf(show, 2)).toBe(1);
    expect(await watchesOf(show, 4)).toBe(0);
    await matchesReload(page);

    if (folder) {
      await page.setViewportSize({ width: 390, height: 844 });
      await beginPaint(page, 4, 5);
      await page.screenshot({ path: path.join(folder, "painting-phone.png") });
      await page.mouse.up();
      await expect(bar(page)).toContainText("2 episodes marked");
    }
  });

  const pressSeason = (page: Page, season: number) =>
    page.getByRole("group", { name: "Choose a season" })
      .getByRole("button", { name: new RegExp(`^Season ${season}(?:\\s|$)`) })
      .press("Enter");

  /** The stroke painted from episode 2 saved nothing, and the page's controls take a press. */
  async function controlsAnswer(page: Page, show: SeededTitle, saves: readonly Request[]) {
    await expect(episodes(page).locator("[data-hold-ring], [data-painting]")).toHaveCount(0);
    const before = saves.length;
    await episodeRow(page, 1).getByRole("button", { name: /Change this watch/ }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await tick(page, 5).click();
    await expect(bar(page)).toContainText("S1 E5");
    expect(saves).toHaveLength(before + 1);
    expect(await watchesOf(show, 1)).toBe(1);
    for (const painted of [3, 4]) expect(await watchesOf(show, painted)).toBe(0);
    expect(await watchesOf(show, 5)).toBe(1);
    // And a stroke starts again, from wherever Up next is now. It fills the gaps before it too.
    const next = (await rowsOf(page)).findIndex((row) => row.includes("Up next")) + 1;
    await paint(page, next, next + 1);
    await expect(bar(page)).toContainText(/\d episodes marked/);
  }

  /** Every save the page asks for, reads of a title's state after a lost one aside. */
  function savesOf(page: Page) {
    const saves: Request[] = [];
    page.on("request", (request) => {
      if (isAction(request) && /"(episodeId|upToEpisodeId|sourceKey)"/.test(request.postData() ?? "")) {
        saves.push(request);
      }
    });
    return saves;
  }

  for (const [when, begin] of [
    ["a stroke", (page: Page) => beginPaint(page, 2, 4)],
    ["the hold before one", async (page: Page) => {
      await tick(page, 2).hover();
      await page.mouse.down();
      await expect(tick(page, 2).locator("[data-hold-ring]")).toHaveCount(1);
    }],
  ] as const) {
    test(`choosing another season during ${when} ends it, and every control still answers`, async ({ page }) => {
      const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1], nextSeason: 2 });
      await page.goto(`/titles/${show.libraryEntryId}`);
      await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
      const saves = savesOf(page);
      const errors: Error[] = [];
      page.on("pageerror", (error) => errors.push(error));

      await begin(page);
      await pressSeason(page, 2);
      await expect(episodes(page).getByRole("button", { name: /^Mark Season 2, Episode 1 / })).toBeVisible();
      await page.waitForTimeout(HOLD_MS + 200);
      await expect(episodes(page).locator("[data-hold-ring], [data-painting]")).toHaveCount(0);
      await page.mouse.move(400, 400, { steps: 4 });
      await page.mouse.up();
      expect(saves).toHaveLength(0);

      await chooseSeason(page, 1);
      expect(await watchesOf(show, 2)).toBe(0);
      await controlsAnswer(page, show, saves);
      expect(errors).toEqual([]);
    });
  }

  for (const [elsewhere, what] of [
    [6, "moves Up next off the held tick"],
    [2, "ticks the held episode"],
  ] as const) {
    test(`an answer that ${what} during a stroke ends it, and every control still answers`, async ({ page }) => {
      const userId = await signIn(page);
      const other = await seedShowWithSeason(userId, { episodes: 8, watched: [1] });
      const show = await seedShowWithSeason(userId, { episodes: 8, watched: [1] });
      // Another title's save, left behind unanswered: its answer reads this page again.
      await page.goto(`/titles/${other.libraryEntryId}`);
      const held = await holdWrite(page, "episodeId");
      await tick(page, 2).click();
      await held.captured;
      await reopen(page, show);
      const saves = savesOf(page);

      await beginPaint(page, 2, 4);
      await withDb(async (db) => {
        const [there] = await db
          .select({ episodeId: schema.episode.id, titleId: schema.episode.titleId })
          .from(schema.episode)
          .innerJoin(schema.title, eq(schema.title.id, schema.episode.titleId))
          .where(and(eq(schema.title.name, show.titleName), eq(schema.episode.episodeNo, elsewhere)));
        await db.insert(schema.watch).values({
          ...there!, userId, libraryEntryId: show.libraryEntryId, watchedAt: new Date(),
          source: "e2e-fixture", sourceKey: `elsewhere-${show.libraryEntryId}`,
        });
      });
      await held.release();
      await expect(episodeRow(page, elsewhere === 6 ? 7 : 3)).toContainText("Up next");
      await expect(episodes(page).locator("[data-painting]")).toHaveCount(0);
      // The finger is still down: moving and lifting it start and save nothing.
      const row4 = (await episodeRow(page, 4).boundingBox())!;
      await page.mouse.move(row4.x + 40, row4.y + 10, { steps: 4 });
      await page.waitForTimeout(HOLD_MS + 200);
      await expect(episodes(page).locator("[data-hold-ring], [data-painting]")).toHaveCount(0);
      await page.mouse.up();
      expect(saves).toHaveLength(0);
      expect(await watchesOf(show, 2)).toBe(elsewhere === 2 ? 1 : 0);

      await controlsAnswer(page, show, saves);
    });
  }

  test("a page hidden during a stroke ends it, and lets the pointer go", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
    const saves = savesOf(page);
    const setVisibility = (state: "hidden" | "visible") => page.evaluate((visibilityState) => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: visibilityState });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
    const holdsPointer = () => tick(page, 2).evaluate((button) => button.hasPointerCapture(1));

    await beginPaint(page, 2, 4);
    expect(await holdsPointer()).toBe(true);
    await setVisibility("hidden");
    await expect(episodes(page).locator("[data-painting]")).toHaveCount(0);
    expect(await holdsPointer()).toBe(false);
    await setVisibility("visible");
    await page.mouse.move(400, 400, { steps: 4 });
    await page.mouse.up();
    expect(saves).toHaveLength(0);
    expect(await watchesOf(show, 2)).toBe(0);
    await controlsAnswer(page, show, saves);
  });

  test("Back during a stroke ends it, and the title's controls answer when it is opened again", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto("/library");
    await reopen(page, show);
    const saves = savesOf(page);
    await beginPaint(page, 2, 4);
    await page.evaluate(() => history.back());
    await expect(page).toHaveURL(/\/library/);
    await page.mouse.up();
    await reopen(page, show);
    expect(saves).toHaveLength(0);
    expect(await watchesOf(show, 2)).toBe(0);
    await controlsAnswer(page, show, saves);
  });

  test("Also mark counts the remaining earlier episodes and records them when pressed", async ({ page }) => {
    await keepUndoOpen(page);
    const show = await seedShowWithSeason(await signIn(page), {
      episodes: 4, watched: [1], nextSeason: 4,
    });
    await page.goto(`/titles/${show.libraryEntryId}`);
    await chooseSeason(page, 2);
    await episodes(page).getByRole("button", { name: /^Mark Season 2, Episode 2 / }).click();
    await expect(earlierOffer(page)).toHaveText("Also mark 4 earlier");
    await watchScreens(page, "earlier-four");

    await chooseSeason(page, 1);
    const bulk = await holdWrite(page, "upToEpisodeId");
    await seasonMark(page).click();
    await confirmMark(page).click();
    await bulk.captured;
    await expect(earlierOffer(page)).toHaveText("Also mark 1 earlier");
    await bulk.release();
    await expect(episodeRow(page, 4).getByRole("button", { name: /Change this watch/ })).toBeEnabled();
    await watchScreens(page, "earlier-one");

    await chooseSeason(page, 2);
    const also = await holdWrite(page, "upToEpisodeId");
    await earlierOffer(page).click();
    await also.captured;
    await expect(earlierOffer(page)).toHaveCount(0);
    await also.release();
    await expect(episodeRow(page, 1).getByRole("button", { name: /Change this watch/ })).toBeEnabled();
    const live = await rowsOf(page);
    await page.reload();
    await chooseSeason(page, 2);
    expect(await rowsOf(page)).toEqual(live);
  });

  test("the last earlier gap closing moves focus from Also mark to Undo", async ({ page }) => {
    await keepUndoOpen(page);
    const show = await seedShowWithSeason(await signIn(page), {
      episodes: 4, watched: [1, 2, 3, 4], nextSeason: 4,
    });
    await page.goto(`/titles/${show.libraryEntryId}`);
    await chooseSeason(page, 2);
    await episodes(page).getByRole("button", { name: /^Mark Season 2, Episode 1 / }).click();
    await expect(bar(page)).toContainText("S2 E1");
    await expect(earlierOffer(page)).toHaveCount(0);

    await chooseSeason(page, 1);
    await episodeRow(page, 4).getByRole("button", { name: /Change this watch/ }).click();
    const removal = await holdWrite(page, "episodeId");
    await page.getByRole("dialog").getByRole("button", { name: /^Unwatch/ }).click();
    expect((await removal.captured).request().postData()).not.toContain('"sourceKey"');
    await expect(earlierOffer(page)).toHaveText("Also mark 1 earlier");
    await earlierOffer(page).focus();
    await expect(earlierOffer(page)).toBeFocused();
    await removal.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expect(earlierOffer(page)).toHaveCount(0);
    await expect(bar(page).getByRole("button", { name: "Undo", exact: true })).toBeFocused();
    expect(await watchesOf(show, 4)).toBe(1);
    await watchScreens(page, "earlier-gone");
  });

  test("a deliberate menu Rewatch has its own save even while the episode's tick is pending", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const mark = await holdWrite(page, "episodeId");
    await tick(page, 2).click();
    const first = JSON.parse((await mark.captured).request().postData()!)[0];
    expect(first.onlyIfUnwatched).toBe(true);
    await episodeRow(page, 2).click({ button: "right" });
    const menu = page.getByRole("dialog");
    await expect(menu).toContainText("Fixture Episode 2");
    await menu.getByRole("button", { name: /^Rewatch/ }).click();
    await expect(menu).toHaveCount(0);
    expect(await watchesOf(show, 2)).toBe(0);

    const second = page.waitForResponse((response) =>
      isAction(response.request()) && response.request().postData()?.includes('"onlyIfUnwatched":false') === true,
    );
    await mark.release();
    const params = JSON.parse((await second).request().postData()!)[0];
    expect(params).toMatchObject({ libraryEntryId: show.libraryEntryId, episodeId: first.episodeId });
    expect(params.sourceKey).not.toBe(first.sourceKey);
    await expect(episodeRow(page, 2)).toContainText("×2");
    expect(await watchesOf(show, 2)).toBe(2);
    await watchScreens(page, "deliberate-rewatch");
    await matchesReload(page);
  });

  test("a hold that drifts before the ring closes is a scroll, and records nothing", async ({
    page,
  }) => {
    await page.goto(`/titles/${painted.libraryEntryId}`);
    await drag(page, tick(page, 2), 0, 80);
    await page.mouse.up();

    await expect(tick(page, 2)).toBeVisible();
    await expect(bar(page)).toHaveCount(0);
  });

  test("hold, drag down, let go: one write for the stroke, and one Undo for all of it", async ({
    page,
  }) => {
    await page.goto(`/titles/${painted.libraryEntryId}`);
    const held = await holdWrite(page, "upToEpisodeId");
    const requests: Request[] = [];
    page.on("request", (request) => {
      if (isAction(request)) requests.push(request);
    });
    await paint(page, 2, 5);

    const stroke = await held.captured;
    await expect(bar(page)).toHaveCount(1);
    await expect(bar(page)).toContainText(painted.titleName);
    await expect(bar(page)).toContainText("4 episodes marked");
    for (const filled of [2, 3, 4, 5]) await expect(tick(page, filled)).toHaveCount(0);
    await expect(episodeRow(page, 6)).toContainText("Up next");

    const snapshots = process.env.UNDO_SCREENSHOTS;
    if (snapshots) {
      const desktop = page.viewportSize()!;
      await page.screenshot({ path: path.join(snapshots, "saving-stroke-desktop.png") });
      await page.setViewportSize({ width: 390, height: 664 });
      await expect(bar(page)).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: path.join(snapshots, "saving-stroke-phone.png") });
      await page.setViewportSize(desktop);
    }

    await bar(page).getByRole("button", { name: "Undo marking 4 episodes watched" }).click();
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    expect(requests).toEqual([stroke.request()]);

    const undone = page.waitForResponse((response) =>
      isAction(response.request()) && response.request() !== stroke.request(),
    );
    await held.release();
    await undone;
    await expect(tick(page, 2)).toBeEnabled();
    await expect(episodeRow(page, 2)).toContainText("Up next");
    expect(requests).toHaveLength(2);
    expect(JSON.parse(requests[1].postData()!)[0].sourceKey)
      .toBe(JSON.parse(stroke.request().postData()!)[0].sourceKey);
    await page.reload();
    for (const unwatched of [2, 3, 4, 5]) await expect(tick(page, unwatched)).toBeEnabled();
  });

  test("a stroke that catches up a show and its Undo update the title state", async ({ page }) => {
    const userId = await signIn(page);
    const show = await seedShowWithSeason(userId, { episodes: 4, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const main = page.getByRole("main");
    const watching = main.getByRole("button", { name: "Watching", exact: true });
    const caughtUp = main.getByRole("button", { name: "Waiting for new episodes", exact: true });
    await expect(watching).toBeVisible();

    const held = await holdWrite(page, "upToEpisodeId");
    await paint(page, 2, 4);
    const stroke = await held.captured;
    expect(stroke.request().postData()).toContain(show.libraryEntryId);
    await expect(bar(page)).toContainText("3 episodes marked");
    await expect(watching).toBeVisible();
    await held.release();
    await expect(caughtUp).toBeVisible();

    await bar(page).getByRole("button", { name: /^Undo/ }).click();
    await expect(watching).toBeVisible();
    await page.reload();
    await expect(watching).toBeVisible();
    await expect(tick(page, 2)).toBeEnabled();
  });

  test("a dropped stroke restores its rows and takes away just its own offer", async ({ page }) => {
    await page.goto(`/titles/${painted.libraryEntryId}`);
    const held = await holdWrite(page, "upToEpisodeId");
    await paint(page, 2, 3);
    await held.captured;
    await expect(bar(page)).toContainText("2 episodes marked");
    await expect(tick(page, 3)).toHaveCount(0);
    await bar(page).getByRole("button", { name: /^Undo/ }).focus();

    await held.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    await expect(tick(page, 3)).toBeEnabled();
    await page.reload();
    await expect(tick(page, 3)).toBeEnabled();
  });

  async function saveStrokeScreens(page: Page, state: string, visible: Locator) {
    const folder = process.env.UNDO_SCREENSHOTS;
    if (!folder) return;
    const desktop = page.viewportSize()!;
    await visible.scrollIntoViewIfNeeded();
    await expect(visible).toBeInViewport();
    await page.screenshot({ path: path.join(folder, `stroke-retry-${state}-desktop.png`) });
    await page.setViewportSize({ width: 390, height: 760 });
    await visible.scrollIntoViewIfNeeded();
    await expect(visible).toBeInViewport();
    await page.screenshot({ path: path.join(folder, `stroke-retry-${state}-phone.png`) });
    await page.setViewportSize(desktop);
  }

  async function dropStrokeAndHoldRetry(page: Page, show: SeededTitle, captureFailure = false) {
    await page.goto(`/titles/${show.libraryEntryId}`);
    const stroke = await holdWrite(page, "upToEpisodeId");
    await paint(page, 2, 3);
    const request = (await stroke.captured).request();
    const params = JSON.parse(request.postData()!)[0];
    expect(params).toMatchObject({
      libraryEntryId: show.libraryEntryId,
      upToEpisodeId: expect.any(String),
      sourceKey: expect.any(String),
    });
    await expect(bar(page)).toContainText("2 episodes marked");
    await stroke.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expect(failed(page)).toContainText(show.titleName);
    await expect(tick(page, 2)).toBeEnabled();
    await expect(tick(page, 3)).toBeEnabled();
    await expect(bar(page)).toHaveCount(0);

    if (captureFailure) await saveStrokeScreens(page, "failed", failed(page));
    const retry = await holdWrite(page, "upToEpisodeId");
    await failed(page).getByRole("button", { name: "Try again" }).click();
    const retryRequest = (await retry.captured).request();
    expect(retryRequest).not.toBe(request);
    expect(JSON.parse(retryRequest.postData()!)[0]).toEqual(params);
    await expect(failed(page)).toHaveCount(1);
    await expect(bar(page)).toHaveCount(0);
    await expect(tick(page, 2)).toHaveCount(0);
    await expect(tick(page, 3)).toHaveCount(0);
    return { retry, retryRequest, sourceKey: params.sourceKey, upToEpisodeId: params.upToEpisodeId };
  }

  test("Try again for a painted stroke offers its own Undo and matches a reload", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), {
      name: "Painted show", episodes: 8, watched: [1],
    });
    const { retry, sourceKey, upToEpisodeId } = await dropStrokeAndHoldRetry(page, show, true);
    await saveStrokeScreens(page, "saving", failed(page));
    await retry.release();
    await expect(failed(page)).toHaveCount(0);
    await expect(bar(page)).toContainText(show.titleName);
    await expect(bar(page)).toContainText("2 episodes marked");
    await expect(episodeRow(page, 4)).toContainText("Up next");
    await saveStrokeScreens(page, "saved", bar(page));

    const undone = await holdWrite(page, "sourceKey");
    const undo = bar(page).getByRole("button", { name: "Undo marking 2 episodes watched" });
    await undo.focus();
    await expect(undo).toBeFocused();
    await page.keyboard.press("Enter");
    const undoRequest = (await undone.captured).request();
    expect(JSON.parse(undoRequest.postData()!)[0]).toEqual({
      libraryEntryId: show.libraryEntryId, sourceKey, upToEpisodeId,
    });
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    const answered = page.waitForResponse((response) => response.request() === undoRequest);
    await undone.release();
    await answered;
    await expect(tick(page, 2)).toBeEnabled();
    await expect(tick(page, 3)).toBeEnabled();
    await expect(episodeRow(page, 2)).toContainText("Up next");
    const beforeReload = await settledRows(page);
    await saveStrokeScreens(page, "undone", tick(page, 2));
    await page.reload();
    expect(await settledRows(page)).toEqual(beforeReload);
  });

  test("a newer press owns Undo while a painted stroke's Try again is saving", async ({ page }) => {
    const userId = await signIn(page);
    const earlier = await seedShowWithSeason(userId, { name: "Earlier stroke", episodes: 8, watched: [1] });
    const later = await seedShowWithSeason(userId, { name: "Later tick", episodes: 8, watched: [1] });
    const { retry, retryRequest } = await dropStrokeAndHoldRetry(page, earlier);
    await reopen(page, later);
    const newer = page.waitForResponse((response) =>
      isAction(response.request()) && response.request() !== retryRequest &&
      response.request().postData()?.includes(later.libraryEntryId) === true,
    );
    await tick(page, 2).click();
    expect(JSON.parse((await newer).request().postData()!)[0]).toMatchObject({
      libraryEntryId: later.libraryEntryId, episodeId: expect.any(String),
    });
    await expect(bar(page)).toContainText(later.titleName);

    const retried = page.waitForResponse((response) => response.request() === retryRequest);
    await retry.release();
    await retried;
    await expect(failed(page)).toHaveCount(0);
    await expect(bar(page)).toHaveCount(1);
    await expect(bar(page)).toContainText(later.titleName);
    expect(await watchesOf(earlier, 2)).toBe(1);
    expect(await watchesOf(earlier, 3)).toBe(1);
    await saveStrokeScreens(page, "newer", bar(page));
  });

  test("seeded marks and strokes keep one Undo when writes answer out of order", async ({ page }) => {
    test.setTimeout(120_000);
    const session = await seedFixtureSession();
    await page.context().addCookies([{ ...session.cookie, domain: "localhost" }]);
    const seed = Number(process.env.UNDO_TEST_SEED ?? 710);
    console.log(`Undo press seed: ${seed}`);
    const draw = drawFrom(seed);
    await watchForTwoBars(page);

    /* Every round's shows, before a page opens: Library is fetched ahead, and the server keeps
       what it read, which a show put straight into the database doesn't clear. */
    const rounds = [];
    for (const [index, strokeFirst, drops] of [
      [1, false, false],
      [2, true, false],
      [3, true, true],
    ] as const) {
      const earlier = await seedShowWithSeason(session.userId, {
        name: `Earlier show ${index}`, episodes: 8, watched: [1],
      });
      const later = await seedShowWithSeason(session.userId, {
        name: `Later show ${index}`, episodes: 8, watched: [1],
      });
      rounds.push({ strokeFirst, drops, earlier, later });
    }

    for (const { strokeFirst, drops, earlier, later } of rounds) {
      const single = 6 + draw(3);
      const through = 3 + draw(3);
      await page.goto(`/titles/${earlier.libraryEntryId}`);
      const held = await holdWrite(page, strokeFirst ? "upToEpisodeId" : "episodeId");
      if (strokeFirst) await paint(page, 2, through);
      else await tick(page, single).click();
      const lateRequest = (await held.captured).request();
      expect(JSON.parse(lateRequest.postData()!)[0].libraryEntryId).toBe(earlier.libraryEntryId);
      await expect(bar(page)).toHaveCount(strokeFirst ? 1 : 0);

      // A client navigation lets the next action run while the old one is still held.
      await page.getByRole("link", { name: "Library", exact: true }).filter({ visible: true }).click();
      await expect(page).toHaveURL(/\/library/);
      const titleLink = page.getByRole("button", { name: new RegExp(later.titleName) });
      await titleLink.click();
      await expect(page).toHaveURL(new RegExp(later.libraryEntryId));
      if (strokeFirst) await expect(bar(page)).toContainText(earlier.titleName);

      const newer = page.waitForResponse((response) =>
        isAction(response.request()) && response.request() !== lateRequest,
      );
      if (strokeFirst) await tick(page, single).click();
      else await paint(page, 2, through);
      await expect(bar(page)).toHaveCount(1);
      await expect(bar(page)).toContainText(later.titleName);
      const newerResponse = await newer;
      expect(JSON.parse(newerResponse.request().postData()!)[0].libraryEntryId).toBe(later.libraryEntryId);

      const late = drops
        ? page.waitForEvent("requestfailed", (request) => request === lateRequest)
        : page.waitForResponse((response) => response.request() === lateRequest);
      await held.release(drops ? "abort" : "continue");
      await late;
      if (drops) {
        await expect(failed(page)).toHaveCount(1);
        await expect(failed(page)).toContainText(earlier.titleName);
      }
      await expect(bar(page)).toHaveCount(1);
      await expect(bar(page)).toContainText(later.titleName);

      const undone = page.waitForResponse((response) => isAction(response.request()));
      await bar(page).getByRole("button", { name: /^Undo/ }).click();
      await undone;
      const target = strokeFirst ? single : through;
      await expect(bar(page)).toHaveCount(0);
      await expect(tick(page, target)).toBeEnabled();
      await expect(page.locator("html")).not.toHaveAttribute("data-duplicate-undo");
      await page.reload();
      await expect(tick(page, target)).toBeEnabled();
      await page.goto(`/titles/${earlier.libraryEntryId}`);
      const previous = tick(page, strokeFirst ? through : single);
      if (drops) await expect(previous).toBeEnabled();
      else await expect(previous).toHaveCount(0);
    }
  });

  test("a stroke undone after leaving and reopening its title moves Up next back too", async ({ page }) => {
    const userId = await signIn(page);
    // The second is also watched further on, on another device, while its stroke is saving.
    for (const elsewhere of [null, 6]) {
      const show = await seedShowWithSeason(userId, { episodes: 8, watched: [1] });
      await page.goto(`/titles/${show.libraryEntryId}`);
      const held = await holdWrite(page, "upToEpisodeId");
      await paint(page, 2, 4);
      await held.captured;
      if (elsewhere !== null) {
        await withDb(async (db) => {
          const [there] = await db
            .select({ episodeId: schema.episode.id, titleId: schema.episode.titleId })
            .from(schema.episode)
            .innerJoin(schema.title, eq(schema.title.id, schema.episode.titleId))
            .where(and(eq(schema.title.name, show.titleName), eq(schema.episode.episodeNo, elsewhere)));
          await db.insert(schema.watch).values({
            ...there!, userId, libraryEntryId: show.libraryEntryId, watchedAt: new Date(),
            source: "e2e-fixture", sourceKey: `elsewhere-${show.libraryEntryId}`,
          });
        });
      }
      const saved = page.waitForResponse((response) => isAction(response.request()));
      await held.release();
      await saved;
      await reopen(page, show);
      await expect(episodeRow(page, elsewhere === null ? 5 : 7)).toContainText("Up next");

      const undone = page.waitForResponse((response) => isAction(response.request()));
      await bar(page).getByRole("button", { name: /^Undo/ }).click();
      await undone;
      const rows = await settledRows(page);
      await page.reload();
      expect(rows).toEqual(await settledRows(page));
      expect(rows.findIndex((row) => row.includes("Up next")) + 1).toBe(elsewhere === null ? 2 : 7);
    }
  });

  test("no stroke starts below a mark still saving, so losing the mark records it once at most", async ({
    page,
  }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const held = await holdWrite(page, "episodeId");
    const saves: Request[] = [];
    page.on("request", (request) => {
      // A lost save is followed by a read of the title's state, which sends the entry alone.
      if (isAction(request) && request.postData() !== JSON.stringify([show.libraryEntryId])) {
        saves.push(request);
      }
    });
    await tick(page, 2).click();
    await held.captured;
    await expect(episodeRow(page, 3)).toContainText("Up next");
    await paintsNothing(page, 3, 5);

    await held.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expect(episodeRow(page, 2)).toContainText("Up next");
    await expect(bar(page)).toHaveCount(0);
    expect(saves).toHaveLength(1);
    const rows = await settledRows(page);
    const tab = await page.context().newPage();
    await tab.goto(`/titles/${show.libraryEntryId}`);
    expect(rows).toEqual(await settledRows(tab));
    expect(await watchesOf(show, 2)).toBe(0);

    await failed(page).getByRole("button", { name: "Try again" }).click();
    await expect(failed(page)).toHaveCount(0);
    await expect(bar(page)).toContainText("S1 E2");
    expect(await watchesOf(show, 2)).toBe(1);
    // Nothing is saving now, so a stroke starts again.
    await paint(page, 3, 5);
    await expect(bar(page)).toContainText("3 episodes marked");
    const after = await settledRows(page);
    await tab.reload();
    expect(after).toEqual(await settledRows(tab));
    expect(await watchesOf(show, 2)).toBe(1);
  });

  test("while a stroke is saving, a tap on Up next marks one episode, and no second stroke starts", async ({
    page,
  }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const stroke = await holdWrite(page, "upToEpisodeId");
    await paint(page, 2, 4);
    await stroke.captured;
    // The first press after the stroke: its own click must not swallow this one.
    await tick(page, 5).click();
    await expect(tick(page, 5)).toHaveCount(0);
    await paintsNothing(page, 6, 8);

    await stroke.release();
    await expect(bar(page)).toContainText("S1 E5");
    const rows = await settledRows(page);
    await page.reload();
    expect(rows).toEqual(await settledRows(page));
    for (const [episode, watches] of [[2, 1], [4, 1], [5, 1], [6, 0]] as const) {
      expect(await watchesOf(show, episode)).toBe(watches);
    }
  });

  test("while a stroke's Undo is saving, a tap below still marks one episode, and no stroke starts", async ({
    page,
  }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    const stroke = await holdWrite(page, "upToEpisodeId");
    await paint(page, 2, 4);
    await stroke.captured;
    await bar(page).getByRole("button", { name: /^Undo/ }).click();
    const undo = await holdWrite(page, "sourceKey");
    await stroke.release();
    await undo.captured;
    await expect(episodeRow(page, 2)).toContainText("Up next");
    await expect(tick(page, 2)).toBeDisabled();
    await tick(page, 6).click();
    await expect(tick(page, 6)).toHaveCount(0);
    await paintsNothing(page, 7, 8);
    await tick(page, 7).click();
    await expect(tick(page, 7)).toHaveCount(0);

    await undo.release();
    await expect(bar(page)).toContainText("S1 E7");
    const rows = await settledRows(page);
    await page.reload();
    expect(rows).toEqual(await settledRows(page));
    for (const [episode, watches] of [[2, 0], [4, 0], [6, 1], [7, 1]] as const) {
      expect(await watchesOf(show, episode)).toBe(watches);
    }
  });

  test("a save that starts under a hold stops it", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1, 4] });
    await page.goto(`/titles/${show.libraryEntryId}`);
    await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
    const held = await holdWrite(page, "episodeId");
    const start = tick(page, 5);
    await episodeRow(page, 7).scrollIntoViewIfNeeded();
    await start.click({ trial: true });
    const box = (await start.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    // Another finger, while this one waits for the ring to close.
    await tick(page, 2).evaluate((button: HTMLButtonElement) => button.click());
    await held.captured;
    await page.waitForTimeout(HOLD_MS + 200);
    await expect(episodes(page).locator("[data-hold-ring], [data-painting]")).toHaveCount(0);
    await held.release();
    await expect(bar(page)).toContainText("S1 E2");
    await expect(episodes(page).locator("[data-hold-ring], [data-painting]")).toHaveCount(0);
    await page.mouse.up();
    await start.click();
    await expect(start).toHaveCount(0);
  });

  test.describe("by touch", () => {
    test.use({ viewport: { width: 390, height: 664 }, hasTouch: true });

    test("a finger held on Up next while a save is out scrolls the page, and its answer starts nothing", async ({
      page,
    }) => {
      const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched: [1] });
      await page.goto(`/titles/${show.libraryEntryId}`);
      await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
      const held = await holdWrite(page, "episodeId");
      const saves: Request[] = [];
      page.on("request", (request) => {
        if (isAction(request)) saves.push(request);
      });
      await tick(page, 2).click();
      await held.captured;
      const target = tick(page, 3);
      await target.evaluate((button) => button.scrollIntoView({ block: "center" }));
      await target.click({ trial: true });
      const box = (await target.boundingBox())!;
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      const scrolled = () => page.evaluate(() => window.scrollY);
      const before = await scrolled();

      const client = await page.context().newCDPSession(page);
      const touch = (type: string, y?: number) =>
        client.send("Input.dispatchTouchEvent", {
          type: type as "touchStart",
          touchPoints: y === undefined ? [] : [{ x: at.x, y }],
        });
      await touch("touchStart", at.y);
      await held.release();
      await expect(bar(page)).toContainText("S1 E2");
      await page.waitForTimeout(HOLD_MS + 200);
      await expect(episodes(page).locator("[data-hold-ring], [data-painting]")).toHaveCount(0);
      for (const dy of [12, 40, 80, 120]) await touch("touchMove", at.y + dy);
      await expect.poll(scrolled).toBeLessThan(before - 40);
      await expect(episodes(page).locator("[data-painting]")).toHaveCount(0);
      await touch("touchEnd");
      await expect(tick(page, 3)).toBeEnabled();
      expect(saves).toHaveLength(1);
    });
  });

  test("random marks, strokes and Undos, answered in any order, end with the list a reload shows", async ({
    page,
  }) => {
    test.setTimeout(300_000);
    page.setDefaultTimeout(20_000);
    const seed = Number(process.env.UNDO_TEST_SEED ?? 710);
    console.log(`Random press seed: ${seed}`);
    const draw = drawFrom(seed);
    await watchForTwoBars(page);
    // Only a press may take the bar away here, or how fast the machine is would change the run.
    await keepUndoOpen(page);

    const waiting: Route[] = [];
    const expected = new Map<string, number>();
    const painting = new Set<string>();
    const deferredUndo = new Set<string>();
    function writeTitle(request: Request): string | undefined {
      if (!isAction(request)) return undefined;
      const body = request.postData();
      return body?.startsWith("[") ? JSON.parse(body)[0]?.libraryEntryId : undefined;
    }
    await page.route("**/*", (route) => {
      if (!writeTitle(route.request())) return route.fallback();
      waiting.push(route);
    });
    function countWrite(title: string) {
      expected.set(title, (expected.get(title) ?? 0) + 1);
    }
    async function waitForWrites() {
      await expect.poll(() => waiting.map((route) => writeTitle(route.request())).sort(), {
        timeout: 15_000,
      }).toEqual([...expected.keys()].sort());
    }
    async function answerOne(log: string[]) {
      await waitForWrites();
      const [route] = waiting.splice(draw(waiting.length), 1);
      const title = writeTitle(route!.request())!;
      const left = expected.get(title)! - 1;
      if (left === 0) expected.delete(title);
      else expected.set(title, left);
      const loses = draw(6) === 0;
      log.push(`${loses ? "lose" : "answer"} one of ${waiting.length + 1}`);
      if (loses) {
        const before = await failed(page).count();
        await route!.abort("failed");
        await expect(failed(page)).toHaveCount(before + 1);
        // A press before the alert has painted leaves it faded out but still on the page.
        await expect(failed(page).last()).toHaveCSS("opacity", "1", { timeout: 15_000 });
        await failed(page).last().getByRole("button", { name: "Dismiss" }).click();
        await expect(failed(page)).toHaveCount(before);
        done.lost += 1;
      } else {
        const answered = page.waitForResponse((response) => response.request() === route!.request());
        await route!.continue();
        expect((await answered).ok()).toBe(true);
      }
      if (painting.delete(title) && deferredUndo.delete(title) && !loses) countWrite(title);
    }

    // Printed as the test ends, so a failure says which presses led to it.
    const presses: string[][] = [];
    page.on("close", () => console.log(presses.map((log) => log.join("; ")).join("\n")));
    /** The list as a page loaded now shows it, in a tab of its own: this one keeps its marks. */
    const tab = await page.context().newPage();
    async function loaded(show: SeededTitle) {
      await tab.goto(`/titles/${show.libraryEntryId}`);
      return settledRows(tab);
    }

    const done = {
      mark: 0, stroke: 0, undo: 0, undoWhileSaving: 0, bothSaving: 0, season: 0, earlier: 0, lost: 0,
    };
    const undrawn = () => Object.values(done).includes(0);
    // Three rounds, and more for a seed that has not drawn every kind of press by then.
    for (let round = 1; round <= 3 || (round <= 8 && undrawn()); round += 1) {
      // Its own account, because Library's read is kept and these rows are written past it.
      const userId = await signIn(page);
      const shows = [
        await seedShowWithSeason(userId, { name: `Round ${round} one`, episodes: 8, watched: [1] }),
        await seedShowWithSeason(userId, { name: `Round ${round} two`, episodes: 8, watched: [1] }),
      ];
      const log: string[] = [];
      presses.push(log);
      await page.goto(`/titles/${shows[0]!.libraryEntryId}`);
      await expect(tick(page, 2)).toBeEnabled();

      for (let step = 0; step < 10; step += 1) {
        // Next sends one page's saves in turn, so each press is made on a page just opened.
        const at = draw(2);
        const show = shows[at]!;
        await reopen(page, show);
        await waitForWrites();
        const rows = await rowsOf(page);
        const free = rows.flatMap((row, index) => (/\[ticked]|\[busy]/.test(row) ? [] : [index + 1]));
        const start = free.find((number) => rows[number - 1]!.includes("Up next"));

        const drawn = draw(5);
        const earlierIsOffered = (await earlierOffer(page).count()) > 0;
        // Late rounds steer to an Undo under a save, for a seed that has not drawn one.
        const undoUnderSave = round > 5 && done.undoWhileSaving === 0 && waiting.length > 0 &&
          (await bar(page).count()) > 0;
        const press = undoUnderSave ? 0 : done.earlier === 0 && earlierIsOffered ? 3 : drawn;
        if (press === 0 && (await bar(page).count()) > 0) {
          const text = (await bar(page).innerText()).replace(/\s+/g, " ");
          const owner = shows.find((candidate) => text.includes(candidate.titleName))!;
          expect(owner, text).toBeDefined();
          done.undo += 1;
          if (waiting.length > 0) done.undoWhileSaving += 1;
          log.push(`undo ${text}`);
          await bar(page).getByRole("button", { name: /^Undo/ }).click();
          if (painting.has(owner.libraryEntryId)) deferredUndo.add(owner.libraryEntryId);
          else countWrite(owner.libraryEntryId);
        } else if (press === 1 && start !== undefined) {
          let last = start;
          while (free.includes(last + 1)) last += 1;
          const through = start + draw(last - start + 1);
          // The app offers a stroke only while no save of this title is unanswered.
          const saving = expected.has(show.libraryEntryId);
          log.push(`${at} paint ${start} to ${through}${saving ? ", refused" : ""}`);
          if (saving) await paintsNothing(page, start, through);
          else {
            done.stroke += 1;
            await paint(page, start, through);
            countWrite(show.libraryEntryId);
            painting.add(show.libraryEntryId);
          }
        } else if (press === 2 && (await seasonMark(page).count()) > 0) {
          done.season += 1;
          log.push(`${at} mark season`);
          await seasonMark(page).click();
          await confirmMark(page).click();
          countWrite(show.libraryEntryId);
        } else if (press === 3 && earlierIsOffered) {
          const text = await bar(page).innerText();
          const owner = shows.find((candidate) => text.includes(candidate.titleName))!;
          expect(owner, text).toBeDefined();
          done.earlier += 1;
          log.push(`also mark earlier for ${owner.titleName}`);
          await bar(page).getByRole("button", { name: /^Also mark/ }).click();
          countWrite(owner.libraryEntryId);
        } else if (free.length > 0) {
          const number = free[draw(free.length)]!;
          done.mark += 1;
          log.push(`${at} mark ${number}`);
          await tick(page, number).click();
          countWrite(show.libraryEntryId);
        }
        await waitForWrites();
        expect(await bar(page).count()).toBeLessThanOrEqual(1);

        if (waiting.length > 1) done.bothSaving += 1;
        for (let answers = draw(3); answers > 0 && expected.size > 0; answers -= 1) {
          await answerOne(log);
        }
        if (step === 9) while (expected.size > 0) await answerOne(log);
        // The page as it stands, before leaving it reads the title again.
        if (expected.size === 0) expect(await settledRows(page)).toEqual(await loaded(show));
      }

      await expect(page.locator("html")).not.toHaveAttribute("data-duplicate-undo");
      for (const show of shows) {
        await reopen(page, show);
        expect(await settledRows(page)).toEqual(await loaded(show));
      }
    }
    console.log(JSON.stringify(done));
    // The seed drew each kind of press, and saves of both shows out at once.
    expect(undrawn()).toBe(false);
  });

  test("a stroke and its bar are not the only way: a tap still marks one episode", async ({
    page,
  }) => {
    await page.goto(`/titles/${painted.libraryEntryId}`);
    await tick(page, 2).click();

    await expect(tick(page, 2)).toHaveCount(0);
    await expect(bar(page)).toContainText(painted.titleName);
    await expect(bar(page)).toContainText("Watched");
  });
});

/**
 * Issue #731 — what a hold opens takes no press from the finger that opened it
 * (`use-hold-to-select.ts`). Real touch, sent through Chromium's DevTools protocol, so the
 * browser itself makes the `mousedown` and `click` a lifted finger makes. Each test is its
 * own account.
 */
test.describe("a hold takes no press from the finger that opened it", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  type Point = { readonly x: number; readonly y: number };

  async function finger(page: Page) {
    const client = await page.context().newCDPSession(page);
    const send = (type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel", at?: Point) =>
      client.send("Input.dispatchTouchEvent", { type, touchPoints: at ? [at] : [] });
    return {
      down: (at: Point) => send("touchStart", at),
      move: (at: Point) => send("touchMove", at),
      up: () => send("touchEnd"),
      lost: () => send("touchCancel"),
      /** A second finger lands while the first, `down` at `at`, stays. */
      second: (at: Point, other: Point) =>
        client.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [at, other],
        }),
      async tap(target: Locator) {
        const box = (await target.boundingBox())!;
        await send("touchStart", { x: box.x + box.width / 2, y: box.y + box.height / 2 });
        await send("touchEnd");
      },
    };
  }

  /** Every click from here on, so a test can see that the browser made one and what became
   *  of it. Added before any hold, so it runs before the app's own refusal. */
  const watchClicks = (page: Page) =>
    page.evaluate(() => {
      const seen: Event[] = [];
      (window as unknown as { __clicks: Event[] }).__clicks = seen;
      window.addEventListener("click", (event) => seen.push(event), true);
    });
  const clicks = (page: Page) =>
    page.evaluate(() => {
      const seen = (window as unknown as { __clicks: Event[] }).__clicks.splice(0);
      return seen.map((event) => (event.defaultPrevented ? "refused" : "taken"));
    });
  /** Waits for the lifted finger's click, which proves the browser made one. */
  async function refusedOne(page: Page) {
    const made: string[] = [];
    await expect.poll(async () => made.push(...(await clicks(page)))).toBeGreaterThan(0);
    expect.soft(made).toEqual(["refused"]);
  }

  const dialog = (page: Page) => page.locator("dialog[open]");
  const item = (page: Page, name: string) => dialog(page).getByRole("button", { name });
  /** The dialog has finished arriving, so what is under a point is what will stay there. */
  async function arrived(page: Page) {
    await expect(dialog(page)).toBeVisible();
    await dialog(page).evaluate((element) =>
      Promise.all(element.getAnimations().map((animation) => animation.finished)),
    );
  }
  const under = (page: Page, at: Point) =>
    page.evaluate(({ x, y }) => {
      const element = document.elementFromPoint(x, y)!;
      return (element.closest("button")?.innerText ?? element.tagName).split("\n")[0]!;
    }, at);

  const watches = (show: SeededTitle) =>
    withDb(async (db) => {
      const rows = await db
        .select({ id: schema.watch.id })
        .from(schema.watch)
        .where(eq(schema.watch.libraryEntryId, show.libraryEntryId));
      return rows.length;
    });

  const everyEpisode = Array.from({ length: 12 }, (_, index) => index + 1);
  const watchedRow = (page: Page) =>
    page.getByRole("main").getByRole("button", { name: /Change this watch/ }).first();

  async function openShow(page: Page, watched: readonly number[] = everyEpisode) {
    const show = await seedShowWithSeason(await signIn(page), { episodes: 12, watched });
    await page.goto(`/titles/${show.libraryEntryId}`);
    await expect(page.getByRole("main").getByRole("status")).toHaveCount(0);
    await watchClicks(page);
    const saves: Request[] = [];
    page.on("request", (request) => {
      if (isAction(request)) saves.push(request);
    });
    return { show, saves };
  }

  /** The point of the first watched episode's row, scrolled to `y`, left of its tick. */
  async function rowAt(page: Page, y: number): Promise<Point> {
    const tick = watchedRow(page);
    // A row still moving is aimed where it no longer is: "stable" is one box in two frames.
    await (await tick.elementHandle())!.waitForElementState("stable");
    await tick.evaluate((element, y) => {
      const box = element.getBoundingClientRect();
      window.scrollBy({ top: box.top + box.height / 2 - y, behavior: "instant" });
    }, y);
    const box = (await tick.boundingBox())!;
    expect(Math.abs(box.y + box.height / 2 - y)).toBeLessThan(2);
    const at = { x: box.x - 120, y };
    expect(await page.evaluate(({ x, y }) => !!document.elementFromPoint(x, y)!.closest("li"), at))
      .toBe(true);
    return at;
  }

  test("an episode's menu: the lift presses nothing at any height, and the next tap works", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const { show, saves } = await openShow(page);
    const touch = await finger(page);
    const lifted: string[] = [];

    for (const y of [150, 250, 300, 350, 400, 450, 500, 550, 600, 650]) {
      const at = await rowAt(page, y);
      await touch.down(at);
      await arrived(page);
      const there = await under(page, at);
      lifted.push(there);
      await touch.up();
      await refusedOne(page);
      await expect.soft(dialog(page), `the menu, lifting over ${there} at ${y}`).toHaveCount(1);
      // The browser's own `mousedown` would take the focus to what is under the finger.
      await expect.soft(item(page, "Rewatch"), `focus, lifting at ${y}`).toBeFocused();
      if ((await dialog(page).count()) === 0) continue;
      await touch.tap(item(page, "Cancel"));
      await expect(dialog(page)).toHaveCount(0);
      expect(await clicks(page)).toEqual(["taken"]);
    }

    console.log(`Under the finger: ${lifted.join(", ")}`);
    for (const name of ["Rewatch", "Undo", "Unwatch"]) expect.soft(lifted).toContain(name);
    expect(saves).toHaveLength(0);
    expect(await watches(show)).toBe(12);

    // The next tap on an item that was under a finger acts, first time.
    await touch.down(await rowAt(page, 350));
    await arrived(page);
    await touch.up();
    await refusedOne(page);
    const saved = page.waitForResponse((response) => isAction(response.request()));
    await touch.tap(item(page, "Rewatch"));
    await saved;
    await expect(dialog(page)).toHaveCount(0);
    expect(saves).toHaveLength(1);
    expect(await watches(show)).toBe(13);
  });

  test("a finger that slides before it lifts presses nothing", async ({ page }) => {
    const { show, saves } = await openShow(page);
    const touch = await finger(page);

    // After a small slide the browser still makes a click.
    let at = await rowAt(page, 500);
    await touch.down(at);
    await arrived(page);
    await touch.move({ x: at.x + 6, y: at.y + 6 });
    await touch.up();
    await refusedOne(page);
    await expect(dialog(page)).toHaveCount(1);
    await touch.tap(item(page, "Cancel"));
    await expect(dialog(page)).toHaveCount(0);

    // A long one is not: whatever the browser makes of it, the next tap is taken.
    at = await rowAt(page, 500);
    await touch.down(at);
    await arrived(page);
    await page.evaluate(() => {
      window.addEventListener(
        "touchmove",
        (event) => (document.documentElement.dataset.slidTo = String(event.touches[0]!.clientY)),
        true,
      );
    });
    for (const dy of [20, 60, 140]) await touch.move({ x: at.x, y: at.y - dy });
    await expect(page.locator("html")).toHaveAttribute("data-slid-to", String(at.y - 140));
    await touch.up();
    await expect(dialog(page)).toHaveCount(1);
    await clicks(page);
    await touch.tap(item(page, "Cancel"));
    await expect(dialog(page)).toHaveCount(0);
    expect(saves).toHaveLength(0);
    expect(await watches(show)).toBe(12);
  });

  test("a lift that is never seen leaves the next tap working", async ({ page }) => {
    await openShow(page);
    const touch = await finger(page);

    await touch.down(await rowAt(page, 500));
    await arrived(page);
    // `pointercancel`, as for a finger taken away by the system: no click ever comes.
    await touch.lost();
    await expect(dialog(page)).toHaveCount(1);
    expect(await clicks(page)).toEqual([]);
    await touch.tap(item(page, "Cancel"));
    await expect(dialog(page)).toHaveCount(0);
    expect(await clicks(page)).toEqual(["taken"]);
  });

  test("a second finger landing is not the next press: the first one's lift is still refused", async ({
    page,
  }) => {
    await openShow(page);
    const touch = await finger(page);
    const first = await rowAt(page, 500);

    await touch.down(first);
    await arrived(page);
    await page.evaluate(() => {
      const landed: boolean[] = ((window as unknown as { __landed: boolean[] }).__landed = []);
      window.addEventListener("pointerdown", (event) => landed.push(event.isPrimary), true);
    });
    await touch.second(first, { x: 10, y: 10 });
    // One new pointer, and not the first of a new press.
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __landed: boolean[] }).__landed))
      .toEqual([false]);
    // This browser makes no click after two fingers, so the one another may make is sent here.
    await item(page, "Cancel").evaluate((button) =>
      button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })),
    );
    expect(await clicks(page)).toEqual(["refused"]);
    await expect(dialog(page)).toHaveCount(1);
  });

  for (const key of ["Enter", "Space"]) {
    test(`${key} presses the menu's focused item while the finger is still down`, async ({
      page,
    }) => {
      const { show, saves } = await openShow(page);
      const touch = await finger(page);

      await touch.down(await rowAt(page, 500));
      await arrived(page);
      await expect(item(page, "Rewatch")).toBeFocused();
      const saved = page.waitForResponse((response) => isAction(response.request()));
      await page.keyboard.press(key);
      await saved;
      await expect(dialog(page)).toHaveCount(0);
      expect(await clicks(page)).toEqual(["taken"]);
      // The finger's own click is still to come, and is still refused.
      await touch.up();
      await refusedOne(page);
      await expect(dialog(page)).toHaveCount(0);
      expect(saves).toHaveLength(1);
      expect(await watches(show)).toBe(13);
    });
  }

  test("after a hold, Escape and Cancel close the menu and a press outside does not", async ({
    page,
  }) => {
    await openShow(page);
    const touch = await finger(page);

    for (const way of ["Escape", "Cancel"]) {
      await touch.down(await rowAt(page, 400));
      await arrived(page);
      await touch.up();
      await refusedOne(page);
      // As before this ticket: these menus have no light dismiss.
      await page.touchscreen.tap(10, 10);
      await expect.poll(() => clicks(page)).toEqual(["taken"]);
      await expect(dialog(page)).toHaveCount(1);
      if (way === "Escape") await page.keyboard.press("Escape");
      else await touch.tap(item(page, "Cancel"));
      await expect(dialog(page)).toHaveCount(0);
    }
  });

  test("the browser's own long press, which opens the menu as a right-click does, takes none either", async ({
    page,
  }) => {
    const { show, saves } = await openShow(page);
    const touch = await finger(page);
    const at = await rowAt(page, 500);
    // The hold's own time never comes, so what opens the menu is the `contextmenu` alone, as
    // Android sends one for a long press. This browser sends none.
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1_000);

    await touch.down(at);
    await page.evaluate(({ x, y }) => {
      document.elementFromPoint(x, y)!.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    }, at);
    await arrived(page);
    await touch.up();
    await refusedOne(page);
    await expect(dialog(page)).toHaveCount(1);
    await touch.tap(item(page, "Cancel"));
    await expect(dialog(page)).toHaveCount(0);
    expect(saves).toHaveLength(0);
    expect(await watches(show)).toBe(12);
  });

  test("painting: a still finger's lift marks the one episode and presses nothing that arrives", async ({
    page,
  }) => {
    // With no drawing, the watched tick that opens the menu is there as soon as the finger is up.
    await page.emulateMedia({ reducedMotion: "reduce" });
    const { show, saves } = await openShow(page, [1]);
    const touch = await finger(page);
    const tick = page
      .getByRole("region", { name: "Episodes" })
      .getByRole("button", { name: "Mark Season 1, Episode 2 — Fixture Episode 2 watched" });
    await tick.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const box = (await tick.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

    await touch.down(at);
    await expect(tick).toHaveAttribute("data-painting", "");
    const saved = page.waitForResponse((response) => isAction(response.request()));
    await touch.up();
    await saved;
    await expect(tick).toHaveCount(0);
    // A tick that opens the menu has arrived under the finger.
    expect(
      await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)!.closest("button")?.getAttribute("aria-haspopup"),
        at,
      ),
    ).toBe("dialog");
    // This browser sends the page no click from this finger.
    expect(await clicks(page)).not.toContain("taken");
    await expect(dialog(page)).toHaveCount(0);
    await expect(page.locator("[data-undo-bar]")).toHaveCount(1);
    expect(saves).toHaveLength(1);
    expect(await watches(show)).toBe(2);
  });

  test("painting: a stroke's finger leaves no press behind, and its Undo takes the first tap", async ({
    page,
  }) => {
    const { show, saves } = await openShow(page, [1]);
    const touch = await finger(page);
    const rows = page.getByRole("region", { name: "Episodes" });
    const tick = rows.getByRole("button", {
      name: "Mark Season 1, Episode 2 — Fixture Episode 2 watched",
    });
    await tick.evaluate((element) => element.scrollIntoView({ block: "center" }));
    const box = (await tick.boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const last = (await rows.locator("li", { hasText: "Fixture Episode 4" }).boundingBox())!;

    await touch.down(at);
    await expect(tick).toHaveAttribute("data-painting", "");
    const saved = page.waitForResponse((response) => isAction(response.request()));
    for (const step of [0.25, 0.5, 0.75, 1]) {
      await touch.move({ x: at.x, y: at.y + step * (last.y + last.height / 2 - at.y) });
    }
    await touch.up();
    await saved;
    expect(await watches(show)).toBe(4);
    await clicks(page);

    const undone = page.waitForResponse((response) => isAction(response.request()));
    await touch.tap(page.locator("[data-undo-bar]").getByRole("button", { name: /^Undo/ }));
    await undone;
    expect(await clicks(page)).toEqual(["taken"]);
    expect(saves).toHaveLength(2);
    expect(await watches(show)).toBe(1);
  });

  test("a mouse: right-click and a held button open the menu, and its items take the first click", async ({
    page,
  }) => {
    const { show, saves } = await openShow(page);
    const at = await rowAt(page, 500);

    await page.mouse.click(at.x, at.y, { button: "right" });
    await arrived(page);
    await item(page, "Cancel").click();
    await expect(dialog(page)).toHaveCount(0);

    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await arrived(page);
    await page.mouse.up();
    await expect(dialog(page)).toHaveCount(1);
    const saved = page.waitForResponse((response) => isAction(response.request()));
    await item(page, "Rewatch").click();
    await saved;
    expect(saves).toHaveLength(1);
    expect(await watches(show)).toBe(13);
  });

  test.describe("choosing titles, where the action bar floats over the grid", () => {
    // From `lg:` the bar is a box over the bottom right of the grid, not the tab bar's place.
    test.use({ viewport: { width: 1366, height: 1024 }, isMobile: false });

    for (const button of ["Done", "Add to list"]) {
      test(`lifting over ${button} presses nothing, and the next tap on it works`, async ({
        page,
      }) => {
        const userId = await signIn(page);
        for (let film = 0; film < 24; film += 1) await seedFilm(userId);
        await page.goto("/library?view=film&section=to-watch");
        const cells = page.getByRole("button", { name: /E2E Fixture Film/ });
        await expect(cells).toHaveCount(24);
        await page.waitForLoadState("networkidle");
        await watchClicks(page);
        const touch = await finger(page);
        const chosen = page.getByRole("status").filter({ hasText: /\d+ selected/ });
        const target = page.getByRole("button", { name: button, exact: true });

        // Where the bar's button will be, read from the bar itself, opened by a mouse's hold.
        await cells.first().hover();
        await page.mouse.down();
        await expect(cells.first()).toHaveAttribute("aria-pressed", "true");
        // Let go away from the cell, so no click reaches it.
        await page.mouse.move(2, 2);
        await page.mouse.up();
        await expect(target).toBeVisible();
        await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
        const box = (await target.boundingBox())!;
        const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
        await page.getByRole("button", { name: "Done", exact: true }).click();
        await expect(chosen).toHaveCount(0);
        await clicks(page);

        // A title under that point.
        const column = await cells.evaluateAll(
          (all, x) =>
            all.findLastIndex((cell) => {
              const box = cell.getBoundingClientRect();
              return box.left <= x && box.right > x;
            }),
          at.x,
        );
        const cell = cells.nth(column);
        await cell.evaluate((element, y) => {
          const box = element.getBoundingClientRect();
          window.scrollBy({ top: box.top + box.height / 2 - y, behavior: "instant" });
        }, at.y);
        expect(
          await cell.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), at),
        ).toBe(true);

        await touch.down(at);
        await expect(cell).toHaveAttribute("aria-pressed", "true");
        await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBe(0);
        expect(await under(page, at)).toBe(button);
        await touch.up();
        await refusedOne(page);
        await expect(chosen).toHaveText("1 selected");
        await expect(dialog(page)).toHaveCount(0);

        await touch.tap(target);
        if (button === "Done") await expect(chosen).toHaveCount(0);
        else await expect(dialog(page)).toHaveCount(1);
      });
    }
  });

  test("choosing titles: the held cell's own lift does not take it out again", async ({ page }) => {
    const userId = await signIn(page);
    for (let film = 0; film < 3; film += 1) await seedFilm(userId);
    await page.goto("/library?view=film&section=to-watch");
    const cells = page.getByRole("button", { name: /E2E Fixture Film/ });
    await expect(cells).toHaveCount(3);
    await page.waitForLoadState("networkidle");
    await watchClicks(page);
    const touch = await finger(page);
    const cell = cells.first();
    const box = (await cell.boundingBox())!;

    await touch.down({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    await expect(cell).toHaveAttribute("aria-pressed", "true");
    await touch.up();
    await refusedOne(page);
    await expect(cell).toHaveAttribute("aria-pressed", "true");
    // The keyboard's press on it is its own, and takes it out.
    await cell.press("Enter");
    await expect(cells.first()).not.toHaveAttribute("aria-pressed", "true");
  });
});
