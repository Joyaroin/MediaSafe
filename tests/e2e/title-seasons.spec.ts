import { randomUUID } from "node:crypto";

import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { and, eq } from "drizzle-orm";

import { readerDay } from "@/app/(signed-in)/up-next/upcoming-grouping";
import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";
import { expectFourLineNameShownWhole } from "./support/episode-name";
import { drawFreeId, seedShowWithSeason, type SeededTitle } from "./support/fixture-library";

/**
 * How far you are in every season, and what each row says (issue #715). The rules are
 * `tests/title-page.test.ts` and `tests/episode-facts.test.ts`; this holds the page to them:
 * a season's button, its mark-season button and the bar move together with every write, the
 * picked button is in view when the page opens, and the rows fit a phone.
 */

test.use({ contextOptions: { reducedMotion: "reduce" } });

const main = (page: Page) => page.getByRole("main");
const chips = (page: Page) => main(page).getByRole("group", { name: "Choose a season" });
const seasonChip = (page: Page) => chips(page).getByRole("button", { name: /^Season 1\b/ });
const episodes = (page: Page) => page.getByRole("region", { name: "Episodes" });
const row = (page: Page, name: string) => episodes(page).getByRole("listitem").filter({ hasText: name });
const tick = (page: Page, episode: number) =>
  episodes(page).getByRole("button", {
    name: `Mark Season 1, Episode ${episode} — Fixture Episode ${episode} watched`,
  });
const bar = (page: Page) => page.locator("[data-undo-bar]");
const failed = (page: Page) => page.getByRole("alert").filter({ hasText: "That did not save" });

/** The season's button, its mark-season button and the progress bar, all saying the same. */
async function expectWatched(page: Page, watched: number) {
  const chip = seasonChip(page);
  await expect(chip).toHaveAccessibleName(
    watched === 0
      ? "Season 1"
      : watched === 8
        ? /^Season 1\s*, watched$/
        : new RegExp(`^Season 1\\s*, ${watched} of 8 watched$`),
  );
  if (watched === 0) await expect(chip.locator("[data-numeric]")).toHaveCount(0);
  else await expect(chip.locator("[data-numeric]")).toHaveText(watched === 8 ? "done" : `${watched}/8`);
  const left = watched === 8 ? "" : `, ${8 - watched} episode${watched === 7 ? "" : "s"} left in all`;
  await expect(main(page).getByText(`${watched} of 8 in season 1${left}`, { exact: true })).toBeVisible();

  const label = watched === 8 ? null : watched === 0 ? "Mark season" : "Mark the rest";
  const markSeason = episodes(page).getByRole("button", { name: /^Mark (season|the rest)$/ });
  if (label === null) await expect(markSeason).toHaveCount(0);
  else await expect(markSeason).toHaveText(label);
}

/** The next save, held until it is let through or dropped. */
async function holdSave(page: Page) {
  let capture!: (request: Request) => void;
  const captured = new Promise<Request>((resolve) => { capture = resolve; });
  let decide!: (outcome: "continue" | "abort") => void;
  const decision = new Promise<"continue" | "abort">((resolve) => { decide = resolve; });
  let holding = false;
  async function hold(route: Route) {
    const request = route.request();
    if (holding || request.method() !== "POST" || request.headers()["next-action"] === undefined) {
      return route.fallback();
    }
    holding = true;
    capture(request);
    if ((await decision) === "abort") await route.abort("failed");
    else await route.continue();
    await page.unroute("**/*", hold);
  }
  await page.route("**/*", hold);
  return {
    captured,
    async release(outcome: "continue" | "abort" = "continue") {
      const request = await captured;
      const ended = outcome === "abort"
        ? page.waitForEvent("requestfailed", (one) => one === request)
        : page.waitForResponse((one) => one.request() === request);
      decide(outcome);
      await ended;
    },
  };
}

