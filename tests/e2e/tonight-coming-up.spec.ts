import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { drawFreeId, seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * *Coming up* on Tonight, issue #776: after the lists on a phone and in a column beside them
 * from `xl:`, reached by keyboard after everything else, and dates that arrive move nothing.
 *
 * `TONIGHT_DATES_SHEET=<directory>` also saves pictures of it with five rows, one row, a long
 * name, on the empty Tonight and on the loading screen.
 */

test.use({ storageState: { cookies: [], origins: [] } });

const DAY = 24 * 60 * 60 * 1000;
const SHEET = process.env.TONIGHT_DATES_SHEET;
const PHONE = { width: 390, height: 844 };
/** One word wider than the row, then more words than two lines hold. */
const LONG =
  "Llanfairpwllgwyngyllgogerychwyrndrobwllllantysiliogogogoch: the Extraordinarily Long-Winded Adventures";

/** A date on Tonight: a show caught up with more to air, or a film not yet out. */
interface Dated {
  readonly name: string;
  readonly film?: boolean;
  /** Days from today, one episode each. */
  readonly ahead: readonly number[];
}

/** Six titles with dates, so that one is left off; the first airs on three of the days. */
const SIX: readonly Dated[] = [
  { name: "Match of the Day", ahead: [0, 3, 5] },
  { name: "The Graham Norton Show", ahead: [1, 8, 15] },
  { name: "Anora", film: true, ahead: [2] },
  { name: "Frisco King", ahead: [3, 10] },
  { name: "Dexter: Resurrection", ahead: [4] },
  { name: "The Far One", film: true, ahead: [19] },
];

async function seedDated(userId: string, dated: readonly Dated[]) {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });
  const day = (ahead: number) => new Date(Date.now() + ahead * DAY).toISOString().slice(0, 10);
  try {
    for (const { name, film = false, ahead } of dated) {
      const kind = film ? "film" : "show";
      const tmdbId = await drawFreeId(db, () => 10_000_000 + Math.floor(Math.random() * 10_000_000), {
        kind,
        episodeIds: (id) => Array.from({ length: ahead.length + 1 }, (_, at) => id * 100 + at),
      });
      const [title] = await db
        .insert(schema.title)
        .values({
          kind,
          tmdbId,
          name,
          releaseYear: 2024,
          releaseDate: film ? day(ahead[0]) : null,
          posterPath: `/e2e-fixture-${randomUUID()}.jpg`,
          inProduction: !film,
        })
        .returning({ id: schema.title.id });
      const [entry] = await db
        .insert(schema.libraryEntry)
        .values({ userId, titleId: title.id })
        .returning({ id: schema.libraryEntry.id });
      if (film) continue;

      const episodes = await db
        .insert(schema.episode)
        .values(
          [-7, ...ahead].map((offset, at) => ({
            titleId: title.id,
            tmdbEpisodeId: tmdbId * 100 + at,
            seasonNo: 1,
            episodeNo: at + 1,
            name: `Episode ${at + 1}`,
            airDate: day(offset),
          })),
        )
        .returning({ id: schema.episode.id, episodeNo: schema.episode.episodeNo });
      await db.insert(schema.watch).values({
        userId,
        libraryEntryId: entry.id,
        titleId: title.id,
        episodeId: episodes.find((one) => one.episodeNo === 1)!.id,
        watchedAt: new Date(Date.now() - 30 * DAY),
        source: "e2e-fixture",
        sourceKey: randomUUID(),
      });
    }
  } finally {
    await pool.end();
  }
}

