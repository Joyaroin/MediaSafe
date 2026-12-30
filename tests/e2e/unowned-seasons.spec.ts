import { expect, type Locator, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";

import { readerDay } from "@/app/(signed-in)/up-next/upcoming-grouping";
import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";
import { expectFourLineNameShownWhole } from "./support/episode-name";
import { test } from "./support/fake-title";

/**
 * A title you haven't added shows its episodes as an added one's does (issue #717): season
 * buttons, dates and lengths, and nothing that records. The markup is
 * `tests/unowned-title-surface.test.ts`; this holds the page to what needs a browser.
 */

test.use({ contextOptions: { reducedMotion: "reduce" } });

const main = (page: Page) => page.getByRole("main");
const episodes = (page: Page) => main(page).getByRole("region", { name: "Episodes" });
const chips = (page: Page) => episodes(page).getByRole("group", { name: "Choose a season" });
const chip = (page: Page, season: string) => chips(page).getByRole("button", { name: season, exact: true });
const rows = (page: Page) => episodes(page).getByRole("listitem");
const heading = (page: Page) => episodes(page).getByRole("heading", { level: 3 });

const LONG_WORD = "Supercalifragilisticexpialidociousnessandthensomemoreofit";
/** Four lines at 390, where a row with no tick leaves the name more room. */
const FOUR_LINE_NAME =
  "The One Where Everybody Finds Out and Nobody Says Anything About It Until the Very End of the Longest Night Anyone in the Building";

interface Episode {
  readonly seasonNo: number;
  readonly episodeNo: number;
  readonly name: string;
  readonly airDate?: string | null;
  readonly runtimeMins?: number | null;
}

/** A mirrored show in nobody's library. */
async function seedShow(tmdbId: number, listed: readonly Episode[]) {
  return withDb(async (db) => {
    const [title] = await db
      .insert(schema.title)
      .values({ kind: "show", tmdbId, name: `E2E Unowned ${tmdbId}`, releaseYear: 2020 })
      .returning({ id: schema.title.id });
    const first = Math.floor(Math.random() * 1_000_000_000);
    await db.insert(schema.episode).values(
      listed.map((one, index) => ({ ...one, titleId: title!.id, tmdbEpisodeId: first + index })),
    );
    return title!.id;
  });
}

const THREE_SEASONS: readonly Episode[] = [
  { seasonNo: 0, episodeNo: 1, name: "The special" },
  { seasonNo: 1, episodeNo: 1, name: "Pilot", airDate: "2020-02-06", runtimeMins: 54 },
  { seasonNo: 1, episodeNo: 2, name: "The second", airDate: "2020-02-13" },
  { seasonNo: 2, episodeNo: 1, name: "Back again", runtimeMins: 154 },
];

/** What shows of which season: its button, its heading and its rows. */
async function expectSeason(page: Page, season: string, names: readonly string[]) {
  await expect(chips(page).getByRole("button", { pressed: true })).toHaveAccessibleName(season);
  await expect(heading(page)).toHaveText(season);
  await expect(rows(page)).toHaveText(names.map((name) => new RegExp(name)));
}

/** How a season button is painted: its words, its face and the fill under the picked one. */
async function paintOf(button: Locator) {
  return button.evaluate((element) => {
    const face = element.firstElementChild!;
    const fill = element.querySelector("[data-selection-fill]");
    const style = getComputedStyle(face);
    return {
      words: getComputedStyle(face.lastElementChild!).color,
      face: style.backgroundColor,
      line: style.boxShadow,
      height: face.getBoundingClientRect().height,
      fill: fill === null ? null : getComputedStyle(fill).backgroundColor,
    };
  });
}

/** `paintOf`, once nothing in the button is still fading. */
async function settledPaintOf(button: Locator) {
  await expect
    .poll(
      () =>
        button.evaluate(
          (element) => element.getAnimations({ subtree: true }).filter((one) => one.playState !== "finished").length,
        ),
      // Only stops a hang.
      { timeout: 20_000 },
    )
    .toBe(0);
  return paintOf(button);
}

/** Nothing the page sends while this runs may be a write. */
function watchForWrites(page: Page): string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.headers()["next-action"] !== undefined) sent.push(request.url());
  });
  return sent;
}

