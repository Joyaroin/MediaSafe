import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page, type Request, type Route } from "@playwright/test";

import { seedShowWithSeason, seedUnwatchedTitle, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * *The tick draws itself* (spec #638, section 7; #645), played in a browser. A drawing is held
 * still by pausing it, then moved by hand, so no test depends on how fast the machine is.
 *
 * Its own fixture account, and serial: each test leaves the library where the next expects it.
 */

/** Marked on its own page, an episode at a time. */
let paged: SeededTitle;
/** Marked on its own page, several at once. */
let bulk: SeededTitle;
let featuredShow: SeededTitle;
let rowShow: SeededTitle;
let lostShow: SeededTitle;
let film: SeededTitle;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  // The most recently watched is Tonight's featured title; the others are rows.
  featuredShow = await seedShowWithSeason(session.userId, {
    episodes: 8,
    watched: [1],
    watchedAt: daysAgo(1),
  });
  rowShow = await seedShowWithSeason(session.userId, {
    episodes: 8,
    watched: [1],
    watchedAt: daysAgo(2),
  });
  lostShow = await seedShowWithSeason(session.userId, {
    episodes: 3,
    watched: [1],
    watchedAt: daysAgo(3),
  });
  paged = await seedShowWithSeason(session.userId, {
    episodes: 9,
    watched: [1],
    watchedAt: daysAgo(30),
  });
  bulk = await seedShowWithSeason(session.userId, {
    episodes: 5,
    watched: [1],
    watchedAt: daysAgo(31),
  });
  film = await seedUnwatchedTitle(session.userId, "film");

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "tick-draw-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "tick-draw-session.json") });

/** Every drawing stops where it starts, until a test moves it. */
const holdDrawings = (page: Page) =>
  page.addStyleTag({ content: ".tick-draw path { animation-play-state: paused !important; }" });

const offset = (stroke: Locator) =>
  stroke.evaluate((element) => parseFloat(getComputedStyle(element).strokeDashoffset));

/** Moves a held drawing to a fraction of its own duration. */
const seek = (stroke: Locator, fraction: number) =>
  stroke.evaluate((element, fraction) => {
    const [drawing] = element.getAnimations();
    drawing.currentTime = Number(drawing.effect!.getTiming().duration) * fraction;
  }, fraction);

/** The stroke is partly there: it was drawing, and it has not finished. */
async function expectPartDrawn(stroke: Locator) {
  await expect(stroke).toHaveCount(1);
  expect(await offset(stroke)).toBe(1);
  await seek(stroke, 0.3);
  const reached = await offset(stroke);
  expect(reached).toBeGreaterThan(0);
  expect(reached).toBeLessThan(1);
}

/** Records each drawing tick once, as it first appears, with what it looked like just then. */
const watchForDrawings = (page: Page) =>
  page.evaluate(() => {
    const seen: { animation: string; offset: string }[] = [];
    (window as unknown as { drawings: typeof seen }).drawings = seen;
    // The ticks already drawing when this starts are not new ones.
    const known = new WeakSet<Element>(document.querySelectorAll(".tick-draw path"));
    const look = (node: Element) => {
      for (const stroke of node.querySelectorAll(".tick-draw path")) {
        if (known.has(stroke)) continue;
        known.add(stroke);
        const style = getComputedStyle(stroke);
        seen.push({ animation: style.animationName, offset: style.strokeDashoffset });
      }
    };
    new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") {
          const target = record.target as Element;
          if (target.classList.contains("tick-draw")) look(target.parentElement!);
          continue;
        }
        for (const node of record.addedNodes) {
          if (node instanceof Element) {
            look(node.parentElement ?? node);
          }
        }
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class"],
    });
  });
const drawings = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { drawings: { animation: string; offset: string }[] }).drawings,
  );

const isWrite = (request: Request) =>
  request.method() === "POST" && request.headers()["next-action"] !== undefined;
const isAction = (route: Route) => isWrite(route.request());

/** Presses, and waits until the write it makes is on the wire. */
async function pressAndSend(page: Page, button: Locator) {
  const sent = page.waitForRequest(isWrite);
  await button.click();
  return sent;
}