/** A new account, signed in: with `lists`, a pick, two rows and a shelf. */
async function signIn(
  context: BrowserContext,
  { lists = true, dated = [] }: { lists?: boolean; dated?: readonly Dated[] } = {},
) {
  const session = await seedFixtureSession();
  if (lists) {
    for (const [at, name] of ["Severance", "The Bear", "Slow Horses"].entries()) {
      await seedShowWithSeason(session.userId, {
        name,
        episodes: 6,
        watched: [1],
        watchedAt: new Date(Date.now() - (at + 1) * DAY),
      });
    }
    for (const name of ["Chernobyl", "Dark"]) {
      await seedShowWithSeason(session.userId, { name, episodes: 3, watched: [] });
    }
  }
  await seedDated(session.userId, dated);
  await context.clearCookies();
  await context.addCookies(toStorageState(session).cookies as never);
  return session;
}

/** Posters drawn from a made-up file, a colour each, so a picture has something to show. */
async function posters(page: Page) {
  await page.route("https://image.tmdb.org/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const hue = [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 360;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${hue} 60% 45%)"/><circle cx="100" cy="110" r="60" fill="white"/></svg>`,
    });
  });
}

const comingUp = (page: Page) => page.getByRole("region", { name: "Coming up" });
const keepWatching = (page: Page) => page.getByRole("region", { name: "Keep watching" });
const shelf = (page: Page) => page.getByRole("region", { name: "Start something new" });
const card = (page: Page) => page.locator("[data-featured]").filter({ visible: true });

const box = async (target: Locator) => (await target.boundingBox())!;

/** The shelf as far as it is drawn: its track keeps empty room under the posters, for a ring
 *  and a shadow, which what follows it stands in. */
async function shelfDrawn(page: Page) {
  const all = await box(shelf(page));
  const posters = await box(shelf(page).getByRole("listitem").first());
  return { ...all, height: posters.y + posters.height - all.y };
}

const sideways = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** The rows still rising are drawn below their places. */
const settled = (page: Page) =>
  page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((one) => one.effect?.getTiming().iterations !== Infinity)
        .map((one) => one.finished.catch(() => null)),
    ),
  );

test("on a phone it is after the last list, five dates, and All dates goes to the screen", async ({
  page,
  context,
}) => {
  await signIn(context, { dated: SIX });
  await page.setViewportSize(PHONE);
  await page.goto("/up-next");
  await expect(comingUp(page).getByRole("listitem")).toHaveCount(5);
  await expect(comingUp(page)).not.toContainText("The Far One");
  await settled(page);

  // The setup: the lists are there to be after. The show airing today is in one of them too,
  // which is meant: it can be watched tonight, and it has a date.
  await expect(keepWatching(page).getByRole("listitem")).toHaveCount(3);
  await expect(keepWatching(page)).toContainText("Match of the Day");
  await expect(comingUp(page)).toContainText("Match of the Day");
  await expect(shelf(page).getByRole("listitem")).toHaveCount(2);
  const last = await shelfDrawn(page);
  const dates = await box(comingUp(page));
  expect(dates.y).toBeGreaterThanOrEqual(last.y + last.height);
  expect(await sideways(page)).toBe(0);

  await comingUp(page).getByRole("link", { name: "All dates" }).click();
  await expect(page).toHaveURL(/\/coming-up$/);
});

for (const width of [1024, 1280, 1360]) {
  test(`at ${width} it stands ${width < 1280 ? "under the lists" : "beside the pick"}, and nothing overlaps or scrolls sideways`, async ({
    page,
    context,
  }) => {
    await signIn(context, { dated: SIX });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/up-next");
    await expect(comingUp(page).getByRole("listitem")).toHaveCount(5);
    await settled(page);

    const boxes = [
      await box(card(page)),
      await box(keepWatching(page)),
      await shelfDrawn(page),
      await box(comingUp(page)),
    ];
    const [pick, , last, dates] = boxes;
    if (width < 1280) {
      expect(dates.y).toBeGreaterThanOrEqual(last.y + last.height);
    } else {
      expect(dates.x).toBeGreaterThanOrEqual(pick.x + pick.width);
      expect(dates.y).toBeLessThan(pick.y + pick.height);
    }
    for (const [at, one] of boxes.entries()) {
      for (const other of boxes.slice(at + 1)) {
        const overlap =
          one.x < other.x + other.width &&
          other.x < one.x + one.width &&
          one.y < other.y + other.height &&
          other.y < one.y + one.height;
        expect(overlap, JSON.stringify([one, other])).toBe(false);
      }
    }
    expect(await sideways(page)).toBe(0);
  });
}

for (const size of [PHONE, { width: 1280, height: 900 }]) {
  test(`All dates and each row are reached by keyboard after everything else, at ${size.width}`, async ({
    page,
    context,
  }) => {
    await signIn(context, { dated: SIX });
    await page.setViewportSize(size);
    await page.goto("/up-next");
    await expect(comingUp(page).getByRole("listitem")).toHaveCount(5);

    /* Every stop inside the page, in the order Tab meets them. */
    const stops: { dates: boolean; words: string }[] = [];
    for (let press = 0; press < 80; press += 1) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => {
        const at = document.activeElement;
        if (at === null || at.closest("main") === null) return null;
        return {
          dates: at.closest('[aria-labelledby="tonight-coming-up-title"]') !== null,
          words: (at.getAttribute("aria-label") ?? at.textContent ?? "").trim(),
        };
      });
      if (stop === null) {
        if (stops.length > 0) break;
        continue;
      }
      stops.push(stop);
    }

    const all = stops.map((stop) => stop.words);
    const dates = stops.slice(-6);
    expect(dates.map((stop) => stop.dates), all.join("\n")).toEqual(Array(6).fill(true));
    expect(dates[0].words).toBe("All dates");
    for (const [at, name] of ["Match of the Day", "The Graham Norton Show", "Anora"].entries()) {
      expect(dates[at + 1].words).toContain(name);
    }
    // The setup: the walk went through the pick, the rows and the shelf first.
    const before = stops.slice(0, -6);
    expect(before.every((stop) => !stop.dates)).toBe(true);
    for (const name of ["Severance", "The Bear", "Dark"]) {
      expect(before.some((stop) => stop.words.includes(name)), all.join("\n")).toBe(true);
    }

    // And a row is pressed by key, to its title.
    await comingUp(page).getByRole("link", { name: /Anora/ }).press("Enter");
    await expect(page).toHaveURL(/\/titles\//);
    await expect(page.getByRole("heading", { level: 1, name: "Anora" })).toBeVisible();
  });
}

test("a long name's words stay inside the column", async ({ page, context }) => {
  await signIn(context, {
    dated: [{ name: LONG, ahead: [1, 1, 8] }],
  });
  for (const size of [PHONE, { width: 1280, height: 900 }]) {
    await page.setViewportSize(size);
    await page.goto("/up-next");
    const row = comingUp(page).getByRole("listitem");
    await expect(row).toContainText("Then 1 more this season");
    await settled(page);

    const column = await box(comingUp(page));
    const spills = await row.locator("p").evaluateAll((lines) =>
      lines.map((line) => ({
        over: line.scrollWidth - line.clientWidth,
        right: line.getBoundingClientRect().right,
      })),
    );
    expect(spills).toHaveLength(3);
    for (const line of spills) {
      expect(line.over).toBeLessThanOrEqual(0);
      expect(line.right).toBeLessThanOrEqual(column.x + column.width);
    }
    expect(await sideways(page)).toBe(0);
  }
});

test("dates that arrive with a mark's render move nothing beside them", async ({
  page,
  context,
}) => {
  const session = await signIn(context);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/up-next");
  const heading = keepWatching(page).getByRole("heading", { name: "Keep watching" });
  await expect(heading).toBeVisible();
  await settled(page);
  // The setup: there are no dates yet.
  await expect(comingUp(page)).toHaveCount(0);
  const before = { heading: await box(heading), card: await box(card(page)) };

  await seedDated(session.userId, [{ name: "Anora", film: true, ahead: [2] }]);
  const row = keepWatching(page).getByRole("listitem").first();
  await row.getByRole("button", { name: /^Mark / }).click();
  // The setup: the row holds, and the mark's render is what brings the dates.
  await expect(row.locator(".tick-draw")).toHaveCount(1);

  await expect(comingUp(page)).toContainText("Anora", { timeout: 30_000 });
  await settled(page);
  expect(await box(heading)).toEqual(before.heading);
  expect(await box(card(page))).toEqual(before.card);
});

test("the empty Tonight shows its dates beside its sentence, and under it on a phone", async ({
  page,
  context,
}) => {
  await signIn(context, { lists: false, dated: [{ name: "Anora", film: true, ahead: [2] }] });
  const sentence = page.getByRole("heading", { name: "Nothing queued for tonight" });

  for (const [size, beside] of [
    [PHONE, false],
    [{ width: 1280, height: 900 }, true],
  ] as const) {
    await page.setViewportSize(size);
    await page.goto("/up-next");
    await expect(comingUp(page).getByRole("listitem")).toHaveCount(1);
    await settled(page);
    const words = await box(sentence);
    const dates = await box(comingUp(page));
    if (beside) expect(dates.x).toBeGreaterThanOrEqual(words.x + words.width);
    else expect(dates.y).toBeGreaterThanOrEqual(words.y + words.height);
    expect(await sideways(page)).toBe(0);
  }
});

const PICTURES: readonly [string, Parameters<typeof signIn>[1]][] = [
  ["five", { dated: SIX }],
  ["one", { dated: [{ name: "Anora", film: true, ahead: [2] }] }],
  [
    "long",
    { dated: [{ name: LONG, ahead: [1, 1, 8] }, { name: "Anora", film: true, ahead: [2] }] },
  ],
  // Nothing has aired that isn't watched: the first of the six airs today.
  ["empty", { lists: false, dated: SIX.slice(1, 3) }],
];

test("pictures of Coming up on Tonight", async ({ page, context }) => {
  test.skip(SHEET === undefined, "TONIGHT_DATES_SHEET is not set");
  test.setTimeout(240_000);
  mkdirSync(SHEET!, { recursive: true });
  await posters(page);
  const sizes = [
    PHONE,
    { width: 1280, height: 900 },
    { width: 1360, height: 900 },
  ];
  const save = (state: string, width: number, scheme: string) =>
    page.screenshot({
      path: path.join(SHEET!, `${state}-${width}-${scheme}.png`),
      animations: "disabled",
    });

  for (const [state, account] of PICTURES) {
    await signIn(context, account);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const size of sizes) {
        await page.setViewportSize(size);
        await page.goto("/up-next");
        await expect(comingUp(page)).toBeVisible();
        const nothing = page.getByRole("heading", { name: "Nothing queued for tonight" });
        await expect(nothing).toHaveCount(state === "empty" ? 1 : 0);
        await page.waitForLoadState("networkidle");
        await settled(page);
        // A phone's dates are at the foot.
        if (size.width === 390) await page.evaluate(() => window.scrollTo(0, 1e6));
        await save(state, size.width, scheme);
      }
    }
  }

  /* The loading screen: the way to Tonight with its read held. */
  await signIn(context, { dated: SIX });
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/up-next**", async (route) => {
    const headers = route.request().headers();
    if (headers["rsc"] === "1" && !headers["next-router-prefetch"]) await answered;
    await route.continue();
  });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const size of sizes) {
      await page.setViewportSize(size);
      await page.goto("/library");
      await page.waitForLoadState("networkidle");
      await page.locator('a[href="/up-next"]').filter({ visible: true }).first().click();
      await expect(page.locator('main [role="status"]')).toHaveCSS("opacity", "1");
      await settled(page);
      if (size.width === 390) await page.evaluate(() => window.scrollTo(0, 1e6));
      await save("loading", size.width, scheme);
    }
  }
  answer();
});
