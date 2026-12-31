import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page, type Route } from "@playwright/test";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { test } from "./support/fake-title";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { settled } from "./support/view-transition";

/**
 * Issue #709 in a real browser: the title page's one place for the poster, and its order.
 *
 * The poster hangs from the top of the head row, so the loading screen and the page draw it in
 * the same place however long the name is. Each title is opened from a list, its read held, and
 * the poster measured on the loading screen and then on the page.
 */

let userId: string;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  userId = session.userId;

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "title-place-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "title-place-session.json") });
test.describe.configure({ timeout: 180_000 });

/** A limit that only stops a hang. */
const PATIENCE = { timeout: 30_000 };

interface Placed {
  readonly name: string;
  /** Where its row on the list leads. */
  readonly href: string;
  /** How many lines its name wraps to, uncut. */
  readonly lines: number;
}

/**
 * A film for each name, on one list. In the library they are dropped, which is the state that
 * takes the most room; the rest are mirrored and not added, so their pages have no state.
 */
async function seedList(
  names: readonly { name: string; lines: number; owned: boolean }[],
): Promise<{ listId: string; titles: Placed[] }> {
  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    const [list] = await db
      .insert(schema.list)
      .values({ userId, name: `Places ${randomUUID()}` })
      .returning({ id: schema.list.id });

    const titles: Placed[] = [];
    for (const [position, { name, lines, owned }] of names.entries()) {
      const tmdbId = Math.floor(Math.random() * 200_000_000);
      const [row] = await db
        .insert(schema.title)
        .values({
          kind: "film",
          tmdbId,
          name,
          releaseYear: 2020,
          releaseDate: "2020-01-01",
          posterPath: `/e2e-fixture-${randomUUID()}.jpg`,
        })
        .returning({ id: schema.title.id });
      await db
        .insert(schema.listMembership)
        .values({ listId: list!.id, titleId: row!.id, userId, position });

      let href = `/catalogue/film/${tmdbId}`;
      if (owned) {
        const [entry] = await db
          .insert(schema.libraryEntry)
          .values({ userId, titleId: row!.id, abandonedAt: new Date() })
          .returning({ id: schema.libraryEntry.id });
        href = `/titles/${entry!.id}`;
      }
      titles.push({ name, href, lines });
    }
    return { listId: list!.id, titles };
  } finally {
    await pool.end();
  }
}

/** Holds the answer to every navigation into a title until `answer`; a link's fetch of the
 *  loading screen is let through. */
