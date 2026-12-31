import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedShowWithSeason, seedUnwatchedTitle, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Tonight's *Been a while*, issue #778: it opens and closes, it is as it was left after a title
 * and Back and closed otherwise, its closed rows aren't there, a hold in it never freezes the
 * screen, and its count and focus follow what stands.
 *
 * `BEEN_SHEET=<directory>` also saves pictures of it closed, open and with one row.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/** `HOLD_MS`, `up-next-card.tsx`. */
const HOLD_MS = 1_200;
const DAY = 24 * 60 * 60 * 1000;
/** `listUpNextRails`' Keep watching: the pick and eleven rows. */
const RECENT = 12;
const SHEET = process.env.BEEN_SHEET;

/**
 * Twelve shows watched lately, the second of them one episode from finished, and then the
 * *Been a while* ones: episodes in each, the first of each watched.
 */
async function signIn(context: BrowserContext, old: readonly number[], films = 0) {
  const session = await seedFixtureSession();
  const show = (name: string, days: number, episodes: number) =>
    seedShowWithSeason(session.userId, {
      name,
      episodes,
      watched: [1],
      watchedAt: new Date(Date.now() - days * DAY),
      inProduction: false,
    });
  const unique = Math.random().toString(36).slice(2, 7);
  const recent: SeededTitle[] = [];
  for (let at = 0; at < RECENT; at += 1) {
    recent.push(await show(`Recent ${at + 1} ${unique}`, at + 1, at === 1 ? 2 : 6));
  }
  const older: SeededTitle[] = [];
  for (const [at, episodes] of old.entries()) {
    older.push(await show(`Old ${at + 1} ${unique}`, 100 + at, episodes));
  }
  for (let at = 0; at < films; at += 1) await seedUnwatchedTitle(session.userId, "film");
  await context.addCookies(toStorageState(session).cookies as never);
  return { recent, older };
}

/** How many watches the database has of a show. */
async function watches({ libraryEntryId }: SeededTitle): Promise<number> {
  const pool = createPool(requireDatabaseUrl());
  try {
    const found = await drizzle(pool, { schema })
      .select({ id: schema.watch.id })
      .from(schema.watch)
      .where(eq(schema.watch.libraryEntryId, libraryEntryId));
    return found.length;
  } finally {
    await pool.end();
  }
}

/** A picture for every poster, and the names of those asked for. */
async function posters(page: Page): Promise<string[]> {
  const asked: string[] = [];
  await page.route("https://image.tmdb.org/**", (route) => {
    const url = route.request().url();
    asked.push(url);
    const hue = [...url].reduce((sum, one) => sum + one.charCodeAt(0), 0) % 360;
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${hue} 45% 40%)"/></svg>`,
    });
  });
  return asked;
}

const part = (page: Page) => page.getByRole("region", { name: "Been a while" });
const heading = (page: Page) => part(page).getByRole("button", { name: /^Been a while/ });
const rows = (page: Page) => part(page).getByRole("listitem");
const keepWatching = (page: Page) => page.getByRole("region", { name: "Keep watching" });
const keepHeading = (page: Page) => page.locator("#tonight-list-title");
const tick = (page: Page, show: SeededTitle) =>
  page.getByRole("button", { name: new RegExp(`^Mark ${show.titleName}, `) });
const tabBar = (page: Page) => page.locator('nav.phone-tab-bar a[href="/up-next"]');
const askedFor = (asked: readonly string[], show: SeededTitle) =>
  asked.some((url) => url.includes(show.posterPath));

const isWrite = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/** Every write waits here until the test answers it; the page's clock is stopped. */
async function holdWrites(page: Page) {
  const held: Route[] = [];
  await page.route("**/*", (route) => (isWrite(route) ? void held.push(route) : route.fallback()));
  return held;
}

/** The stopped clock is run until a finished show's row has gone: a hold, then its close. */
async function leaves(page: Page, show: SeededTitle) {
  await expect(async () => {
    await page.clock.runFor(HOLD_MS);
    await expect(keepWatching(page)).not.toContainText(show.titleName, { timeout: 500 });
  }).toPass({ timeout: 30_000 }); // A limit that only stops a hang.
}

