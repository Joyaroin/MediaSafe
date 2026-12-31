import { randomUUID } from "node:crypto";
import path from "node:path";

import { existsSync, mkdirSync, writeFileSync } from "node:fs";

import { devices, expect, test, webkit, type Locator, type Page } from "@playwright/test";
import { drizzle } from "drizzle-orm/neon-serverless";

import { readerDay } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * The next 7 days across the top of Coming up (spec #722, section 11; issue #775): where they
 * fit, where a press goes, what a keyboard reaches, the loading screen's place for them, and
 * the place a reader comes back to. Their words and counts are
 * `tests/upcoming-surface.test.ts`'s.
 */

/** A limit that only stops a hang. */
const PATIENCE = { timeout: 30_000 };

/** `0.75rem` of the row's own room and the page's `5px` for a focus ring. */
const ROOM = 17;

const authDir = path.join(__dirname, ".auth");
const stateOf = (name: string) => path.join(authDir, `coming-up-week-${name}.json`);

/** The fixture accounts read in UTC. */
function dayAhead(ahead: number): string {
  return readerDay("UTC", new Date(Date.now() + ahead * 86_400_000));
}

/** An account with a film on each of the days named, once for each time a day is named. */
async function seedAccount(name: string, days: readonly number[]): Promise<void> {
  const session = await seedFixtureSession();
  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    for (const [index, ahead] of days.entries()) {
      const [title] = await db
        .insert(schema.title)
        .values({
          kind: "film",
          tmdbId: Math.floor(Math.random() * 200_000_000),
          name: `Day ${ahead} film ${index} ${randomUUID().slice(0, 8)}`,
          releaseYear: 2024,
          releaseDate: dayAhead(ahead),
          // Every third has no artwork.
          posterPath: index % 3 === 2 ? null : `/${randomUUID()}.jpg`,
        })
        .returning({ id: schema.title.id });
      await db.insert(schema.libraryEntry).values({ userId: session.userId, titleId: title.id });
    }
  } finally {
    await pool.end();
  }

  mkdirSync(authDir, { recursive: true });
  writeFileSync(stateOf(name), JSON.stringify(toStorageState(session), null, 2));
}

/** Days 1 and 5 are empty; day 2 has more than two. The rest of the list is long. */
const LATER = Array.from({ length: 24 }, (_, index) => 10 + index);
const LONG_LIST = [0, 2, 2, 2, 2, 3, 4, 6, 6, ...LATER];

test.beforeAll(async () => {
  await seedAccount("long", LONG_LIST);
  await seedAccount("short", [2, 3]);
  await seedAccount("later", [40]);
});

const days = (page: Page) => page.getByRole("list", { name: "The next 7 days" }).locator("> li");
const rows = (page: Page) => page.locator("main section li a");
const button = (page: Page, ahead: number) => days(page).nth(ahead).getByRole("button");
const firstRow = (page: Page, ahead: number) =>
  page.locator(`main li[data-day="${dayAhead(ahead)}"] a`).first();

const scrolled = (page: Page) => page.evaluate(() => window.scrollY);
const top = (target: Locator) => target.evaluate((el) => el.getBoundingClientRect().top);

async function open(page: Page): Promise<void> {
  await page.goto("/coming-up");
  await expect(rows(page).first()).toBeVisible(PATIENCE);
}

/**
 * Once neither the page nor anything on it has moved for 20 frames. By positions alone:
 * reading each animation's timing every frame crashed WebKit's page.
 */
function atRest(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let still = 0;
        let before = "";
        const look = () => {
          const now = [
            window.scrollY,
            ...[...document.querySelectorAll("main li")].map((el) => el.getBoundingClientRect().top),
          ].join();
          still = now === before ? still + 1 : 0;
          before = now;
          if (still < 20) requestAnimationFrame(look);
          else resolve();
        };
        requestAnimationFrame(look);
      }),
  );
}