/**
 * Presses *Undo* once its mark is on the wire, and waits for the *Undo*'s own answer. It is sent
 * only after the mark's, and a page left before then never sends it, so the next test would find
 * the episode still marked.
 */
async function undoAndSave(page: Page, scope: Locator) {
  const undo = await pressAndSend(page, scope.getByRole("button", { name: /^Undo marking/ }));
  const answer = (await undo.response())!;
  expect(answer.ok()).toBe(true);
  await answer.finished();
}

/** Holds every write on the wire; `lose()` then fails them all. */
async function holdWrites(page: Page) {
  const held: Route[] = [];
  await page.route("**/*", (route) => {
    if (!isAction(route)) return route.fallback();
    held.push(route);
  });
  return {
    async lose() {
      await expect.poll(() => held.length).toBeGreaterThan(0);
      for (const route of held) await route.abort();
    },
  };
}

const markName = (show: SeededTitle, episode: number) =>
  `Mark ${show.titleName}, Season 1, Episode ${episode} — Fixture Episode ${episode}, watched`;
const pageMarkName = (episode: number) =>
  `Mark Season 1, Episode ${episode} — Fixture Episode ${episode} watched`;
const changeName = (episode: number) =>
  `Season 1, Episode ${episode} — Fixture Episode ${episode}, watched. Change this watch`;

/* Tonight first: a watch recorded on a title's page would change which title is featured. */

/* ── Tonight ── */

const featured = (page: Page) => page.locator("[data-featured]");
const row = (page: Page, title: SeededTitle) =>
  page.locator("li", { has: page.getByRole("link", { name: new RegExp(title.titleName) }) });
const filmRow = (page: Page) =>
  page.locator("li", {
    has: page.getByRole("link", { name: new RegExp(film.titleName) }),
  });

/** Tonight, with the page's clock stopped, so a hold lasts as long as the test looks at it. */
async function openTonight(page: Page) {
  await page.clock.install();
  await page.goto("/up-next");
  await expect(row(page, rowShow)).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

const tonight = {
  featured: {
    scope: (page: Page) => featured(page),
    mark: (page: Page) => featured(page).getByRole("button", { name: markName(featuredShow, 2) }),
  },
  row: {
    scope: (page: Page) => row(page, rowShow),
    mark: (page: Page) => row(page, rowShow).getByRole("button", { name: markName(rowShow, 2) }),
  },
  film: {
    scope: (page: Page) => filmRow(page),
    mark: (page: Page) =>
      filmRow(page).getByRole("button", { name: `Mark ${film.titleName} watched` }),
  },
};

for (const [name, { scope, mark }] of Object.entries(tonight)) {
  test(`Tonight's ${name} tick is part-drawn after a press; Undo shows the outlined tick`, async ({
    page,
  }) => {
    await openTonight(page);
    await holdDrawings(page);

    await pressAndSend(page, mark(page));
    await expectPartDrawn(scope(page).locator(".tick-draw path"));

    await undoAndSave(page, scope(page));
    await expect(mark(page)).toBeVisible();
    await expect(scope(page).locator(".tick-draw")).toHaveCount(0);
  });

  test(`Tonight's ${name} tick is whole at once under reduced motion`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openTonight(page);

    await pressAndSend(page, mark(page));

    const stroke = scope(page).locator(".tick-draw path");
    await expect(stroke).toHaveCount(1);
    expect(await offset(stroke)).toBe(0);
    expect(await stroke.evaluate((element) => element.getAnimations().length)).toBe(0);

    await undoAndSave(page, scope(page));
    await expect(mark(page)).toBeVisible();
  });
}