async function stopClock(page: Page) {
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

test("opens and closes by mouse and keyboard, and its closed rows aren't there", async ({
  page,
  context,
}) => {
  const { recent, older } = await signIn(context, [4, 4], 3);
  const asked = await posters(page);
  await page.setViewportSize({ width: 390, height: 844 });

  /* The server's own paint: closed, with a Keep watching row's link and none of its own. */
  const painted = await (await page.request.get("/up-next")).text();
  expect(painted).toContain('aria-expanded="false" aria-controls="tonight-been-a-while-rows"');
  expect(painted).toContain(`href="/titles/${recent[1].libraryEntryId}"`);
  for (const show of older) expect(painted).not.toContain(`href="/titles/${show.libraryEntryId}"`);

  await page.goto("/up-next");
  await page.waitForLoadState("networkidle");
  await expect(heading(page)).toHaveAttribute("aria-expanded", "false");
  await expect(rows(page)).toHaveCount(0);
  /* Posters were asked for, and none of the closed rows'. */
  expect(askedFor(asked, recent[1])).toBe(true);
  for (const show of older) expect(askedFor(asked, show), show.titleName).toBe(false);

  /* Tab goes past the closed list. */
  await keepWatching(page).getByRole("button", { name: /^Mark / }).last().focus();
  await page.keyboard.press("Tab");
  await expect(heading(page)).toBeFocused();
  await page.keyboard.press("Tab");
  const after = await page.evaluate(() => ({
    in: document.activeElement?.closest("section")?.getAttribute("aria-labelledby") ?? null,
    what: document.activeElement?.tagName,
  }));
  expect(after.what).not.toBe("BODY");
  expect(after.in).not.toBe("tonight-been-a-while-title");
  await page.keyboard.press("Shift+Tab");

  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveAttribute("aria-expanded", "true");
  await expect(heading(page)).toBeFocused();
  await expect(rows(page)).toHaveCount(2);
  await rows(page).first().scrollIntoViewIfNeeded();
  await expect.poll(() => askedFor(asked, older[0])).toBe(true);
  await page.keyboard.press("Tab");
  await expect(rows(page).first().getByRole("link")).toBeFocused();
  await page.keyboard.press("Shift+Tab");

  await page.keyboard.press("Space");
  await expect(heading(page)).toHaveAttribute("aria-expanded", "false");
  await expect(heading(page)).toBeFocused();
  await expect(rows(page)).toHaveCount(0);

  await heading(page).click();
  await expect(heading(page)).toHaveAttribute("aria-expanded", "true");
  await expect(rows(page)).toHaveCount(2);
  await heading(page).click();
  await expect(rows(page)).toHaveCount(0);
});

test.describe("by touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("opens and closes", async ({ page, context }) => {
    await signIn(context, [4, 4]);
    await posters(page);
    await page.goto("/up-next");
    await heading(page).tap();
    await expect(heading(page)).toHaveAttribute("aria-expanded", "true");
    await expect(rows(page)).toHaveCount(2);
    await heading(page).tap();
    await expect(heading(page)).toHaveAttribute("aria-expanded", "false");
    await expect(rows(page)).toHaveCount(0);
  });
});