/** A stroke from `from`, the Up next tick, down to `through`. */
async function paint(page: Page, from: number, through: number) {
  const last = row(page, `Fixture Episode ${through}`);
  await last.scrollIntoViewIfNeeded();
  const start = tick(page, from);
  await start.click({ trial: true });
  const at = (await start.boundingBox())!;
  const end = (await last.boundingBox())!;
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await expect(start).toHaveAttribute("data-painting", "");
  await page.mouse.move(at.x + at.width / 2, end.y + end.height / 2, { steps: 16 });
  await expect(tick(page, through).locator(".bg-text")).toBeVisible();
  await page.mouse.up();
}

/** To Library and back inside the app, so a held save and the bar stay. */
async function leaveAndReturn(page: Page, show: SeededTitle) {
  await page.getByRole("link", { name: "Library", exact: true }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/library/);
  await expect(chips(page)).toHaveCount(0);
  await page.getByRole("button", { name: new RegExp(show.titleName) }).click();
  await expect(page).toHaveURL(new RegExp(show.libraryEntryId));
  await expect(seasonChip(page)).toBeVisible();
}

async function openShow(page: Page, watched: readonly number[] = [1]) {
  const show = await seedShowWithSeason(await signIn(page), { episodes: 8, watched });
  await page.goto(`/titles/${show.libraryEntryId}`);
  // The synopsis arrives on its own and moves the rows under it, away from a held pointer.
  await expect(main(page).getByRole("status")).toHaveCount(0);
  return show;
}