for (const [name, show, scope, label] of [
  ["row", () => lostShow, () => lostShow, (show: SeededTitle) => markName(show, 2)],
  ["film", () => film, () => film, (show: SeededTitle) => `Mark ${show.titleName} watched`],
] as const) {
  test(`a ${name}'s write lost mid-drawing empties the tick from where the stroke had got`, async ({
    page,
  }) => {
    await openTonight(page);
    await holdDrawings(page);
    const writes = await holdWrites(page);
    const lostRow = row(page, scope());

    await lostRow.getByRole("button", { name: label(show()) }).click();
    const stroke = lostRow.locator(".tick-draw path");
    await expectPartDrawn(stroke);
    const reached = await offset(stroke);

    await writes.lose();

    await expect(page.getByRole("alert").getByText("That did not save")).toBeVisible();
    const tick = lostRow.getByRole("button", { name: label(show()) }).locator(".tick-rewind");
    await expect(tick).toHaveCount(1);
    // The new tick takes the stroke up where the held one left it, not whole and not from
    // nothing. It is held still, so this is its first frame.
    expect(await offset(tick.locator("path"))).toBeCloseTo(reached, 3);
  });
}

test("the featured title's write lost mid-drawing puts its button back", async ({ page }) => {
  await openTonight(page);
  await holdDrawings(page);
  const writes = await holdWrites(page);
  const { scope, mark } = tonight.featured;

  await mark(page).click();
  await expectPartDrawn(scope(page).locator(".tick-draw path"));
  await writes.lose();

  await expect(page.getByRole("alert").getByText("That did not save")).toBeVisible();
  await expect(mark(page)).toBeVisible();
  await expect(scope(page).locator(".tick-draw")).toHaveCount(0);
});

test("a tick that was there when the page opened does not draw", async ({ page }) => {
  await openTonight(page);
  await row(page, rowShow).getByRole("button", { name: markName(rowShow, 2) }).click();
  await expect(row(page, rowShow).locator(".tick-draw")).toHaveCount(1);
  await page.waitForLoadState("networkidle");

  // Off to the title's page mid-hold, without a reload: the mark is still being shown.
  await watchForDrawings(page);
  await row(page, rowShow).getByRole("link").click();
  await page.waitForURL(`**/titles/${rowShow.libraryEntryId}`);
  // Tonight is gone, and its hold's timer with it, so the clock can run for the page to load.
  await page.clock.resume();

  await expectSettled(page, 2);
  expect(await drawings(page)).toEqual([]);
});

/* ── A title's page ── */

const episodes = (page: Page) => page.getByRole("region", { name: "Episodes" });
const episodeRow = (page: Page, episode: number) =>
  episodes(page)
    .getByRole("listitem")
    .filter({ hasText: `Fixture Episode ${episode}` });

async function openTitle(page: Page, show: SeededTitle) {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await expect(episodes(page)).toBeVisible();
  // The season list is live once its button answers: a press before that is lost.
  await page.waitForLoadState("networkidle");
}

/** The row is settled: its tick is the control, whole, and nothing is drawing. */
async function expectSettled(page: Page, episode: number) {
  const row = episodeRow(page, episode);
  const change = row.getByRole("button", { name: changeName(episode) });
  await expect(change).toBeVisible();
  await expect(row.locator(".tick-draw")).toHaveCount(0);
  expect(await offset(change.locator("path"))).toBe(0);
}

test("a title page's tick is part-drawn after a press, and its end settles the row", async ({
  page,
}) => {
  await openTitle(page, paged);
  await holdDrawings(page);
  const row = episodeRow(page, 2);

  await row.getByRole("button", { name: pageMarkName(2) }).click();

  const stroke = row.locator(".tick-draw path");
  await expectPartDrawn(stroke);
  expect(await stroke.evaluate((element) => getComputedStyle(element).animationDuration)).toBe(
    "0.42s",
  );
  // Still marking: the tick is no control yet, however long it takes to draw.
  await expect(row.getByRole("button", { name: changeName(2) })).toHaveCount(0);

  await stroke.evaluate((element) => element.getAnimations()[0].finish());
  await expectSettled(page, 2);
});

test("a drawing that is cancelled still settles the row", async ({ page }) => {
  await openTitle(page, paged);
  await holdDrawings(page);
  const row = episodeRow(page, 3);

  await row.getByRole("button", { name: pageMarkName(3) }).click();
  const stroke = row.locator(".tick-draw path");
  await expectPartDrawn(stroke);

  await stroke.evaluate((element) => element.getAnimations()[0].cancel());
  await expectSettled(page, 3);
});