for (const [name, size] of [
  ["on a phone", { width: 390, height: 600 }],
  ["from `lg:`", { width: 1280, height: 600 }],
] as const) {
  test(`${name} it is as left after a title and Back, and closed otherwise`, async ({
    page,
    context,
  }) => {
    const { older } = await signIn(context, [4, 4, 4, 4, 4, 4], 3);
    await posters(page);
    await page.setViewportSize(size);
    await page.goto("/up-next");
    await heading(page).click();
    await expect(rows(page)).toHaveCount(older.length);

    const row = rows(page).nth(4);
    await row.scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, 30));
    const scrollY = () => page.evaluate(() => window.scrollY);
    const left = await scrollY();
    expect(left, "the page is scrolled").toBeGreaterThan(200);
    const top = async () => Math.round((await row.boundingBox())!.y);
    const at = await top();

    await row.getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/titles/${older[4].libraryEntryId}`));
    await page.getByRole("link", { name: "Back to Tonight" }).filter({ visible: true }).click();
    await expect(page).toHaveURL(/\/up-next$/);
    await expect(heading(page)).toHaveAttribute("aria-expanded", "true");
    await expect(rows(page)).toHaveCount(older.length);
    await expect.poll(scrollY).toBe(left);
    await expect.poll(top).toBe(at);

    /* *Tonight* on Tonight closes it. */
    if (size.width < 1024) await tabBar(page).click();
    else await page.locator('aside a[href="/up-next"]').click();
    await expect(heading(page)).toHaveAttribute("aria-expanded", "false");
    await expect(rows(page)).toHaveCount(0);
    await expect.poll(scrollY).toBe(0);

    /* So does a fresh load. */
    await heading(page).click();
    await expect(rows(page)).toHaveCount(older.length);
    await page.reload();
    await expect(heading(page)).toHaveAttribute("aria-expanded", "false");
    await expect(rows(page)).toHaveCount(0);
  });
}

test("closing it during a hold loses no mark and freezes nothing, a lost save too", async ({
  page,
  context,
}) => {
  const { recent, older } = await signIn(context, [2, 4]);
  const [finishing, other] = older;
  await posters(page);
  const writes = await holdWrites(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);

  /* Held in the open list. */
  await heading(page).click();
  await tick(page, finishing).click();
  await expect(rows(page).filter({ hasText: finishing.titleName })).toHaveClass(/watch-hold/);
  await expect(heading(page)).toHaveText(/Been a while\s*2/);
  await expect.poll(() => writes.length).toBe(1);

  /* Folded: the finished show is gone from the count at once, with the clock stopped. */
  await heading(page).click();
  await expect(heading(page)).toHaveText(/Been a while\s*1/);

  /* The save is lost: the show is back, and said to be lost. */
  await writes[0].abort();
  let answered = 1;
  const retry = page.getByRole("button", { name: "Try again" });
  await expect(retry).toBeVisible();
  await page.clock.runFor(HOLD_MS * 3);
  await expect(heading(page)).toHaveText(/Been a while\s*2/);

  /* *Try again* holds it with the list closed: nothing waits for that hold. */
  await retry.click();
  await expect(heading(page)).toHaveText(/Been a while\s*1/);
  await expect(heading(page)).toHaveAttribute("aria-expanded", "false");

  /* The screen still moves: a Keep watching row finishes and leaves. */
  await tick(page, recent[1]).click();
  await expect(keepWatching(page).getByRole("button", { name: /^Undo marking/ })).toBeVisible();
  await leaves(page, recent[1]);

  /* Both marks land, and a reload agrees. Writes go one at a time, so each is let through as
     it arrives. */
  await page.clock.resume();
  await expect
    .poll(async () => {
      while (writes.length > answered) await writes[answered++].continue();
      return [await watches(finishing), await watches(recent[1])];
    })
    .toEqual([2, 2]);
  await page.unroute("**/*");
  await page.reload();
  /* Two shows are finished, so twelve are left and *Been a while* has none. */
  await expect(keepWatching(page)).toContainText(other.titleName);
  await expect(part(page)).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(finishing.titleName);
  await expect(page.getByRole("main")).not.toContainText(recent[1].titleName);
});

test("a hold closed by *Tonight*'s tab is ended too", async ({
  page,
  context,
}) => {
  const { recent, older } = await signIn(context, [2, 4]);
  await posters(page);
  await holdWrites(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await heading(page).click();
  await tick(page, older[0]).click();
  await expect(heading(page)).toHaveText(/Been a while\s*2/);

  await tabBar(page).click();

  await expect(heading(page)).toHaveAttribute("aria-expanded", "false");
  await expect(heading(page)).toHaveText(/Been a while\s*1/);
  await tick(page, recent[1]).click();
  await leaves(page, recent[1]);
});

test("the last row leaving takes the part, never counting 0, and focus moves up", async ({
  page,
  context,
}) => {
  const { older } = await signIn(context, [2]);
  await posters(page);
  await holdWrites(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await heading(page).focus();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText(/Been a while\s*1/);

  await tick(page, older[0]).press("Enter");
  await expect(rows(page)).toHaveClass(/watch-hold/);
  /* Every state the heading is drawn in from here. */
  await page.evaluate(() => {
    const seen = ((window as unknown as { headings: string[] }).headings = [] as string[]);
    const title = document.getElementById("tonight-been-a-while-title")!;
    new MutationObserver(() => seen.push(title.textContent!.trim())).observe(title, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
  await page.clock.runFor(HOLD_MS);
  await page.clock.runFor(HOLD_MS);
  await expect(part(page)).toHaveCount(0);

  const seen = await page.evaluate(() => (window as unknown as { headings: string[] }).headings);
  expect(seen, "the closing row was drawn under a heading with no count").toContain("Been a while");
  expect(seen.filter((text) => /while\s*0$/.test(text))).toEqual([]);
  await expect(keepHeading(page)).toBeFocused();
});

test("closing it on its finished last row takes the part and focus moves up", async ({
  page,
  context,
}) => {
  const { older } = await signIn(context, [2]);
  await posters(page);
  await holdWrites(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await heading(page).focus();
  await page.keyboard.press("Enter");
  await tick(page, older[0]).press("Enter");
  await expect(rows(page)).toHaveClass(/watch-hold/);

  await heading(page).press("Enter");

  await expect(part(page)).toHaveCount(0);
  await expect(keepHeading(page)).toBeFocused();
});

test("closing it while its last row fades takes the part", async ({ page, context }) => {
  const { older } = await signIn(context, [2]);
  await posters(page);
  await holdWrites(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await heading(page).click();
  await tick(page, older[0]).click();
  await expect(rows(page)).toHaveClass(/watch-hold/);
  await page.clock.runFor(HOLD_MS);
  /* The hold is over and the row is on its way out: the clock stops it there. */
  await expect(heading(page)).toHaveText("Been a while");
  await expect(rows(page)).toHaveCount(1);

  await heading(page).click();

  await expect(part(page)).toHaveCount(0);
  await expect(keepWatching(page)).toBeVisible();
});

test("a lost save in the open list puts the row's tick back", async ({ page, context }) => {
  const { older } = await signIn(context, [2, 4]);
  await posters(page);
  const writes = await holdWrites(page);
  await page.clock.install();
  await page.goto("/up-next");
  await stopClock(page);
  await heading(page).click();
  await tick(page, older[0]).click();
  await expect.poll(() => writes.length).toBe(1);
  await page.clock.runFor(HOLD_MS * 2);

  await writes[0].abort();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.clock.runFor(HOLD_MS * 3);

  await expect(tick(page, older[0])).toBeVisible();
  await expect(rows(page)).toHaveCount(2);
  await expect(heading(page)).toHaveText(/Been a while\s*2/);
  expect(await watches(older[0])).toBe(1);
});

for (const motion of ["reduce", "no-preference"] as const) {
  test(`opening it ${motion === "reduce" ? "moves nothing with reduced motion" : "moves otherwise"}`, async ({
    page,
    context,
  }) => {
    await signIn(context, [4, 4]);
    await posters(page);
    await page.emulateMedia({ reducedMotion: motion });
    await page.goto("/up-next");
    await heading(page).click();
    await expect(rows(page)).toHaveCount(2);
    const moves = await rows(page)
      .first()
      .evaluate((row) =>
        row
          .getAnimations()
          .flatMap((one) => (one.effect as KeyframeEffect).getKeyframes())
          .some((frame) => frame.transform !== undefined && frame.transform !== "none"),
      );
    const chevron = await heading(page)
      .locator("svg")
      .evaluate((svg) => getComputedStyle(svg).transitionProperty);
    expect(moves).toBe(motion === "no-preference");
    expect(chevron === "none").toBe(motion === "reduce");
  });
}

test("pictures of Been a while", async ({ page, context }) => {
  test.skip(SHEET === undefined, "BEEN_SHEET is not set");
  test.setTimeout(120_000);
  mkdirSync(SHEET!, { recursive: true });
  const { older } = await signIn(context, [4, 4, 4, 4], 3);
  await posters(page);
  const save = (file: string) =>
    page.screenshot({ path: path.join(SHEET!, `${file}.png`), animations: "disabled" });
  const toHeading = () =>
    heading(page).evaluate((button) =>
      window.scrollBy(0, button.getBoundingClientRect().top - 140),
    );
  await page.clock.install();
  await holdWrites(page);

  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [390, 1280]) {
      const at = `${width}-${scheme}`;
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
      await page.clock.resume();
      await page.goto("/up-next");
      await page.waitForLoadState("networkidle");
      await toHeading();
      await save(`closed-${at}`);
      await heading(page).click();
      await expect(rows(page)).toHaveCount(older.length);
      await page.waitForLoadState("networkidle");
      await toHeading();
      await save(`open-${at}`);
    }
  }

  /* Keyboard focus on the heading, and a row held by a save that is slow. */
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/up-next");
  await page.waitForLoadState("networkidle");
  await keepWatching(page).getByRole("button", { name: /^Mark / }).last().focus();
  await page.keyboard.press("Tab");
  await expect(heading(page)).toBeFocused();
  await toHeading();
  await save("focus-390-light");
  await stopClock(page);
  await page.keyboard.press("Enter");
  await page.clock.runFor(1_000);
  await tick(page, older[1]).click();
  await expect(rows(page).filter({ hasText: older[1].titleName })).toHaveClass(/watch-hold/);
  await toHeading();
  await save("slow-save-390-light");

  /* A long list. */
  await signIn(context, Array<number>(30).fill(4));
  await page.clock.resume();
  await page.goto("/up-next");
  await heading(page).click();
  await expect(rows(page)).toHaveCount(30);
  await page.waitForLoadState("networkidle");
  await rows(page).last().scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollBy(0, 200));
  await save("long-390-light");

  /* One row left. */
  const one = await signIn(context, [4], 3);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
      await page.clock.resume();
      await page.goto("/up-next");
      await heading(page).click();
      await expect(rows(page)).toContainText([one.older[0].titleName]);
      await page.waitForLoadState("networkidle");
      await toHeading();
      await save(`one-${width}-${scheme}`);
    }
  }
});