test.describe("a season's button, its mark-season button and the bar", () => {
  // Tall enough that a stroke's rows are all on screen: a mouse can't press outside it.
  test.use({ viewport: { width: 1280, height: 1800 } });

  test.beforeEach(async ({ page }) => {
    // Only a press takes the bar away here, or how fast the machine is would change the run.
    await page.addInitScript(() => {
      const real = window.setTimeout.bind(window);
      window.setTimeout = ((run: TimerHandler, ms?: number, ...rest: unknown[]) =>
        real(run, ms === 6000 ? 2 ** 30 : ms, ...rest)) as typeof window.setTimeout;
    });
  });

  test("move together with a mark, Also mark earlier, Undo and the watch menu", async ({ page }) => {
    await openShow(page);
    await expectWatched(page, 1);

    await tick(page, 3).click();
    await expectWatched(page, 2);
    await bar(page).getByRole("button", { name: /^Undo/ }).click();
    await expectWatched(page, 1);

    await tick(page, 3).click();
    await bar(page).getByRole("button", { name: "Also mark 1 earlier" }).click();
    await expectWatched(page, 3);

    for (const [episode, left] of [[3, 2], [2, 1], [1, 0]] as const) {
      await episodes(page)
        .getByRole("button", { name: new RegExp(`Episode ${episode} — Fixture Episode ${episode}, watched`) })
        .click();
      await page.getByRole("dialog").getByRole("button", { name: /^Unwatch/ }).click();
      await expectWatched(page, left);
    }
  });

  test("move together with the watch menu's Undo on a page just opened, as a reload says", async ({ page }) => {
    const show = await seedShowWithSeason(await signIn(page), {
      episodes: 8, watched: [1, 2, 3, 4, 5, 6, 7, 8], inProduction: false,
    });
    // The last episode twice, so its first *Undo* leaves it watched.
    await withDb(async (db) => {
      const [last] = await db
        .select({ titleId: schema.episode.titleId, id: schema.episode.id, userId: schema.libraryEntry.userId })
        .from(schema.episode)
        .innerJoin(schema.libraryEntry, eq(schema.libraryEntry.titleId, schema.episode.titleId))
        .where(and(eq(schema.libraryEntry.id, show.libraryEntryId), eq(schema.episode.episodeNo, 8)));
      await db.insert(schema.watch).values({
        userId: last!.userId, libraryEntryId: show.libraryEntryId, titleId: last!.titleId, episodeId: last!.id,
        watchedAt: new Date(), source: "e2e-fixture", sourceKey: randomUUID(),
      });
    });
    const watched = episodes(page).getByRole("button", { name: /Episode 8 — Fixture Episode 8, watched/ });
    const state = main(page).locator('[aria-haspopup="menu"]');

    for (const [left, word] of [[8, "Finished"], [7, "Watching"]] as const) {
      await page.goto(`/titles/${show.libraryEntryId}`);
      await expectWatched(page, 8);
      const saved = page.waitForResponse((one) => one.request().headers()["next-action"] !== undefined);
      await watched.click();
      await page.getByRole("dialog").getByRole("button", { name: /^Undo/ }).click();
      expect((await saved).ok()).toBe(true);
      for (const open of ["here", "reloaded"]) {
        if (open === "reloaded") await page.reload();
        await expect(state).toHaveText(word);
        await expectWatched(page, left);
        await expect(watched).toHaveCount(left === 8 ? 1 : 0);
        await expect(tick(page, 8)).toHaveCount(left === 8 ? 0 : 1);
      }
    }
  });

  test("move together with a stroke and its Undo", async ({ page }) => {
    await openShow(page);

    await paint(page, 2, 5);
    await expectWatched(page, 5);
    await bar(page).getByRole("button", { name: /^Undo/ }).click();
    await expectWatched(page, 1);
  });

  test("move together with Mark the rest, and back when its save is lost", async ({ page }) => {
    await openShow(page);
    const held = await holdSave(page);

    await episodes(page).getByRole("button", { name: "Mark the rest" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Record 7 episodes" }).click();
    await held.captured;
    await expectWatched(page, 8);
    await held.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expectWatched(page, 1);

    await failed(page).getByRole("button", { name: "Try again" }).click();
    await expect(failed(page)).toHaveCount(0);
    await expectWatched(page, 8);
    await page.reload();
    await expectWatched(page, 8);
  });

  test("still follow a save lost after the page was left and come back to", async ({ page }) => {
    const show = await openShow(page);
    const held = await holdSave(page);
    await tick(page, 2).click();
    expect((await held.captured).postData()).toContain(show.libraryEntryId);

    // Come back to while the save is out: the server's read can't know of it.
    await leaveAndReturn(page, show);
    await expectWatched(page, 2);
    await held.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expectWatched(page, 1);
  });

  test("still follow a stroke's Undo pressed after coming back, and a lost one", async ({ page }) => {
    const show = await openShow(page);
    const stroke = await holdSave(page);
    await paint(page, 2, 4);
    await stroke.release();
    await leaveAndReturn(page, show);
    await expectWatched(page, 4);

    const undo = await holdSave(page);
    await bar(page).getByRole("button", { name: /^Undo/ }).click();
    await undo.captured;
    await expectWatched(page, 1);
    await undo.release("abort");
    await expect(failed(page)).toHaveCount(1);
    await expectWatched(page, 4);
  });
});

/** The long show this test made, and its account. */
let long: { userId: string; titleName: string } | undefined;

/* Pass or fail: long shows left behind were most of the local database (#790). */
test.afterEach(async () => {
  if (long === undefined) return;
  const { userId, titleName } = long;
  long = undefined;
  await withDb(async (db) => {
    // The account first: its watches go with it, and they hold the episodes.
    await db.delete(schema.user).where(eq(schema.user.id, userId));
    await db.delete(schema.title).where(eq(schema.title.name, titleName));
  });
});

/** 1,100 episodes in 21 seasons, the first 14 watched, so season 15 is up next. */
async function seedLongShow(userId: string): Promise<SeededTitle> {
  return withDb(async (db) => {
    const unique = randomUUID();
    const titleName = `E2E Fixture Long ${unique}`;
    long = { userId, titleName };
    const tmdbId = await drawFreeId(db, () => Math.floor(Math.random() * 900_000), {
      kind: "show",
      episodeIds: (id) => Array.from({ length: 1100 }, (_, index) => id * 2000 + index),
    });
    const [title] = await db
      .insert(schema.title)
      .values({ kind: "show", tmdbId, name: titleName, releaseYear: 2000 })
      .returning({ id: schema.title.id });

    const listed = Array.from({ length: 21 }, (_, season) =>
      // Twenty seasons of 52 and one of 60.
      Array.from({ length: season === 20 ? 60 : 52 }, (_, index) => ({
        seasonNo: season + 1,
        episodeNo: index + 1,
      })),
    ).flat();
    expect(listed).toHaveLength(1100);
    const rows = await db
      .insert(schema.episode)
      .values(
        listed.map((one, index) => ({
          ...one,
          titleId: title!.id,
          tmdbEpisodeId: tmdbId * 2000 + index,
          name: `Long ${one.seasonNo}.${one.episodeNo}`,
          airDate: "2010-01-01",
        })),
      )
      .returning({ id: schema.episode.id, seasonNo: schema.episode.seasonNo });

    const [entry] = await db
      .insert(schema.libraryEntry)
      .values({ userId, titleId: title!.id })
      .returning({ id: schema.libraryEntry.id });
    await db.insert(schema.watch).values(
      rows
        .filter((one) => one.seasonNo <= 14)
        .map((one) => ({
          userId,
          libraryEntryId: entry!.id,
          titleId: title!.id,
          episodeId: one.id,
          watchedAt: new Date(),
          source: "e2e-fixture",
          sourceKey: randomUUID(),
        })),
    );

    return { libraryEntryId: entry!.id, titleName, posterPath: "" };
  });
}

/** Season 15's button wholly inside the row, the row scrolled to get it there, the page not. */
async function expectPickedInView(page: Page) {
  const picked = chips(page).getByRole("button", { pressed: true });
  await expect(picked).toHaveAccessibleName(/^Season 15\b/);
  await expect
    .poll(() =>
      picked.evaluate((button) => {
        const scroller = button.parentElement!;
        const box = button.getBoundingClientRect();
        const view = scroller.getBoundingClientRect();
        return {
          inside: box.left >= view.left && box.right <= view.right && box.right <= window.innerWidth,
          // Without the scroll it would be off the side: the setup this claims.
          wasOffSide: scroller.scrollLeft > 0 && box.right + scroller.scrollLeft > view.right,
          page: window.scrollY,
        };
      }),
    )
    .toEqual({ inside: true, wasOffSide: true, page: 0 });
}

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1360, height: 900 },
]) {
  test(`the picked season's button is in view when a long show opens, at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const show = await seedLongShow(await signIn(page));

    await page.goto(`/titles/${show.libraryEntryId}`);
    await expectPickedInView(page);

    // And opened from inside the app.
    await page.goto("/library");
    await page.getByRole("button", { name: new RegExp(show.titleName) }).click();
    await expect(page).toHaveURL(new RegExp(show.libraryEntryId));
    await expectPickedInView(page);
  });
}

test("with a large font a season's heading and its button stay on the screen", async ({ page }) => {
  const userId = await signIn(page);
  const shows = [
    ["dropped", await seedShowWithSeason(userId, { episodes: 8, watched: [1], abandoned: true })],
    ["watching", await seedShowWithSeason(userId, { episodes: 8, watched: [1] })],
    ["not started", await seedShowWithSeason(userId, { episodes: 8, watched: [] })],
  ] as const;
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Page.enable");
  const past: string[] = [];
  for (const font of [24, 32]) {
    // The browser's own setting, as in `type.spec.ts`.
    await devtools.send("Page.setFontSizes", { fontSizes: { standard: font, fixed: font } });
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [state, show] of shows) {
        await page.goto(`/titles/${show.libraryEntryId}`);
        const button = episodes(page).getByRole("button", { name: /^Mark (season|the rest)$/ });
        await expect(button).toBeVisible();
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe(`${font}px`);
        for (const part of [episodes(page).getByRole("heading", { level: 3 }), button]) {
          const box = (await part.boundingBox())!;
          const over = Math.ceil(box.x + box.width - width);
          if (over > 0) past.push(`${state}, ${font}px at ${width}: ${await part.innerText()} by ${over}px`);
        }
      }
    }
  }
  expect(past).toEqual([]);
});

const LONG_NAME = "The One Where Everybody Finds Out";
const LONG_WORD = "Supercalifragilisticexpialidociousnessandthensomemoreofit";
/** Four lines at 390 beside a tick: no two of its words fit one line together. */
const FOUR_LINE_NAME =
  "Electroencephalographs Counterrevolutionaries Internationalisations Uncharacteristically";

test("on a phone, long names, dates and In 14 days fit beside a 44px tick", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const userId = await signIn(page);
  // A zone where it is about noon, so no midnight passes while this runs.
  const offset = 12 - new Date().getUTCHours();
  const zone = offset >= 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${-offset}`;
  const today = readerDay(zone, new Date());
  const inDays = (days: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  const show = await seedShowWithSeason(userId, { episodes: 7, watched: [] });
  await withDb(async (db) => {
    await db.update(schema.user).set({ timezone: zone }).where(eq(schema.user.id, userId));
    const rows = await db
      .select({ id: schema.episode.id, episodeNo: schema.episode.episodeNo })
      .from(schema.episode)
      .innerJoin(schema.libraryEntry, eq(schema.libraryEntry.titleId, schema.episode.titleId))
      .where(eq(schema.libraryEntry.id, show.libraryEntryId));
    const set = (episodeNo: number, values: Partial<typeof schema.episode.$inferInsert>) =>
      db
        .update(schema.episode)
        .set(values)
        .where(eq(schema.episode.id, rows.find((one) => one.episodeNo === episodeNo)!.id));
    await set(1, { name: LONG_NAME, airDate: "2025-02-06", runtimeMins: 154 });
    await set(2, { name: LONG_WORD, runtimeMins: 54 });
    await set(3, { name: "Today", airDate: today });
    await set(4, { name: "Next day", airDate: inDays(1) });
    await set(5, { name: `${LONG_NAME}, Again`, airDate: inDays(14), runtimeMins: 54 });
    await set(6, { name: "Far off", airDate: inDays(15) });
    await set(7, { name: FOUR_LINE_NAME, airDate: "2025-02-06", runtimeMins: 54 });
  });

  await page.goto(`/titles/${show.libraryEntryId}`);
  await expect(row(page, LONG_NAME).first()).toContainText("6 Feb 2025 · 2 h 34 min");
  await expect(row(page, "Next day")).toContainText("Tomorrow");
  await expect(row(page, "Far off")).not.toContainText("In ");
  for (const name of ["Next day", "Far off", "Again"]) {
    await expect(row(page, name).getByRole("button")).toHaveCount(0);
  }

  for (const name of [LONG_NAME, LONG_WORD, "Today", FOUR_LINE_NAME]) {
    const box = (await row(page, name).first().getByRole("button").boundingBox())!;
    expect([box.width, box.height], name).toEqual([44, 44]);
  }

  const tag = row(page, "Again").getByText("In 14 days", { exact: true });
  const again = await row(page, "Again").getByText(`${LONG_NAME}, Again`, { exact: true }).elementHandle();
  const fit = await tag.evaluate((words, name) => {
    const item = words.closest("li")!;
    const box = words.getBoundingClientRect();
    return {
      nameLines: Math.round(name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).lineHeight)),
      tagLines: words.getClientRects().length,
      clear: box.left >= name.getBoundingClientRect().right,
      inside: box.right <= item.getBoundingClientRect().right,
    };
  }, again!);
  expect(fit).toEqual({ nameLines: 2, tagLines: 1, clear: true, inside: true });

  const long = row(page, FOUR_LINE_NAME);
  await expectFourLineNameShownWhole(long, FOUR_LINE_NAME, "6 Feb 2025 · 54 min");
  // The tick stays beside the middle of the row, however tall the name makes it.
  const around = (await long.boundingBox())!;
  const beside = (await long.getByRole("button").boundingBox())!;
  expect(Math.abs(beside.y + beside.height / 2 - (around.y + around.height / 2))).toBeLessThan(1);

  // The long word is broken onto the second line, not cut off at the side.
  const word = await row(page, LONG_WORD)
    .getByText(LONG_WORD, { exact: true })
    .evaluate((name) => ({ over: name.scrollWidth - name.clientWidth, height: name.clientHeight }));
  expect(word.over).toBe(0);
  expect(word.height).toBeGreaterThan(30);

  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