test.describe("on a phone, by touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("pressing a season shows it, and nothing in the section records anything", async ({ page, tmdb }) => {
    await signIn(page);
    const show = tmdb();
    await seedShow(show.tmdbId, THREE_SEASONS);
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(String(error)));
    const writes = watchForWrites(page);

    await page.goto(`/catalogue/show/${show.tmdbId}`);
    await expectSeason(page, "Season 1", ["Pilot", "The second"]);
    await expect(rows(page).first()).toContainText("6 Feb 2020 · 54 min");

    for (const [season, names] of [
      ["Season 2", ["Back again"]],
      ["Specials", ["The special"]],
      ["Season 1", ["Pilot", "The second"]],
    ] as const) {
      await chip(page, season).tap();
      await expectSeason(page, season, names);
    }

    // The buttons are the season's three and no more: no tick, mark-season or menu button.
    await expect(episodes(page).getByRole("button")).toHaveText(["Season 1", "Season 2", "Specials"]);
    await expect(episodes(page).getByRole("link")).toHaveCount(0);
    // A row takes no press: the browser keeps its own menu, and nothing opens.
    const kept = await rows(page)
      .first()
      .evaluate((row) => row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
    expect(kept).toBe(true);
    await rows(page).first().tap();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  });
});

test("by keyboard, and the picked button is told apart as on an added title's page", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const show = tmdb();
  const titleId = await seedShow(show.tmdbId, THREE_SEASONS);
  await page.goto(`/catalogue/show/${show.tmdbId}`);
  await expectSeason(page, "Season 1", ["Pilot", "The second"]);

  // Tab goes along the buttons, and Enter and Space each pick one.
  await chip(page, "Season 1").focus();
  await page.keyboard.press("Tab");
  await expect(chip(page, "Season 2")).toBeFocused();
  await page.keyboard.press("Enter");
  await expectSeason(page, "Season 2", ["Back again"]);
  await expect(chip(page, "Season 2")).toBeFocused();
  const ring = await chip(page, "Season 2").evaluate((button) => {
    const style = getComputedStyle(button.firstElementChild!);
    return { style: style.outlineStyle, width: style.outlineWidth };
  });
  expect(ring).toEqual({ style: "solid", width: "2px" });
  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expectSeason(page, "Specials", ["The special"]);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expectSeason(page, "Season 1", ["Pilot", "The second"]);

  // Off the buttons, so neither is painted with a hover.
  await page.mouse.move(0, 0);
  const picked = await settledPaintOf(chip(page, "Season 1"));
  const other = await settledPaintOf(chip(page, "Season 2"));
  expect(picked.fill).not.toBeNull();
  expect(other.fill).toBeNull();
  expect(picked.words).not.toBe(other.words);

  const entryId = await withDb(async (db) => {
    const [entry] = await db
      .insert(schema.libraryEntry)
      .values({ userId, titleId })
      .returning({ id: schema.libraryEntry.id });
    return entry!.id;
  });
  await page.goto(`/titles/${entryId}`);
  await expect(chips(page).getByRole("button", { pressed: true })).toHaveAccessibleName("Season 1");
  await page.mouse.move(0, 0);
  await expect.poll(() => paintOf(chip(page, "Season 1"))).toEqual(picked);
  await expect.poll(() => paintOf(chip(page, "Season 2"))).toEqual(other);
});