async function holdTitles(page: Page) {
  const held: Route[] = [];
  let open = false;
  const handler = async (route: Route) => {
    const headers = route.request().headers();
    const navigation =
      headers["rsc"] === "1" &&
      !headers["next-router-prefetch"] &&
      !headers["next-router-segment-prefetch"];
    if (!navigation || open) return route.fallback();
    held.push(route);
  };
  await page.route(/\/(titles|catalogue)\//, handler);
  return {
    asked: () => expect.poll(() => held.length, PATIENCE).toBeGreaterThan(0),
    async answer() {
      open = true;
      await Promise.all(held.splice(0).map((route) => route.continue().catch(() => {})));
      await page.unroute(/\/(titles|catalogue)\//, handler);
    },
  };
}

/** The title's poster as drawn: the picture, or the block the loading screen holds for it. */
const posterOf = (page: Page): Locator =>
  page.locator('main :is(.poster, .pending-bar[class*="aspect-"])').first();

/**
 * The names that wrap to 1, 2 and 3 lines, and one that is cut: each word takes more than half
 * the column, so it has a line to itself.
 *
 * Below `lg:` a name's size depends on the name (issue #719), from 1.625rem up to Title size,
 * so the word is more than half the column at 1.625rem and still fits it at Title size or
 * shrinks to. A name of 26 characters or fewer is at least that size, one over 26 exactly it.
 */
async function namesFor(page: Page, column: Locator): Promise<{ name: string; lines: number }[]> {
  const word = await column.evaluate((h1) => {
    const style = getComputedStyle(h1);
    const context = document.createElement("canvas").getContext("2d")!;
    const wide = matchMedia("(min-width: 64rem)").matches;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    context.font = `${style.fontWeight} ${wide ? style.fontSize : `${1.625 * rem}px`} ${style.fontFamily}`;
    let letters = "M";
    if (wide) {
      while (context.measureText(`${letters}M`).width <= h1.clientWidth * 0.85) letters += "M";
    } else {
      while (context.measureText(letters).width <= h1.clientWidth * 0.52) letters += "M";
    }
    return letters;
  });
  return [1, 2, 3, 5].map((lines) => ({
    name: Array.from({ length: lines }, () => word).join(" "),
    lines,
  }));
}

for (const { width, height, font } of [
  { width: 360, height: 780, font: 16 },
  { width: 390, height: 844, font: 16 },
  { width: 720, height: 900, font: 16 },
  { width: 1024, height: 800, font: 16 },
  { width: 1360, height: 900, font: 16 },
  /* A browser font set larger: the words are then taller than the poster's reach, which is
     what a poster hung from anything but the top of the row would follow. */
  { width: 390, height: 844, font: 26 },
]) {
  test(`the poster has one place on the loading screen and the page, ${width} wide, ${font}px font`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    if (font !== 16) {
      const devtools = await page.context().newCDPSession(page);
      await devtools.send("Page.enable");
      await devtools.send("Page.setFontSizes", { fontSizes: { standard: font, fixed: font } });
    }
    const cap = width < 1024 ? 3 : 2;

    const probe = await seedList([{ name: "Probe", lines: 1, owned: false }]);
    await page.goto(probe.titles[0]!.href);
    const heading = page.locator("main h1");
    await expect(heading).toHaveCount(1, PATIENCE);
    expect(
      await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize)),
    ).toBe(font);
    const names = await namesFor(page, heading);
    const { listId, titles } = await seedList(
      names.flatMap((one) => [
        { ...one, owned: true },
        { ...one, owned: false },
      ]),
    );

    const places: string[] = [];
    let outgrown = false;
    for (const title of titles) {
      const what = `${title.lines} lines, ${title.href.startsWith("/titles/") ? "with" : "without"} a state`;
      await page.goto(`/lists/${listId}`);
      const link = page.locator(`main a[href="${title.href}"]`).first();
      await link.scrollIntoViewIfNeeded();
      await page.waitForLoadState("networkidle");
      const titlesHeld = await holdTitles(page);
      await link.click();
      await titlesHeld.asked();
      await expect(page.locator("main [role=status]", { hasText: "Reading" })).toBeAttached(PATIENCE);
      await settled(page, { loading: true });
      await expect(page.locator("main h1")).toHaveCount(0);
      const loading = (await posterOf(page).boundingBox())!;

      await titlesHeld.answer();
      await expect(page.locator("main h1", { hasText: title.name })).toBeVisible(PATIENCE);
      await settled(page);
      const drawn = (await posterOf(page).boundingBox())!;

      /* The page is the shape the case names. */
      const shown = await page.locator("main h1").evaluate((h1) => ({
        lines: Math.round(h1.clientHeight / parseFloat(getComputedStyle(h1).lineHeight)),
        cut: h1.scrollHeight > h1.clientHeight + 4,
      }));
      expect(shown, what).toEqual({
        lines: Math.min(title.lines, cap),
        cut: title.lines > cap,
      });
      /* The words reach below the poster's foot: their box is taller than the row would be. */
      const foot = (await page.locator("main h1").locator("xpath=../..").boundingBox())!;
      if (foot.y + foot.height > drawn.y + drawn.height + 4) outgrown = true;

      for (const side of ["x", "y", "width", "height"] as const) {
        if (Math.abs(loading[side] - drawn[side]) > 1) {
          places.push(`${what}: ${side} ${loading[side]} loading, ${drawn[side]} on the page`);
        }
      }
    }
    expect(places).toEqual([]);
    if (font !== 16) expect(outgrown).toBe(true);
  });
}

/** Where each part of the page is, by the order it is named in, and whether the DOM agrees. */
async function inOrder(page: Page, parts: readonly Locator[]): Promise<void> {
  const handles = await Promise.all(
    parts.map(async (part) => {
      await expect(part).toBeVisible(PATIENCE);
      return (await part.elementHandle())!;
    }),
  );
  for (let at = 1; at < handles.length; at += 1) {
    const follows = await handles[at - 1]!.evaluate(
      (first, next) => !!(first.compareDocumentPosition(next as Node) & Node.DOCUMENT_POSITION_FOLLOWING),
      handles[at]!,
    );
    expect(follows, `part ${at} follows part ${at - 1} in the DOM`).toBe(true);
    const above = (await handles[at - 1]!.boundingBox())!;
    const below = (await handles[at]!.boundingBox())!;
    expect(below.y, `part ${at} is under part ${at - 1}`).toBeGreaterThanOrEqual(
      above.y + above.height - 1,
    );
  }
}