test("a drawing that never runs still settles the row", async ({ page }) => {
  await openTitle(page, paged);
  await page.addStyleTag({ content: ".tick-draw path { animation: none !important; }" });
  await watchForDrawings(page);

  await episodeRow(page, 4).getByRole("button", { name: pageMarkName(4) }).click();

  await expectSettled(page, 4);
  // The row did go through marking, with a drawing tick that had no animation to end.
  expect(await drawings(page)).toContainEqual({ animation: "none", offset: "0px" });
});

test("under reduced motion the tick is whole at once, and the row settles", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openTitle(page, paged);
  await watchForDrawings(page);

  await episodeRow(page, 5).getByRole("button", { name: pageMarkName(5) }).click();

  await expectSettled(page, 5);
  const seen = await drawings(page);
  expect(seen.length).toBeGreaterThan(0);
  for (const one of seen) expect(one).toEqual({ animation: "none", offset: "0px" });
});

test("taking a watch back mid-drawing shows the outlined tick at once", async ({ page }) => {
  await openTitle(page, paged);
  await holdDrawings(page);
  const row = episodeRow(page, 6);

  await row.getByRole("button", { name: pageMarkName(6) }).click();
  await expectPartDrawn(row.locator(".tick-draw path"));

  await page.getByRole("button", { name: "Undo", exact: true }).click();

  const mark = row.getByRole("button", { name: pageMarkName(6) });
  await expect(mark).toBeVisible();
  await expect(row.locator(".tick-draw")).toHaveCount(0);
  expect(await offset(mark.locator("path"))).toBe(0);
  await page.waitForLoadState("networkidle");
});

test("a write lost mid-drawing shows the outlined tick at once on a title's page", async ({
  page,
}) => {
  await openTitle(page, paged);
  await holdDrawings(page);
  const writes = await holdWrites(page);
  const row = episodeRow(page, 7);

  await row.getByRole("button", { name: pageMarkName(7) }).click();
  await expectPartDrawn(row.locator(".tick-draw path"));
  await writes.lose();

  await expect(page.getByRole("alert").getByText("That did not save")).toBeVisible();
  const mark = row.getByRole("button", { name: pageMarkName(7) });
  await expect(mark).toBeVisible();
  await expect(row.locator(".tick-draw")).toHaveCount(0);
  expect(await offset(mark.locator("path"))).toBe(0);
});

test("the page's main button and Rewatch draw the episode's tick too", async ({ page }) => {
  await openTitle(page, paged);
  await watchForDrawings(page);

  // The main button comes before the list's own ticks, and wears the same name as one.
  const main = page.getByRole("button", { name: /^Mark Season 1, Episode \d .* watched$/ }).first();
  const next = Number((await main.getAttribute("aria-label"))!.match(/Episode (\d)/)![1]);
  await main.click();
  await expectSettled(page, next);
  expect(await drawings(page)).toHaveLength(1);

  await episodeRow(page, next).getByRole("button", { name: changeName(next) }).click();
  await page.getByRole("button", { name: /Rewatch/ }).click();
  await expectSettled(page, next);
  await expect.poll(async () => (await drawings(page)).length).toBe(2);
});

test("marking several at once draws nothing; only the one pressed draws", async ({ page }) => {
  await openTitle(page, bulk);
  await watchForDrawings(page);

  // Episode 3, with episode 2 unwatched before it: one tick draws.
  await episodeRow(page, 3).getByRole("button", { name: pageMarkName(3) }).click();
  await expectSettled(page, 3);
  expect(await drawings(page)).toHaveLength(1);

  await page.getByRole("button", { name: "Also mark 1 earlier" }).click();
  await expectSettled(page, 2);

  await episodes(page).getByRole("button", { name: "Mark the rest" }).click();
  await page.getByRole("button", { name: /^Record / }).click();
  await expectSettled(page, 4);
  await expectSettled(page, 5);

  expect(await drawings(page)).toHaveLength(1);
});
