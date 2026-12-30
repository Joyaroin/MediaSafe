import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { and, eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { HOLD_MS } from "@/app/(signed-in)/library/use-hold-to-select";

import { signIn, withDb } from "./support/ended-session";
import { seedFixtureSession } from "./support/fixture-session";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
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
    await expect(page.locator("[data-featured]")).toContainText(featuredShow.titleName);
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
    await expect(target.getByRole("button", { name: /^Undo marking/ })).toHaveCount(0);
    // The claimed drag's click is swallowed: the row's link did not navigate.
    await expect(page).toHaveURL(/\/up-next$/);
  });

  test("a mostly vertical drag is the list's, and records nothing", async ({ page }) => {
    await page.goto("/up-next");
    const target = row(page, swiped);
    await drag(page, target, 45, 120);
    await page.mouse.up();

    await expect(target.getByRole("button", { name: markRow(swiped, 2) })).toBeVisible();
    await expect(target.getByRole("button", { name: /^Undo marking/ })).toHaveCount(0);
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

    await expect(target.getByRole("button", { name: /^Undo marking/ })).toHaveCount(0);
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

    // From here it is the mark from a row: the hold, the ring and Undo.
    await expect(target.getByRole("button", { name: /^Undo marking/ })).toBeVisible();
    await expect(page).toHaveURL(/\/up-next$/);
    await expect(target.getByRole("button", { name: markRow(swiped, 3) })).toBeVisible();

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

  const bar = (page: Page) => page.locator("[data-undo-bar]");
  const failed = (page: Page) => page.getByRole("alert").filter({ hasText: "That did not save" });

  async function paint(page: Page, from: number, through: number) {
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
    await page.mouse.move(start.x + start.width / 2, last.y + last.height / 2, { steps: 16 });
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

  async function holdWrite(page: Page, field: "upToEpisodeId" | "episodeId" | "sourceKey") {
    let capture!: (route: Route) => void;
    const captured = new Promise<Route>((resolve) => { capture = resolve; });
    let resume!: (outcome: "continue" | "abort") => void;
    const decision = new Promise<"continue" | "abort">((resolve) => { resume = resolve; });
    let holding = false;
    async function hold(route: Route) {
      if (holding || !isAction(route.request()) || !route.request().postData()?.includes(`"${field}"`)) {
        return route.fallback();
      }
      holding = true;
      capture(route);
      if (await decision === "abort") await route.abort("failed");
      else await route.continue();
    }
    await page.route("**/*", hold);
    return {
      captured,
      async release(outcome: "continue" | "abort" = "continue") {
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

  test("seeded marks and strokes keep one Undo when writes answer out of order", async ({ page }) => {
    test.setTimeout(120_000);
    const session = await seedFixtureSession();
    await page.context().addCookies([{ ...session.cookie, domain: "localhost" }]);
    const seed = Number(process.env.UNDO_TEST_SEED ?? 710);
    console.log(`Undo press seed: ${seed}`);
    const draw = drawFrom(seed);
    await watchForTwoBars(page);

    for (const [index, strokeFirst, drops] of [
      [1, false, false],
      [2, true, false],
      [3, true, true],
    ] as const) {
      const single = 6 + draw(3);
      const through = 3 + draw(3);
      const earlier = await seedShowWithSeason(session.userId, {
        name: `Earlier show ${index}`, episodes: 8, watched: [1],
      });
      const later = await seedShowWithSeason(session.userId, {
        name: `Later show ${index}`, episodes: 8, watched: [1],
      });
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
    await expect(bar(page)).toContainText("Fixture Episode 2");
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
    await expect(bar(page)).toContainText("Fixture Episode 5");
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
    await expect(bar(page)).toContainText("Fixture Episode 7");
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
    await expect(bar(page)).toContainText("Fixture Episode 2");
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
      await expect(bar(page)).toContainText("Fixture Episode 2");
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
    const seed = Number(process.env.UNDO_TEST_SEED ?? 710);
    console.log(`Random press seed: ${seed}`);
    const draw = drawFrom(seed);
    await watchForTwoBars(page);
    // Only a press may take the bar away here, or how fast the machine is would change the run.
    await page.addInitScript(() => {
      const real = window.setTimeout.bind(window);
      window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
        real(run, ms === 6000 ? 2 ** 30 : ms, ...rest)) as typeof window.setTimeout;
    });

    const waiting: Route[] = [];
    await page.route("**/*", (route) => {
      if (!isAction(route.request())) return route.fallback();
      waiting.push(route);
    });
    /** Until what a press or an answer sets off has been sent. */
    const quiet = () => page.waitForTimeout(250);
    async function answerOne() {
      const [route] = waiting.splice(draw(waiting.length), 1);
      const answered = page.waitForResponse((response) => response.request() === route!.request());
      await route!.continue();
      await answered;
      await quiet();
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

    const done = { mark: 0, stroke: 0, undo: 0, undoWhileSaving: 0, bothSaving: 0 };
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
        await reopen(page, shows[at]!);
        await quiet();
        const rows = await rowsOf(page);
        const free = rows.flatMap((row, index) => (/\[ticked]|\[busy]/.test(row) ? [] : [index + 1]));
        const start = free.find((number) => rows[number - 1]!.includes("Up next"));

        const press = draw(3);
        if (press === 0 && (await bar(page).count()) > 0) {
          done.undo += 1;
          if (waiting.length > 0) done.undoWhileSaving += 1;
          log.push(`undo ${(await bar(page).innerText()).replace(/\s+/g, " ")}`);
          await bar(page).getByRole("button", { name: /^Undo/ }).click();
        } else if (press === 1 && start !== undefined) {
          let last = start;
          while (free.includes(last + 1)) last += 1;
          const through = start + draw(last - start + 1);
          // The app offers a stroke only while no save of this title is unanswered.
          const saving = waiting.some((route) =>
            route.request().postData()!.includes(shows[at]!.libraryEntryId),
          );
          log.push(`${at} paint ${start} to ${through}${saving ? ", refused" : ""}`);
          if (saving) await paintsNothing(page, start, through);
          else {
            done.stroke += 1;
            await paint(page, start, through);
          }
        } else if (free.length > 0) {
          const number = free[draw(free.length)]!;
          done.mark += 1;
          log.push(`${at} mark ${number}`);
          await tick(page, number).click();
        }
        await quiet();
        expect(await bar(page).count()).toBeLessThanOrEqual(1);

        if (waiting.length > 1) done.bothSaving += 1;
        for (let answers = draw(3); answers > 0 && waiting.length > 0; answers -= 1) {
          log.push(`answer one of ${waiting.length}`);
          await answerOne();
        }
        if (step === 9) while (waiting.length > 0) await answerOne();
        // The page as it stands, before leaving it reads the title again.
        if (waiting.length === 0) expect(await settledRows(page)).toEqual(await loaded(shows[at]!));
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
    await expect(bar(page)).toContainText("Watched.");
  });
});