/** The region of each stop, pressing Tab from the back button to the end of the page. */
async function tabRegions(page: Page): Promise<string[]> {
  await page.getByRole("link", { name: /^Back to/ }).focus();
  const regions: string[] = [];
  for (let press = 0; press < 60; press += 1) {
    await page.keyboard.press("Tab");
    const region = await page.evaluate(() => {
      const at = document.activeElement;
      if (at === null || at.closest("main") === null) return null;
      if (at.closest("#episodes, [aria-labelledby=episodes-h]")) return "episodes";
      /* What is outside the head section: the cast. */
      if (!at.closest("main section")?.querySelector("h1")) return "other";
      const heading = at.closest("main div:has(> h2)")?.querySelector("h2")?.textContent;
      if (heading === "Where to watch") return "where";
      if (heading === "Synopsis") return "synopsis";
      if (at.matches('button[aria-haspopup="menu"]')) return "state";
      return "buttons";
    });
    if (region === null) break;
    if (regions.at(-1) !== region) regions.push(region);
  }
  return regions;
}

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1360, height: 900 },
]) {
  test(`the page reads in the spec's order, ${width} wide`, async ({ page, tmdb }) => {
    await page.setViewportSize({ width, height });
    /* Each failed read leaves a *Try again*, so Tab stops in where to watch, the synopsis and
       the cast. */
    const { tmdbId } = tmdb({ details: "fails", credits: "fails", providers: "fails" });
    const show: SeededTitle = await seedShowWithSeason(userId, {
      episodes: 3,
      watched: [1],
      tmdbId,
    });
    await page.goto(`/titles/${show.libraryEntryId}`);
    /* While the page streams in, a hidden copy of it is in the document too. */
    await expect(page.locator("main h1")).toHaveCount(1, PATIENCE);
    await settled(page);

    const synopsis = page.getByRole("heading", { name: "Synopsis" });
    const where = page.getByRole("heading", { name: "Where to watch" });
    const cast = page.getByRole("heading", { name: "Cast & crew" });
    await expect(cast).toBeVisible(PATIENCE);
    const head = [
      page.locator("main h1"),
      page.getByText(/^Series · /),
      page.getByRole("main").getByRole("button", { name: "Watching", exact: true }),
      page.getByRole("button").filter({ hasText: "Mark S1 E2 watched" }),
      where,
      page.getByText("1 of 3 in season 1, 2 episodes left in all"),
    ];
    /* The synopsis's heading is for a screen reader alone, so its section stands for it. */
    const synopsisSection = synopsis.locator("xpath=..");
    await inOrder(page, [...head, synopsisSection, page.getByRole("button", { name: /^Season 1\s*, 1 of 3 watched$/ })]);

    const episodes = (await page.locator("#episodes").boundingBox())!;
    const castBox = (await cast.boundingBox())!;
    if (width >= 1024) {
      /* Beside the episodes, level with their head. */
      expect(castBox.x).toBeGreaterThanOrEqual(episodes.x + episodes.width);
      expect(castBox.y).toBeLessThan(episodes.y + 100);
      /* Everything under the poster lines up with its left edge. */
      const poster = (await posterOf(page).boundingBox())!;
      for (const part of [head[3]!, where, synopsisSection, page.locator("#episodes")]) {
        expect(Math.abs((await part.boundingBox())!.x - poster.x)).toBeLessThanOrEqual(1);
      }
    } else {
      expect(castBox.y).toBeGreaterThanOrEqual(episodes.y + episodes.height - 1);
    }

    const regions = await tabRegions(page);
    const order = ["state", "buttons", "where", "synopsis", "episodes", "other"];
    expect(regions[0]).toBe("state");
    expect(regions.length).toBeGreaterThan(1);
    expect(regions).toContain("where");
    expect(regions, "Tab follows the order").toEqual(
      [...regions].sort((a, b) => order.indexOf(a) - order.indexOf(b)),
    );
  });

  test(`a title you haven't added reads in the same order, ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { titles } = await seedList([{ name: "Not yet added", lines: 1, owned: false }]);
    await page.goto(titles[0]!.href);
    await expect(page.locator("main h1")).toHaveCount(1, PATIENCE);
    await settled(page);

    const where = page.getByRole("heading", { name: "Where to watch" });
    const synopsisSection = page.getByRole("heading", { name: "Synopsis" }).locator("xpath=..");
    const add = page.getByRole("button", { name: /^Add Not yet added to your library/ });
    await inOrder(page, [
      page.locator("main h1"),
      page.getByText(/^Film · /),
      add,
      where,
      synopsisSection,
      page.getByRole("heading", { name: "Cast & crew" }),
    ]);
  });
}