test("how soon an episode airs is by the reader's own day, read on each visit", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  // Two zones twelve hours apart and a day apart, neither near its own midnight.
  const hour = new Date().getUTCHours();
  const offset = [6, 5, 7, 4, 8, 3, 9, 2, 10, 1, 11]
    .map((local) => (local - hour + 24) % 24)
    .find((one) => one <= 14)!;
  const zoneAt = (hours: number) => (hours >= 0 ? `Etc/GMT-${hours}` : `Etc/GMT+${-hours}`);
  const east = zoneAt(offset);
  const west = zoneAt(offset - 12);
  const now = new Date();
  const eastDay = readerDay(east, now);
  const next = new Date(Date.parse(`${eastDay}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  expect(Date.parse(`${eastDay}T00:00:00Z`) - Date.parse(`${readerDay(west, now)}T00:00:00Z`)).toBe(86_400_000);
  const setZone = (timezone: string) =>
    withDb((db) => db.update(schema.user).set({ timezone }).where(eq(schema.user.id, userId)));

  const show = tmdb();
  const titleId = await seedShow(show.tmdbId, [{ seasonNo: 1, episodeNo: 1, name: "Soon", airDate: next }]);
  await setZone(east);
  await page.goto(`/catalogue/show/${show.tmdbId}`);
  await expect(rows(page)).toContainText("Tomorrow");

  // Renamed underneath the cache: the old name on the next visit shows the read was held.
  await withDb((db) => db.update(schema.episode).set({ name: "Renamed" }).where(eq(schema.episode.titleId, titleId)));
  await setZone(west);
  await page.reload();
  await expect(rows(page)).toContainText("In 2 days");
  await expect(rows(page)).toContainText("Soon");
});

test("a film has no episodes section, and a show that isn't mirrored says it has no data", async ({ page, tmdb }) => {
  await signIn(page);

  const film = tmdb();
  await page.goto(`/catalogue/film/${film.tmdbId}`);
  await expect(main(page).getByRole("button", { name: /^Add / }).first()).toBeVisible();
  await expect(episodes(page)).toHaveCount(0);
  await expect(main(page).getByRole("group", { name: "Choose a season" })).toHaveCount(0);

  const show = tmdb();
  await page.goto(`/catalogue/show/${show.tmdbId}`);
  await expect(episodes(page)).toContainText("No episode data yet.");
  await expect(episodes(page).getByRole("button")).toHaveCount(0);
  await expect(episodes(page).getByRole("heading", { level: 3 })).toHaveCount(0);
});

for (const width of [390, 1024, 1360]) {
  test(`long names, dates and how soon fit at ${width}`, async ({ page, tmdb }) => {
    await page.setViewportSize({ width, height: 844 });
    await signIn(page);
    const inDays = (days: number) =>
      new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const show = tmdb();
    const long = "The One Where Everybody Finds Out, and Then Some";
    await seedShow(show.tmdbId, [
      { seasonNo: 1, episodeNo: 1, name: LONG_WORD, airDate: "2025-02-06", runtimeMins: 154 },
      // Five days off by any zone's day, give or take one: its words are what is measured.
      { seasonNo: 1, episodeNo: 2, name: long, airDate: inDays(5) },
      { seasonNo: 1, episodeNo: 3, name: FOUR_LINE_NAME, airDate: "2025-02-06", runtimeMins: 54 },
    ]);
    await page.goto(`/catalogue/show/${show.tmdbId}`);
    await expect(rows(page).first()).toContainText("6 Feb 2025 · 2 h 34 min");

    const word = await rows(page)
      .getByText(LONG_WORD, { exact: true })
      .evaluate((name) => ({ over: name.scrollWidth - name.clientWidth, height: name.clientHeight }));
    expect(word.over).toBe(0);
    // Under 700 wide the word needs two lines; wider it may take one.
    if (width < 700) expect(word.height).toBeGreaterThan(30);

    const name = await rows(page).nth(1).getByText(long, { exact: true }).elementHandle();
    const fit = await rows(page)
      .nth(1)
      .getByText(/^In \d days$/)
      .evaluate((words, name) => {
        const item = words.closest("li")!;
        const box = words.getBoundingClientRect();
        return {
          lines: words.getClientRects().length,
          clear: box.left >= name.getBoundingClientRect().right,
          inside: box.right <= item.getBoundingClientRect().right,
        };
      }, name!);
    expect(fit).toEqual({ lines: 1, clear: true, inside: true });

    // Wider than a phone the same name takes fewer lines.
    if (width === 390) {
      const tall = rows(page).filter({ hasText: FOUR_LINE_NAME });
      await expectFourLineNameShownWhole(tall, FOUR_LINE_NAME, "6 Feb 2025 · 54 min");
      await expect(tall.getByRole("button")).toHaveCount(0);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}
