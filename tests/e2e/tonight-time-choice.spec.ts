import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { devices, expect, webkit, type BrowserContext, type Page, type Route } from "@playwright/test";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { test } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";

/**
 * *How long have you got?*, issue #771 (spec #722 §4): what each choice shows, a choice made
 * during a hold, a card tossed and a row closed because the next episode is too long, what
 * stands in the card's place when nothing fits, the keyboard, the memory and the loading screen.
 *
 * `TIME_SHEET=<directory>` also saves pictures of each choice.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/** `HOLD_MS`, `up-next-card.tsx`. */
const HOLD_MS = 1_200;
const DAY = 24 * 60 * 60 * 1000;
const SHEET = process.env.TIME_SHEET;

/** Each episode's length, by its number. The first of a watched show is watched. */
async function show(userId: string, name: string, days: number, lengths: readonly number[], watched = [1]) {
  const seeded = await seedShowWithSeason(userId, {
    name,
    episodes: lengths.length,
    watched,
    watchedAt: new Date(Date.now() - days * DAY),
    inProduction: false,
  });
  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, seeded.libraryEntryId));
    for (const [at, runtimeMins] of lengths.entries()) {
      await db
        .update(schema.episode)
        .set({ runtimeMins })
        .where(and(eq(schema.episode.titleId, entry!.titleId), eq(schema.episode.episodeNo, at + 1)));
    }
  } finally {
    await pool.end();
  }
  return seeded;
}

/**
 * `long` leads: its next episode is 30 minutes and the one after it 90. `short` (25), `falls`
 * (45, then 90) and `half` (33) follow. A show not started (50) and a film wait.
 */
async function signIn(context: BrowserContext, films = 1) {
  const session = await seedFixtureSession();
  const unique = Math.random().toString(36).slice(2, 7);
  const long = await show(session.userId, `Long ${unique}`, 1, [30, 30, 90]);
  const short = await show(session.userId, `Short ${unique}`, 2, [25, 25, 25, 25]);
  const falls = await show(session.userId, `Falls ${unique}`, 3, [45, 45, 90]);
  const half = await show(session.userId, `Half ${unique}`, 4, [33, 33, 33]);
  const fresh = await show(session.userId, `Fresh ${unique}`, 5, [50, 50], []);
  const film = films === 0 ? null : await seedFilm(session.userId);
  await context.addCookies(toStorageState(session).cookies as never);
  return { userId: session.userId, long, short, falls, half, fresh, film: film! };
}

async function pictures(page: Page) {
  await page.route("https://image.tmdb.org/**", (route) => {
    const url = route.request().url();
    const hue = [...url].reduce((sum, one) => sum + one.charCodeAt(0), 0) % 360;
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${hue} 45% 40%)"/></svg>`,
    });
  });
}

const group = (page: Page) => page.getByRole("group", { name: "How long have you got?" });
const choice = (page: Page, name: string) => group(page).getByRole("button", { name, exact: true });
const card = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const cardMark = (page: Page) => card(page).getByRole("button", { name: /^Mark / });
const said = (page: Page) => page.locator("[data-pick-change]");
const nothing = (page: Page) => page.locator("[data-nothing-fits]");
const showAny = (page: Page) => page.getByRole("button", { name: "Show any length" });
const keepWatching = (page: Page) => page.getByRole("region", { name: "Keep watching" });
const rowOf = (page: Page, one: SeededTitle) =>
  keepWatching(page).locator("li", { hasText: one.titleName });
const shelf = (page: Page) => page.getByRole("region", { name: /^(Start something new|More films)$/ });

const isWrite = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/** Every write waits here until the test answers it. */
async function holdWrites(page: Page) {
  const held: Route[] = [];
  await page.route("**/*", (route) => (isWrite(route) ? void held.push(route) : route.fallback()));
  return held;
}