/**
 * A press where the button is, once it is what would be hit there. Not a locator's click,
 * which scrolls the page itself when it has to wait.
 */
async function pressWhereItIs(page: Page, ahead: number): Promise<void> {
  const target = button(page, ahead);
  await expect(target).toBeVisible(PATIENCE);
  await expect
    .poll(
      () =>
        target.evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }),
      PATIENCE,
    )
    .toBe(true);
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** `check` on a page of WebKit's, signed in to the long list. The config has no such project. */
async function inWebKit(
  baseURL: string | undefined,
  viewport: { width: number; height: number },
  check: (page: Page) => Promise<void>,
): Promise<void> {
  test.skip(!existsSync(webkit.executablePath()), "Playwright's WebKit is not installed here");
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({
      ...devices["Desktop Safari"],
      baseURL,
      viewport,
      storageState: stateOf("long"),
      reducedMotion: "no-preference",
    });
    await check(await context.newPage());
  } finally {
    await browser.close();
  }
}

test.describe("a long list", () => {
  test.use({ storageState: stateOf("long") });

  for (const width of [320, 360, 390, 1024, 1360]) {
    test(`all 7 fit, and the page never scrolls sideways, at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await open(page);
      const devtools = await page.context().newCDPSession(page);
      await devtools.send("Page.enable");

      // The browser's font as it comes, smaller, and larger.
      for (const font of [16, 12, 24, 32]) {
        await devtools.send("Page.setFontSizes", { fontSizes: { standard: font, fixed: font } });
        await expect
          .poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize)))
          .toBe(font);
        await atRest(page);
        await expect(days(page)).toHaveCount(7);

        const faults = await days(page).evaluateAll((all) =>
          all.flatMap((day, index) => {
            const cell = day.getBoundingClientRect();
            const found: string[] = [];
            if (cell.width === 0 || cell.left < 0 || cell.right > innerWidth) {
              found.push(`day ${index} is off the screen`);
            }
            for (const part of day.querySelectorAll("span:not(.sr-only), .poster")) {
              const box = part.getBoundingClientRect();
              if (box.width === 0) continue;
              const range = document.createRange();
              range.selectNodeContents(part);
              // Its words where it has some, which can be wider than its box.
              const drawn = part.textContent ? range.getBoundingClientRect() : box;
              if (drawn.left < cell.left - 0.5 || drawn.right > cell.right + 0.5) {
                found.push(`day ${index}: ${part.textContent || "a poster"} is wider than it`);
              }
              // Today's word stands clear of its outline, which is `2px` inside the frame.
              if (part.textContent === "Today" && drawn.left < cell.left + 2.5) {
                found.push("Today touches its outline");
              }
            }
            return found;
          }),
        );
        expect(faults, `font ${font}`).toEqual([]);
        // The list's own words are not this ticket's; the days never widen the page.
        if (font === 16 || font === 12) {
          expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
            width,
          );
        }
      }
    });
  }

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    test(`a press brings the day's first row to the top and focuses it, at ${viewport.width}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await open(page);

      // A view transition would hold the screen while it moves: a press starts none.
      await atRest(page);
      await page.evaluate(() => {
        const start = document.startViewTransition.bind(document);
        document.startViewTransition = ((update: ViewTransitionUpdateCallback) => {
          document.body.dataset.transitions = "1";
          return start(update);
        }) as typeof document.startViewTransition;
      });

      await button(page, 2).click();

      await expect(firstRow(page, 2)).toBeFocused();
      await expect.poll(() => top(firstRow(page, 2)), PATIENCE).toBeLessThan(ROOM + 2);
      await atRest(page);
      expect(await scrolled(page)).toBeGreaterThan(0);
      expect(Math.abs((await top(firstRow(page, 2))) - ROOM)).toBeLessThanOrEqual(1);
      // Nothing is drawn over the top of the row.
      expect(
        await firstRow(page, 2).evaluate((el) => {
          const box = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + 2));
        }),
      ).toBe(true);
      await expect(page.locator("body")).not.toHaveAttribute("data-transitions", "1");
    });
  }

  for (const motion of ["no-preference", "reduce"] as const) {
    test(`with motion ${motion} a press ${motion === "reduce" ? "gets there without moving" : "scrolls there"}`, async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: motion });
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page);
      await atRest(page);

      // Where the page is as the press returns, before another frame.
      const at = await button(page, 3).evaluate((el: HTMLButtonElement) => {
        el.click();
        return window.scrollY;
      });

      await expect(firstRow(page, 3)).toBeFocused();
      await expect.poll(() => top(firstRow(page, 3)), PATIENCE).toBeLessThan(ROOM + 2);
      await atRest(page);
      const end = await scrolled(page);
      expect(end).toBeGreaterThan(0);
      if (motion === "reduce") expect(at).toBe(end);
      else expect(at).toBeLessThan(end);
    });
  }

  test("a press made before the page has hydrated is not lost", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let hydrate!: () => void;
    const released = new Promise<void>((resolve) => (hydrate = resolve));
    let held = 0;
    await page.route("**/_next/static/**/*.js*", async (route) => {
      held += 1;
      await released;
      await route.continue();
    });

    await page.goto("/coming-up", { waitUntil: "commit" });
    // Two days, one after the other, while no script of the app's has run.
    await pressWhereItIs(page, 6);
    await pressWhereItIs(page, 2);
    expect(held).toBeGreaterThan(0);
    await expect(firstRow(page, 2)).not.toBeFocused();
    expect(await scrolled(page)).toBe(0);

    hydrate();

    await expect(firstRow(page, 2)).toBeFocused(PATIENCE);
    await expect.poll(() => top(firstRow(page, 2)), PATIENCE).toBeLessThan(ROOM + 2);
    await atRest(page);
    expect(Math.abs((await top(firstRow(page, 2))) - ROOM)).toBeLessThanOrEqual(1);
    await expect(page).toHaveURL(/\/coming-up$/);
  });

  test("pressed while its rows are still rising, the row ends in its place", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(() => {
      // Holds every rise at its first frame, `8px` low, until the press.
      const style = document.createElement("style");
      style.id = "held-rise";
      style.textContent = ".stagger-rise > * { animation-play-state: paused !important; }";
      document.addEventListener("DOMContentLoaded", () => document.head.append(style));
    });
    await open(page);
    const row = page.locator(`main li[data-day="${dayAhead(2)}"]`).first();
    await expect
      .poll(() => row.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m42))
      .toBe(8);

    await button(page, 2).click();

    await expect(firstRow(page, 2)).toBeFocused();
    // The rises go on, so a row brought to the top from below its place ends above it.
    await page.evaluate(() => document.getElementById("held-rise")!.remove());
    await expect.poll(() => top(firstRow(page, 2)), PATIENCE).toBeLessThan(ROOM + 2);
    await atRest(page);
    expect(await row.evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m42)).toBe(0);
    expect(Math.abs((await top(firstRow(page, 2))) - ROOM)).toBeLessThanOrEqual(1);
  });

  test("of two days pressed one after the other, mid-scroll, the last one wins", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await atRest(page);
    const names = await Promise.all([6, 2].map((ahead) => button(page, ahead).getAttribute("aria-label")));

    const between = await page.evaluate(async ([later, sooner]) => {
      const press = (name: string) =>
        document.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!.click();
      press(later!);
      // The first scroll is under way.
      while (window.scrollY === 0) await new Promise((next) => requestAnimationFrame(next));
      const at = window.scrollY;
      press(sooner!);
      return at;
    }, names);

    expect(between).toBeGreaterThan(0);
    await expect(firstRow(page, 2)).toBeFocused();
    await atRest(page);
    await expect(firstRow(page, 2)).toBeFocused();
    expect(Math.abs((await top(firstRow(page, 2))) - ROOM)).toBeLessThanOrEqual(1);
  });

  test("pressed twice, the focus is on the same row", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page);
    await atRest(page);

    await button(page, 4).evaluate((el: HTMLButtonElement) => {
      el.click();
      el.click();
    });

    await expect(firstRow(page, 4)).toBeFocused();
    await atRest(page);
    expect(Math.abs((await top(firstRow(page, 4))) - ROOM)).toBeLessThanOrEqual(1);
    await expect(page).toHaveURL(/\/coming-up$/);
  });

  test("with the offline banner up, the row comes to just under it", async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await context.setOffline(true);
    const banner = page.getByText("You are offline.");
    await expect(banner).toBeVisible(PATIENCE);

    await button(page, 3).click();

    await expect(firstRow(page, 3)).toBeFocused();
    await atRest(page);
    const under = await banner.evaluate((el) => el.getBoundingClientRect().bottom);
    expect(under).toBeGreaterThan(0);
    expect(Math.abs((await top(firstRow(page, 3))) - under - ROOM)).toBeLessThanOrEqual(1);
  });

  test("by keyboard only days with something on are reached, and Enter goes to one", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);

    const reached: string[] = [];
    for (let press = 0; press < 30; press += 1) {
      await page.keyboard.press("Tab");
      const stop = await page.evaluate(() => ({
        name: document.activeElement?.getAttribute("aria-label") ?? "",
        row: document.activeElement?.closest("section") !== null,
      }));
      if (stop.row) break;
      if (/ titles?$/.test(stop.name)) reached.push(stop.name);
    }

    expect(reached.map((name) => name.split(", ").at(-1))).toEqual([
      "1 title",
      "4 titles",
      "1 title",
      "1 title",
      "2 titles",
    ]);
    expect(reached[0]).toMatch(/^Today, \w+day \d+ \w+, 1 title$/);
    expect(reached[1]).toMatch(/^\w+day \d+ \w+, 4 titles$/);

    // Back from the first row to the last of the days.
    await page.keyboard.press("Shift+Tab");
    await expect(button(page, 6)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(firstRow(page, 6)).toBeFocused();
    expect(await firstRow(page, 6).evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    await expect(page).toHaveURL(/\/coming-up$/);
  });

  for (const viewport of [
    // At 320 with the browser's font larger, the calendar buttons above the days wrap (#777).
    { width: 320, height: 640, font: 24 },
    { width: 390, height: 844, font: 16 },
    { width: 1280, height: 900, font: 16 },
  ]) {
    test(`the loading screen holds the buttons' and the days' place, so the list does not move, at ${viewport.width}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const devtools = await page.context().newCDPSession(page);
      await devtools.send("Page.enable");
      await devtools.send("Page.setFontSizes", {
        fontSizes: { standard: viewport.font, fixed: viewport.font },
      });
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      let held = 0;
      await page.route("**/coming-up**", async (route) => {
        const headers = route.request().headers();
        if (headers["rsc"] === "1" && !headers["next-router-prefetch"]) {
          held += 1;
          await answered;
        }
        await route.continue();
      });

      await page.goto("/up-next");
      await page.locator('a[href="/coming-up"]').filter({ visible: true }).first().click();
      const waiting = page.getByRole("status").filter({ hasText: "Reading" });
      await expect(waiting).toBeVisible(PATIENCE);
      expect(held).toBeGreaterThan(0);
      await expect(page.locator("[data-week-day]")).toHaveCount(7);
      await atRest(page);
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).fontSize)).toBe(
        `${viewport.font}px`,
      );
      // Where the list starts: what stands above it is the heading, the buttons and the days.
      const before = await top(waiting);
      const daysBefore = await top(page.locator("[data-week-day]").first());

      answer();
      await expect(rows(page).first()).toBeVisible(PATIENCE);
      await expect(waiting).toHaveCount(0);
      await atRest(page);
      expect(await top(page.locator("main section").first().locator(".."))).toBe(before);
      expect(await top(days(page).first())).toBe(daysBefore);
      const add = page.getByRole("button", { name: "Add to my calendar" });
      await expect(add).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
    });
  }

  /**
   * A title opened from near the foot of the list, and Back: once from a few rows up, and once
   * from the last row with the page at its very end.
   *
   * Reduced motion is on for the press alone, so no poster flies: the flight's
   * `document.getAnimations()` crashes WebKit's page. It is off again for Back, so the rows
   * rise as they return.
   */
  async function backFromTheFoot(page: Page): Promise<void> {
    await open(page);
    await atRest(page);
    const count = await rows(page).count();

    for (const [index, block] of [
      [count - 4, "center"],
      [count - 1, "end"],
    ] as const) {
      const row = rows(page).nth(index);
      await row.evaluate((el, block) => el.scrollIntoView({ block }), block);
      await atRest(page);
      const left = { page: await scrolled(page), row: await top(row) };
      expect(left.page).toBeGreaterThan(500);

      await page.emulateMedia({ reducedMotion: "reduce" });
      await row.click();
      await expect(page).toHaveURL(/\/titles\//, PATIENCE);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible(PATIENCE);
      await atRest(page);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.goBack();
      await expect(page).toHaveURL(/\/coming-up$/, PATIENCE);
      await expect(row).toBeVisible(PATIENCE);
      await atRest(page);

      // `1px` of rounding: WebKit comes back that far down from the very end of the list.
      expect(Math.abs((await scrolled(page)) - left.page), `${block}: the page`).toBeLessThanOrEqual(1);
      expect(Math.abs((await top(row)) - left.row), `${block}: the row`).toBeLessThanOrEqual(1);
    }
  }

  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    test(`Back from a title leaves the list where it was, at ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await backFromTheFoot(page);
    });

    test(`Back from a title leaves the list where it was, in WebKit, at ${viewport.width}`, async ({
      baseURL,
    }) => {
      await inWebKit(baseURL, viewport, backFromTheFoot);
    });

    test(`a press goes to the day's first row in WebKit too, at ${viewport.width}`, async ({
      baseURL,
    }) => {
      await inWebKit(baseURL, viewport, async (page) => {
        await open(page);
        await atRest(page);

        await button(page, 2).click();

        await expect(firstRow(page, 2)).toBeFocused();
        await expect.poll(() => top(firstRow(page, 2)), PATIENCE).toBeLessThan(ROOM + 2);
        await atRest(page);
        expect(Math.abs((await top(firstRow(page, 2))) - ROOM)).toBeLessThanOrEqual(1);
      });
    });
  }
});

test.describe("a list too short to scroll that far", () => {
  test.use({ storageState: stateOf("short") });

  test("a press focuses the day's first row, as near the top as the page goes", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await open(page);
    expect(
      await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
    ).toBe(0);

    await button(page, 3).click();

    await expect(firstRow(page, 3)).toBeFocused();
    await atRest(page);
    expect(await scrolled(page)).toBe(0);
    await expect(page).toHaveURL(/\/coming-up$/);
  });
});

test.describe("nothing in the 7 days but a later date", () => {
  test.use({ storageState: stateOf("later") });

  test("draws all 7 empty, today outlined, and nothing to press", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);

    await expect(days(page)).toHaveCount(7);
    await expect(days(page).getByRole("button")).toHaveCount(0);
    await expect(days(page).first()).toContainText("Today");
    const outlines = await days(page).evaluateAll((all) =>
      all.map((day) => getComputedStyle(day.firstElementChild!).boxShadow.includes("2px inset")),
    );
    expect(outlines).toEqual([true, false, false, false, false, false, false]);
  });
});