async function stopClock(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

/** Counts the posters that fly and the cards that are tossed, from here on. */
async function watchMovement(page: Page) {
  await page.evaluate(() => {
    const seen = ((window as unknown as { seen: Record<string, number> }).seen = {
      flights: 0,
      tosses: 0,
    });
    new MutationObserver((changes) => {
      for (const node of changes.flatMap((change) => [...change.addedNodes])) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(".poster-flight")) seen.flights += 1;
        if (node.matches("[data-tossed]")) seen.tosses += 1;
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { seen: { flights: number; tosses: number } }).seen);
}

test("each choice shows what it takes, by keyboard too, and says the new pick once", async ({
  page,
  context,
}) => {
  const titles = await signIn(context);
  await pictures(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/up-next");

  await expect(choice(page, "Any length")).toHaveAttribute("aria-pressed", "true");
  await expect(card(page)).toContainText(titles.long.titleName);
  await expect(shelf(page).getByRole("listitem")).toHaveCount(2);
  await expect(said(page)).toHaveText("");

  /* A choice on a scrolled page moves it nowhere. */
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => window.scrollTo({ top: 40, behavior: "instant" }));
  const scrollY = () => page.evaluate(() => window.scrollY);
  await expect.poll(scrollY).toBe(40);
  await choice(page, "An hour").focus();
  await page.keyboard.press("Enter");
  await expect(choice(page, "An hour")).toHaveAttribute("aria-pressed", "true");
  expect(await scrollY()).toBe(40);
  await choice(page, "Any length").focus();
  await page.keyboard.press("Enter");
  expect(await scrollY()).toBe(40);

  /* By keyboard: Tab reaches each, Enter and Space pick, and focus stays. */
  await choice(page, "Any length").focus();
  await page.keyboard.press("Tab");
  await expect(choice(page, "Half an hour")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(choice(page, "Half an hour")).toHaveAttribute("aria-pressed", "true");
  await expect(choice(page, "Any length")).toHaveAttribute("aria-pressed", "false");
  await expect(choice(page, "Half an hour")).toBeFocused();
  await expect(card(page)).toContainText(titles.long.titleName);
  await expect(rowOf(page, titles.short)).toBeVisible();
  await expect(rowOf(page, titles.half)).toBeVisible();
  await expect(rowOf(page, titles.falls)).toHaveCount(0);
  await expect(shelf(page)).toHaveCount(0);
  /* The pick is the same, so nothing is said. */
  await expect(said(page)).toHaveText("");

  await page.keyboard.press("Tab");
  await page.keyboard.press("Space");
  await expect(choice(page, "An hour")).toBeFocused();
  await expect(rowOf(page, titles.falls)).toBeVisible();
  await expect(shelf(page).getByRole("listitem")).toHaveCount(1);
  await expect(shelf(page)).toContainText(titles.fresh.titleName);
  await expect(shelf(page)).not.toContainText(titles.film.titleName);

  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(card(page)).toContainText(titles.film.titleName);
  await expect(card(page)).toContainText("Ready to watch");
  await expect(keepWatching(page)).toHaveCount(0);
  await expect(said(page)).toHaveText(titles.film.titleName);
  await expect(choice(page, "A film")).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(said(page)).toHaveText(`${titles.long.titleName}, S1 E2`);
});

test("under A film the shelf is More films, and with none it says so", async ({ page, context }) => {
  const titles = await signIn(context);
  const second = await seedFilm((await userOf(titles.long)).userId);
  await pictures(page);
  await page.goto("/up-next");
  await choice(page, "A film").click();

  await expect(page.getByRole("region", { name: "More films" }).getByRole("listitem")).toHaveCount(1);
  await expect(page.getByRole("region", { name: "Start something new" })).toHaveCount(0);
  await expect(page.locator("main")).toContainText(second.titleName);
  await expect(page.locator("main")).not.toContainText(titles.fresh.titleName);
});

async function userOf({ libraryEntryId }: SeededTitle) {
  const pool = createPool(requireDatabaseUrl());
  try {
    const [entry] = await drizzle(pool, { schema })
      .select({ userId: schema.libraryEntry.userId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, libraryEntryId));
    return entry!;
  } finally {
    await pool.end();
  }
}

for (const [ending, lands] of [["lands", true], ["is lost", false]] as const) {
  test(`a choice waits for the card's hold, and a save that ${ending}`, async ({ page, context }) => {
    const titles = await signIn(context);
    await pictures(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const writes = await holdWrites(page);
    await page.clock.install();
    await page.goto("/up-next");
    await stopClock(page);
    await choice(page, "Half an hour").click();
    const movement = await watchMovement(page);

    await cardMark(page).focus();
    await page.keyboard.press("Enter");
    await expect(card(page).locator("[data-held-tick]")).toBeFocused();
    await expect.poll(() => writes.length).toBe(1);

    /* Two choices during the hold, by mouse: neither takes the held card away. */
    await choice(page, "A film").click();
    await expect(choice(page, "A film")).toHaveAttribute("aria-pressed", "true");
    await expect(card(page)).toContainText(titles.long.titleName);
    await expect(card(page).locator("[data-held-tick]")).toBeVisible();
    await choice(page, "Half an hour").click();
    await expect(card(page).locator("[data-held-tick]")).toBeVisible();
    await expect(rowOf(page, titles.short)).toBeVisible();

    if (lands) {
      /* The next episode is 90 minutes: the card goes once the hold is over, not before. */
      await writes[0].continue();
      await expect(card(page)).toContainText(titles.long.titleName);
    } else {
      /* A lost save: the episode is 30 minutes again, and the card stays. */
      await writes[0].abort();
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await expect(card(page).locator("[data-held-tick]")).toHaveCount(0);
    }
    await page.clock.runFor(HOLD_MS * 2);

    if (lands) {
      await expect(card(page)).toContainText(titles.short.titleName);
      await expect(page.locator("main")).not.toContainText(titles.long.titleName + " ");
      expect(await movement()).toEqual({ flights: 0, tosses: 1 });
      await expect(said(page)).toHaveText(`${titles.short.titleName}, S1 E2`);
    } else {
      await expect(card(page)).toContainText(titles.long.titleName);
      await expect(card(page)).toContainText("S1 E2");
      expect(await movement()).toEqual({ flights: 0, tosses: 0 });
    }
  });
}

for (const motion of ["no-preference", "reduce"] as const) {
  test(`a card moved past the choice hands its focus to the next pick, motion ${motion}`, async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ reducedMotion: motion });
  const titles = await signIn(context);
  await pictures(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await choice(page, "Half an hour").click();
  const movement = await watchMovement(page);

  await cardMark(page).focus();
  await page.keyboard.press("Enter");
  await page.clock.resume();

  await expect(card(page)).toContainText(titles.short.titleName);
  await expect(cardMark(page)).toBeFocused();
  expect(await movement()).toEqual({ flights: 0, tosses: motion === "reduce" ? 0 : 1 });
});
}

test("a row whose next episode is too long closes, with no flight and no finish line", async ({
  page,
  context,
}) => {
  const titles = await signIn(context);
  await pictures(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await choice(page, "An hour").click();
  await expect(rowOf(page, titles.falls)).toBeVisible();
  const movement = await watchMovement(page);

  await rowOf(page, titles.falls).getByRole("button", { name: /^Mark / }).focus();
  await page.keyboard.press("Enter");
  await expect(rowOf(page, titles.falls).locator('[role="img"][data-row-action]')).toBeFocused();
  await expect(rowOf(page, titles.falls)).not.toContainText(/finished|complete/i);
  await page.clock.resume();

  await expect(rowOf(page, titles.falls)).toHaveCount(0);
  await expect(rowOf(page, titles.half).getByRole("button", { name: /^Mark / })).toBeFocused();
  await expect(card(page)).toContainText(titles.long.titleName);
  expect(await movement()).toEqual({ flights: 0, tosses: 0 });
});

test("a row the choice has taken takes no press while it fades out", async ({ page, context }) => {
  const titles = await signIn(context);
  await pictures(page);
  const writes = await holdWrites(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await expect(rowOf(page, titles.falls)).toBeVisible();

  /* The clock is stopped, so the row stays on its way out. */
  await choice(page, "Half an hour").click();
  const closing = page.locator("li[data-closing]", { hasText: titles.falls.titleName });
  await expect(closing).toHaveCount(1);
  await closing.getByRole("button", { name: /^Mark / }).press("Enter");

  /* A press on a row that stays, sent after it: its write is the only one. */
  await rowOf(page, titles.short).getByRole("button", { name: /^Mark / }).press("Enter");
  await expect.poll(() => writes.length).toBeGreaterThan(0);
  await expect(closing.locator('[role="img"][data-row-action]')).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0]!.request().postData()).toContain(titles.short.libraryEntryId);
});

test("when nothing fits it says so, and Show any length hands the keyboard to the pick", async ({
  page,
  context,
}) => {
  const session = await seedFixtureSession();
  const only = await show(session.userId, "Only Long One", 1, [40, 40, 90]);
  await context.addCookies(toStorageState(session).cookies as never);
  await pictures(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);

  await choice(page, "Half an hour").click();
  await expect(card(page)).toHaveCount(0);
  await expect(nothing(page)).toContainText("Nothing that short is ready");
  await expect(nothing(page)).toContainText("Pick a longer time to see what else there is.");
  await expect(said(page)).toHaveText("Nothing that short is ready");

  await choice(page, "A film").click();
  await expect(nothing(page)).toContainText("No films to watch");
  await expect(nothing(page)).toContainText("Films you add show up here once they're out.");

  await showAny(page).focus();
  await page.keyboard.press("Enter");
  await expect(choice(page, "Any length")).toHaveAttribute("aria-pressed", "true");
  await expect(cardMark(page)).toBeFocused();

  /* A card tossed with nothing to follow it leaves the keyboard on *Show any length*. */
  await choice(page, "An hour").click();
  const movement = await watchMovement(page);
  await cardMark(page).focus();
  await page.keyboard.press("Enter");
  await page.clock.resume();
  await expect(nothing(page)).toContainText("Nothing that short is ready");
  await expect(showAny(page)).toBeFocused();
  await expect(page.locator("main")).not.toContainText(only.titleName + " —");
  expect(await movement()).toEqual({ flights: 0, tosses: 1 });
});

test("the choice is kept over a title and Back, and gone on a fresh load", async ({
  page,
  context,
}) => {
  await signIn(context);
  await pictures(page);
  await page.setViewportSize({ width: 390, height: 600 });
  await page.goto("/up-next");
  await choice(page, "An hour").click();

  await card(page).getByRole("heading").getByRole("link").click();
  await expect(page).toHaveURL(/\/titles\//);
  await page.getByRole("link", { name: "Back to Tonight" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/up-next$/);
  await expect(choice(page, "An hour")).toHaveAttribute("aria-pressed", "true");
  await expect(said(page)).toHaveText("");

  await page.reload();
  await expect(choice(page, "Any length")).toHaveAttribute("aria-pressed", "true");
});

for (const font of [12, 16, 24]) {
  test(`the four are on one line, scrolling where they don't fit, at a ${font}px font`, async ({
    page,
    context,
  }) => {
    await signIn(context);
    await pictures(page);
    const client = await page.context().newCDPSession(page);
    await client.send("Page.enable");
    await client.send("Page.setFontSizes", { fontSizes: { standard: font, fixed: font } });
    await page.goto("/up-next");
    /* The longest date there is. */
    await page.locator("main h1 + p").filter({ visible: true }).evaluate((date) => {
      date.textContent = "Wednesday 30 September";
    });
    const sides = new Set<boolean>();
    for (const width of [320, 390, 1024, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(choice(page, "A film")).toBeVisible();
      const measured = await group(page).evaluate((track) => {
        const scroller = track.closest("[data-time-choice]")!;
        const tops = [...track.querySelectorAll("button")].map((one) => one.getBoundingClientRect().top);
        const pills = [...track.querySelectorAll("button > span")].map((one) => one.getBoundingClientRect());
        const words = scroller.previousElementSibling!.getBoundingClientRect();
        const heading = document.querySelector("main h1")!;
        const date = heading.nextElementSibling!.getBoundingClientRect();
        const line = document.createRange();
        line.selectNodeContents(heading.nextElementSibling!);
        const header = scroller.parentElement!.parentElement!.getBoundingClientRect();
        return {
          /* From `lg:` the choices are beside the heading. */
          beside: matchMedia("(min-width: 64rem)").matches,
          gaps: pills.slice(1).map((pill, at) => pill.left - pills[at]!.right),
          pillHeights: pills.map((pill) => pill.height),
          radii: [...track.querySelectorAll("button > span")].map((one) =>
            parseFloat(getComputedStyle(one).borderRadius)),
          afterDate: words.left - line.getBoundingClientRect().right,
          wordsBefore: pills[0]!.left - words.right,
          wordsLevel: words.top + words.height / 2 - (pills[0]!.top + pills[0]!.height / 2),
          footLevel: pills[0]!.bottom - date.bottom,
          underDate: words.top - date.bottom,
          underWords: pills[0]!.top - words.bottom,
          spare: header.right - pills.at(-1)!.right,
          lines: new Set(tops.map(Math.round)).size,
          heights: [...track.querySelectorAll("button")].map((one) => one.getBoundingClientRect().height),
          scrolls: scroller.scrollWidth - scroller.clientWidth,
          page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        };
      });
      const where = `${width} wide`;
      expect(measured.lines, where).toBe(1);
      /* At the left end of its scroller the track starts where the card does. */
      await group(page).evaluate((track) => (track.closest("[data-time-choice]")!.scrollLeft = 0));
      if (measured.beside) {
        /* One line: the date, the words, then the choices at the right end, level with the date. */
        expect(measured.afterDate, where).toBeGreaterThanOrEqual(32);
        expect(measured.wordsBefore, where).toBeGreaterThan(0);
        expect(measured.wordsLevel, where).toBeCloseTo(0, 0);
        expect(measured.footLevel, where).toBeCloseTo(0, 0);
        expect(measured.spare, where).toBeCloseTo(0, 0);
      } else {
        const left = async (of: ReturnType<typeof group>) => Math.round((await of.boundingBox())!.x);
        const first = group(page).locator("button > span").first();
        expect(await left(first), where).toBe(await left(card(page)));
        expect(measured.underDate, where).toBeGreaterThan(0);
        expect(measured.underWords, where).toBeGreaterThan(0);
      }
      sides.add(measured.beside);
      /* Four pills, apart, `36px` high inside their targets. */
      expect(measured.gaps, where).toHaveLength(3);
      expect(Math.min(...measured.gaps), where).toBeGreaterThan(4);
      for (const [at, height] of measured.pillHeights.entries()) {
        expect(height, where).toBeCloseTo((36 / 16) * font, 0);
        expect(measured.radii[at], where).toBeGreaterThanOrEqual(height / 2);
      }
      console.log(`${font}px font, ${where}: beside ${measured.beside}, after the date ${measured.afterDate.toFixed(1)}, spare ${measured.spare.toFixed(1)}`);
      expect(Math.min(...measured.heights), where).toBeGreaterThanOrEqual((44 / 16) * font - 0.5);
      expect(measured.page, where).toBe(0);
      if (width >= 390 && font <= 16) expect(measured.scrolls, where).toBe(0);
      if (width === 320 && font === 24) {
        expect(measured.scrolls, where).toBeGreaterThan(0);
        await choice(page, "A film").focus();
        await expect(choice(page, "A film")).toBeInViewport({ ratio: 1 });
      }
    }
    /* The setup: both shapes were seen, but with the largest font, whose `lg:` is past 1280. */
    expect([...sides].sort()).toEqual(font === 24 ? [false] : [false, true]);
  });
}

const NAMES = ["Any length", "Half an hour", "An hour", "A film"];
/** How far a pill's focus ring reaches outside it: its offset and its line. */
const RING = 5;

/** The focused pill's ring against the line that clips it, and where everything else is. */
const ringNow = (page: Page) =>
  page.evaluate((ring) => {
    const button = document.activeElement!;
    const pill = button.querySelector("span")!;
    const line = button.closest("[data-time-choice]")!;
    const view = line.getBoundingClientRect();
    const box = pill.getBoundingClientRect();
    const style = getComputedStyle(pill);
    return {
      name: button.textContent!.trim(),
      ring: [style.outlineStyle, style.outlineWidth, style.outlineOffset].join(" "),
      cutLeft: Math.max(0, Math.round(view.left - (box.left - ring))),
      cutRight: Math.max(0, Math.round(box.right + ring - Math.min(view.right, window.innerWidth))),
    };
  }, RING);

/** Where the page is, and where its heading and card are in the window. */
const around = (page: Page) =>
  page.evaluate(() => [
    window.scrollX,
    window.scrollY,
    ...["main h1", "[data-featured]"].flatMap((one) => {
      const box = document.querySelector(one)!.getBoundingClientRect();
      return [box.left, box.top];
    }),
  ]);

const lineAt = (page: Page) =>
  page.locator("[data-time-choice]").filter({ visible: true }).evaluate((line) => ({
    at: line.scrollLeft,
    most: line.scrollWidth - line.clientWidth,
  }));

for (const engine of ["Chromium", "WebKit"] as const) {
  test(`the keyboard sees each choice's whole ring, and a press scrolls nothing, in ${engine}`, async ({
    browser,
    baseURL,
  }) => {
    test.skip(
      engine === "WebKit" && !existsSync(webkit.executablePath()),
      "WebKit isn't installed here: `npx playwright install webkit` installs it.",
    );
    test.setTimeout(120_000);
    const own = engine === "WebKit" ? await webkit.launch() : browser;
    const context = await own.newContext({
      ...(engine === "WebKit" ? devices["Desktop Safari"] : {}),
      baseURL,
      hasTouch: true,
    });
    await signIn(context);
    const page = await context.newPage();
    await pictures(page);
    /* Safari's Tab passes buttons by; with Option it reaches them. */
    const forward = engine === "WebKit" ? "Alt+Tab" : "Tab";
    const back = `Shift+${forward}`;
    const client = engine === "WebKit" ? null : await context.newCDPSession(page);
    await client?.send("Page.enable");

    /* The width, the browser's font and its motion. WebKit's font can't be set from here. */
    const states = [
      [360, 16, "no-preference"],
      [320, 16, "reduce"],
      ...(client ? ([[360, 24, "no-preference"], [320, 24, "reduce"]] as const) : []),
      [1280, 16, "no-preference"],
    ] as const;

    for (const [width, font, motion] of states) {
      const where = `${width} wide, ${font}px`;
      await client?.send("Page.setFontSizes", { fontSizes: { standard: font, fixed: font } });
      await page.emulateMedia({ reducedMotion: motion });
      await page.setViewportSize({ width, height: 664 });
      await page.goto("/up-next");
      await expect(choice(page, "A film")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await page.evaluate(() => window.scrollTo({ top: 40, behavior: "instant" }));
      await expect.poll(() => page.evaluate(() => window.scrollY), { message: where }).toBe(40);
      const overflows = width < 1280;
      expect((await lineAt(page)).most > 0, `${where}: the line overflows`).toBe(overflows);

      const shows = async (name: string, step: string) => {
        await expect(choice(page, name), `${where}, ${step}`).toBeFocused();
        expect(await ringNow(page), `${where}, ${step}`).toEqual({
          name,
          ring: "solid 2px 3px",
          cutLeft: 0,
          cutRight: 0,
        });
        if (SHEET && engine === "Chromium" && font === 16) {
          await picture(page, `ring-${width}-${step.replaceAll(" ", "-")}`);
        }
      };

      /* To the first choice by the keyboard, from the top of the page. */
      const first = choice(page, NAMES[0]!);
      for (let at = 0; at < 30; at += 1) {
        await page.keyboard.press(forward);
        if (await first.evaluate((one) => one === document.activeElement)) break;
      }
      await page.evaluate(() => window.scrollTo({ top: 40, behavior: "instant" }));
      const still = await around(page);
      await shows(NAMES[0]!, "Tab to Any length");
      for (const name of NAMES.slice(1)) {
        await page.keyboard.press(forward);
        await shows(name, `Tab to ${name}`);
        expect(await around(page), `${where}, Tab to ${name}`).toEqual(still);
      }
      const end = await lineAt(page);
      expect(end.at > 0, `${where}: the line was scrolled`).toBe(overflows);
      /* Back from the line's far end, where a swipe leaves it: the first is then partly off. */
      await page.locator("[data-time-choice]").filter({ visible: true }).evaluate((line) => (line.scrollLeft = line.scrollWidth));
      expect((await lineAt(page)).at, where).toBe(end.most);

      for (const name of NAMES.slice(0, -1).reverse()) {
        await page.keyboard.press(back);
        await shows(name, `Shift+Tab to ${name}`);
        expect(await around(page), `${where}, Shift+Tab to ${name}`).toEqual(still);
      }

      /* And back into the line from after it, with the line at its start. */
      await choice(page, "A film").focus();
      await page.keyboard.press(forward);
      await expect(choice(page, "A film")).not.toBeFocused();
      await page.locator("[data-time-choice]").filter({ visible: true }).evaluate((line) => (line.scrollLeft = 0));
      await page.evaluate(() => window.scrollTo({ top: 40, behavior: "instant" }));
      await page.keyboard.press(back);
      await shows("A film", "Shift+Tab back to A film");

      /* A press, by mouse and by finger, on what shows of each pill, the line at either end. */
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
      const pressed = new Set<string>();
      for (const by of ["mouse", "touchscreen"] as const) {
        for (const side of ["start", "end"] as const) {
          for (const name of NAMES) {
            /* Another is picked first, so the press is seen to land. */
            const other = NAMES.find((one) => one !== name)!;
            await choice(page, other).evaluate((button: HTMLButtonElement) => button.click());
            await expect(choice(page, name)).toHaveAttribute("aria-pressed", "false");
            await page.locator("[data-time-choice]").filter({ visible: true }).evaluate((line, side) => {
              line.scrollLeft = side === "start" ? 0 : line.scrollWidth;
            }, side);
            const before = await lineAt(page);
            const spot = await choice(page, name).evaluate((button) => {
              const box = button.querySelector("span")!.getBoundingClientRect();
              const view = button.closest("[data-time-choice]")!.getBoundingClientRect();
              const [left, right] = [Math.max(box.left, view.left), Math.min(box.right, view.right)];
              const [x, y] = [(left + right) / 2, box.top + box.height / 2];
              return { x, y, shown: right - left, hits: button.contains(document.elementFromPoint(x, y)) };
            });
            /* Only where enough shows: WebKit at 320 wide brought no click for a press on the 16px
               of *A film* there. Every pill is pressed at its other end all the same. */
            if (spot.shown < 24) continue;
            const what = `${where}, ${by} on ${name}, the line at its ${side}`;
            expect(spot.hits, what).toBe(true);
            if (by === "mouse") await page.mouse.click(spot.x, spot.y);
            else await page.touchscreen.tap(spot.x, spot.y);
            await expect(choice(page, name), what).toHaveAttribute("aria-pressed", "true");
            expect(await lineAt(page), what).toEqual(before);
            pressed.add(`${by} ${name}`);
          }
        }
      }
      /* Every pill was pressed both ways, at one end of the line or both. */
      expect(pressed.size, where).toBe(2 * NAMES.length);
    }
    await context.close();
    if (own !== browser) await own.close();
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`the picked choice is the text's colour reversed, the others have a hair line, ${colorScheme}, and a pick moves none`, async ({
    page,
    context,
  }) => {
    await signIn(context);
    await pictures(page);
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/up-next");
    const drawn = () =>
      group(page).evaluate((track) => {
        const probe = document.createElement("i");
        track.append(probe);
        const colour = (value: string) => {
          probe.style.color = value;
          return getComputedStyle(probe).color;
        };
        const [text, ground] = [colour("var(--text)"), colour("var(--ground)")];
        probe.remove();
        return [...track.querySelectorAll("button")].map((button) => {
          const pill = button.querySelector("span")!;
          const fill = button.querySelector("[data-selection-fill]");
          return {
            left: pill.getBoundingClientRect().left,
            width: pill.getBoundingClientRect().width,
            picked: button.getAttribute("aria-pressed"),
            filled: fill !== null && getComputedStyle(fill).backgroundColor === text,
            reversed: getComputedStyle(button.querySelector("[data-label]")!).color === ground,
            line: getComputedStyle(pill).boxShadow !== "none",
          };
        });
      });
    const places = (all: Awaited<ReturnType<typeof drawn>>) => all.map(({ left, width }) => [left, width]);
    const before = await drawn();
    for (const [at, name] of ["Any length", "Half an hour", "An hour", "A film"].entries()) {
      await choice(page, name).click();
      await page.mouse.move(0, 0);
      await expect(choice(page, name)).toHaveAttribute("aria-pressed", "true");
      await expect.poll(async () => (await drawn()).map(({ picked, filled, reversed, line }) =>
        [picked, filled, reversed, line])).toEqual(
        before.map((_, one) => (one === at ? ["true", true, true, false] : ["false", false, false, true])),
      );
      expect(places(await drawn())).toEqual(places(before));
    }
  });
}

test("the loading screen holds the choices' place, so the card arrives where its place was", async ({
  page,
  context,
  slowRead,
}) => {
  const { userId } = await signIn(context);
  await pictures(page);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    const read = slowRead(userId, "/up-next");
    await page.goto("/library", { waitUntil: "domcontentloaded" });
    await read.reached();
    await page.getByRole("link", { name: "Tonight" }).filter({ visible: true }).click();
    const loading = page.locator("main .pending-card").filter({ visible: true });
    await expect(loading).toHaveCount(1);
    const top = () =>
      loading
        .or(card(page))
        .first()
        .evaluate((box) => Math.round(box.getBoundingClientRect().top + window.scrollY));
    const place = await top();
    /* The four pills and the words before them, where the loading screen draws them. */
    const parts = (root: string) =>
      page.evaluate((root) => {
        const row = [...document.querySelectorAll(root)].find((one) => one.getClientRects().length > 0)!;
        const words = row.closest("div:has(> p)")!.querySelector("p")!;
        return [words, ...[...row.children].map((one) => one.querySelector("span")!)].map((one) => {
          const box = one.getBoundingClientRect();
          return [box.left, box.top + window.scrollY, box.width, box.height].map((px) => Math.round(px * 4) / 4);
        });
      }, root);
    const waiting = await parts("[data-loading-choice]");
    expect(waiting).toHaveLength(5);
    if (SHEET) {
      /* The screen's own fade over, so the picture is of the loading screen. */
      await page.waitForTimeout(800);
      await picture(page, `loading-${width}`);
    }
    await read.release();
    await expect(loading).toHaveCount(0);
    await expect(card(page)).toHaveCount(1);
    /* The page arrives with a fade that moves nothing by more than this. */
    await expect.poll(top, { message: `${width} wide` }).toBe(place);
    await expect
      .poll(() => parts("[data-time-choice] > [role=group]"), { message: `the choices, ${width} wide` })
      .toEqual(waiting);
  }
});

async function picture(page: Page, name: string) {
  mkdirSync(SHEET!, { recursive: true });
  await page.screenshot({ path: path.join(SHEET!, `${name}.png`) });
}

test("pictures of each choice", async ({ page, context }) => {
  test.skip(SHEET === undefined, "TIME_SHEET names where to save them.");
  await signIn(context);
  await pictures(page);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/up-next");
      for (const name of ["Any length", "Half an hour", "An hour", "A film"]) {
        await choice(page, name).click();
        await expect(choice(page, name)).toHaveAttribute("aria-pressed", "true");
        await page.mouse.move(0, 0);
        await page.waitForTimeout(500);
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await picture(page, `${name.replaceAll(" ", "-")}-${width}-${theme}`);
      }
    }
  }
  /* Nothing fitting, and *A film* with none. */
  await context.clearCookies();
  const session = await seedFixtureSession();
  await show(session.userId, "Only Long One", 1, [90, 90]);
  await context.addCookies(toStorageState(session).cookies as never);
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/up-next");
      for (const [name, file] of [["An hour", "nothing-hour"], ["A film", "no-films"]] as const) {
        await choice(page, name).click();
        await expect(nothing(page)).toBeVisible();
        await page.mouse.move(0, 0);
        await page.waitForTimeout(500);
        await picture(page, `${file}-${width}-${theme}`);
      }
    }
  }
});
