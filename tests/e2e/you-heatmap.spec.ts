import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { devices, expect, test, webkit } from "@playwright/test";

import { seedDayOfWatches } from "./support/fixture-day";
import { seedWatchingShow, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #372 in a real browser: the year grid is on You, opens on the latest watched day,
 * is usable by keyboard, and fits a phone without scrolling the page sideways. Its steps run
 * from `sunk` to coral (#640). Its own
 * account (the fixture user's zone is UTC); `seedWatchingShow` marks the pilot now.
 */

let show: SeededTitle;

const dayInWords = (date: Date) =>
  date.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  show = await seedWatchingShow(session.userId);

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "you-heatmap-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "you-heatmap-session.json") });

test("opens on today's watch, and arrow keys move a day and a week", async ({ page }) => {
  await page.goto("/you");
  await expect(page.getByRole("heading", { name: "A year of watching" })).toBeVisible();

  const today = new Date();
  const todayCell = page.getByRole("button", { name: `1 watch on ${dayInWords(today)}` });
  await expect(todayCell).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(show.titleName, { exact: false }).last()).toBeVisible();

  await todayCell.focus();
  await page.keyboard.press("ArrowLeft");

  const weekAgo = new Date(today.getTime() - 7 * 86_400_000);
  const weekAgoCell = page.getByRole("button", { name: `No watches on ${dayInWords(weekAgo)}` });
  await expect(weekAgoCell).toBeFocused();
  await expect(weekAgoCell).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(`Nothing watched on ${dayInWords(weekAgo)}`)).toBeVisible();

  await page.keyboard.press("End");
  await expect(todayCell).toBeFocused();
});

test("in WebKit, the browser draws what the server sent", async ({ baseURL, storageState }) => {
  test.skip(!existsSync(webkit.executablePath()), "Playwright's WebKit is not installed here");
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({ ...devices["Desktop Safari"], baseURL, storageState });
    const page = await context.newPage();
    // React hands a hydration mismatch (#418) to `reportError`. In WebKit that reaches the page's
    // own `error` event, and neither of Playwright's `pageerror` or `console`.
    await page.addInitScript(() => {
      const errors: string[] = [];
      Object.assign(window, { errors });
      window.addEventListener("error", (event) => errors.push(event.message));
    });

    await page.goto("/you");
    // A cell answers a press once React has taken the server's page over, mismatch or not.
    const region = page.getByRole("region", { name: "A year of watching" });
    const first = region.getByRole("button").first();
    await expect(async () => {
      await first.click();
      await expect(first).toHaveAttribute("aria-pressed", "true", { timeout: 500 });
    }).toPass({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as unknown as { errors: string[] }).errors)).toEqual([]);
    // The month the two engines write differently is on the screen.
    await expect(region.getByText("Sept", { exact: true })).toBeAttached();
  } finally {
    await browser.close();
  }
});

for (const scheme of ["light", "dark"] as const) {
  test(`the steps run from sunk to coral, each told from the next, in ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto("/you");
    const todayCell = page.getByRole("button", { name: `1 watch on ${dayInWords(new Date())}` });
    await expect(todayCell).toBeVisible();

    // The legend's five swatches, as the bytes a screen is sent, beside the two ends' tokens.
    // Found inside the region, which leaves out the hidden copy the page streams in from.
    const less = page.getByRole("region", { name: "A year of watching" }).getByText("Less", { exact: true });
    const painted = await less.evaluate((less) => {
      const context = document.createElement("canvas").getContext("2d")!;
      const bytes = (colour: string) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = colour;
        context.fillRect(0, 0, 1, 1);
        return [...context.getImageData(0, 0, 1, 1).data];
      };
      const token = (name: string) => {
        const probe = document.createElement("span");
        probe.style.color = `var(--color-${name})`;
        less.appendChild(probe);
        const value = bytes(getComputedStyle(probe).color);
        probe.remove();
        return value;
      };
      const swatches = [...less.parentElement!.children].filter((child) => child.textContent === "");
      return {
        swatches: swatches.map((swatch) => bytes(getComputedStyle(swatch).backgroundColor)),
        sunk: token("sunk"),
        accent: token("accent"),
      };
    });

    expect(painted.swatches).toHaveLength(5);
    expect(painted.swatches[0]).toEqual(painted.sunk);
    expect(painted.swatches[4]).toEqual(painted.accent);

    const luminance = ([r, g, b]: number[]) => {
      const [lr, lg, lb] = [r, g, b].map((byte) => {
        const c = byte / 255;
        return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * lr + 0.7152 * lg + 0.0722 * lb;
    };
    for (let step = 1; step < 5; step += 1) {
      const [hi, lo] = [painted.swatches[step], painted.swatches[step - 1]]
        .map(luminance)
        .sort((a, b) => b - a);
      expect((hi + 0.05) / (lo + 0.05), `step ${step} against step ${step - 1}`).toBeGreaterThanOrEqual(1.2);
    }

    // Today's one watch is painted as the legend's second step.
    const cell = await todayCell.evaluate((element) => getComputedStyle(element).backgroundColor);
    const second = await less.evaluate(
      (label) => getComputedStyle(label.parentElement!.children[2]).backgroundColor,
    );
    expect(cell).toBe(second);
  });
}

test("fits a phone, scrolling inside its own box, opened on today", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto("/you");
  const todayCell = page.getByRole("button", { name: `1 watch on ${dayInWords(new Date())}` });
  // Bring the section into view vertically only; the grid's own horizontal scroll is the
  // thing under test, so nothing here may scroll it.
  await page.getByRole("heading", { name: "A year of watching" }).evaluate((heading) =>
    window.scrollTo(0, heading.getBoundingClientRect().top + window.scrollY - 100),
  );
  await expect(todayCell).toBeInViewport();

  if (process.env.YOU_SCREENSHOT_DIR) {
    await page.screenshot({ path: `${process.env.YOU_SCREENSHOT_DIR}/heatmap-phone.png`, fullPage: true });
  }

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
});

test.describe("a day grouped by title", () => {
  const token = Math.random().toString(36).slice(2, 8);
  const name = (letter: string) => `Day ${token} ${letter}`;
  // Six titles; the one with the most episodes is third by recency, so an order by count
  // (the design still's) would fail here. Newest first: A, B, C, D, E, F.
  const day = [
    { titleName: name("A"), episodes: [[1, 1]], secondsAgo: 10 },
    { titleName: name("B"), episodes: [[1, 1]], secondsAgo: 20 },
    { titleName: name("C"), episodes: [[2, 1], [1, 2], [1, 1]], secondsAgo: 30 },
    { titleName: name("D"), episodes: [[1, 1]], secondsAgo: 40 },
    { titleName: name("E"), episodes: [[1, 1]], secondsAgo: 50 },
    { titleName: name("F"), episodes: [[1, 1]], secondsAgo: 60 },
  ] as const;

  test.use({ storageState: path.join(__dirname, ".auth", "you-heatmap-day-session.json") });

  test.beforeAll(async () => {
    const session = await seedFixtureSession();
    await seedDayOfWatches(session.userId, day);
    writeFileSync(
      path.join(__dirname, ".auth", "you-heatmap-day-session.json"),
      JSON.stringify(toStorageState(session), null, 2),
    );
  });

  test("shows five titles newest first, opens one by its button, and reveals the rest", async ({ page }) => {
    await page.goto("/you");
    await expect(page.getByRole("heading", { name: "A year of watching" })).toBeVisible();

    const rows = page.locator("button[aria-expanded]");
    await expect(rows).toHaveCount(5);
    // The title and its facts are two flex items (#605), which `innerText` joins with a line
    // break; on screen they are one line, so compare them as one.
    const lines = (await rows.allInnerTexts()).map((line) => line.replace(/\s+/g, " ").trim());
    expect(lines).toEqual([
      `${name("A")} · 1 episode · season 1`,
      `${name("B")} · 1 episode · season 1`,
      `${name("C")} · 3 episodes · seasons 1–2`,
      `${name("D")} · 1 episode · season 1`,
      `${name("E")} · 1 episode · season 1`,
    ]);

    // Named by its visible line, found by that name, closed, and its episodes unlisted.
    const group = page.getByRole("button", { name: `${name("C")} · 3 episodes · seasons 1–2` });
    await expect(group).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText("S1 E1 · Episode 1-1")).toHaveCount(0);

    await group.click();
    await expect(group).toHaveAttribute("aria-expanded", "true");
    const episodes = page.locator(`#day-title-${await groupEntryId(group)} li`);
    await expect(episodes).toHaveText([
      "S1 E1 · Episode 1-1",
      "S1 E2 · Episode 1-2",
      "S2 E1 · Episode 2-1",
    ]);

    await expect(page.getByRole("button", { name: name("F"), exact: false })).toHaveCount(0);
    if (process.env.YOU_SCREENSHOT_DIR) {
      await page.screenshot({ path: `${process.env.YOU_SCREENSHOT_DIR}/day-open-desktop.png`, fullPage: true });
      await page.setViewportSize({ width: 375, height: 900 });
      await page.screenshot({ path: `${process.env.YOU_SCREENSHOT_DIR}/day-open-phone.png`, fullPage: true });
      await page.setViewportSize({ width: 1280, height: 720 });
    }
    await page.getByRole("button", { name: "Show all 6 titles" }).click();
    await expect(rows).toHaveCount(6);
    await expect(page.getByRole("button", { name: `${name("F")} · 1 episode · season 1` })).toBeVisible();
    await expect(page.getByRole("button", { name: "Show all 6 titles" })).toHaveCount(0);
  });
});

test.describe("a long title on a phone", () => {
  const token = Math.random().toString(36).slice(2, 8);
  const longName = `A very long title that cannot fit on one phone line ${token} and keeps going`;
  // Ten episodes over seasons 1–5, so the facts after the title are the longest kind.
  const episodes = [1, 2, 3, 4, 5].flatMap((season) => [
    [season, 1] as const,
    [season, 2] as const,
  ]);

  test.use({ storageState: path.join(__dirname, ".auth", "you-heatmap-long-session.json") });

  test.beforeAll(async () => {
    const session = await seedFixtureSession();
    await seedDayOfWatches(session.userId, [{ titleName: longName, episodes, secondsAgo: 10 }]);
    writeFileSync(
      path.join(__dirname, ".auth", "you-heatmap-long-session.json"),
      JSON.stringify(toStorageState(session), null, 2),
    );
  });

  test("cuts the title, keeps the episode count and seasons whole, and names the row by the full title", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 900 });
    await page.goto("/you");
    await expect(page.getByRole("heading", { name: "A year of watching" })).toBeVisible();

    const facts = " · 10 episodes · seasons 1–5";
    // Found by its full accessible name: the title is still all there for a screen reader.
    const row = page.getByRole("button", { name: `${longName}${facts}` });
    await expect(row).toBeVisible();
    await expect(row).toHaveAttribute("aria-expanded", "false");

    const title = row.locator("span").first();
    const detail = row.locator("span").nth(1);
    await expect(detail).toHaveText(facts.trim());

    // The setup happened: the title really is cut (its text is wider than its box)...
    const titleCut = await title.evaluate((node) => node.scrollWidth - node.clientWidth);
    expect(titleCut).toBeGreaterThan(0);

    // ...and the facts are not: the whole of them sit inside the row and the viewport.
    const detailBox = await detail.boundingBox();
    const rowBox = await row.boundingBox();
    expect(detailBox).not.toBeNull();
    expect(rowBox).not.toBeNull();
    expect(await detail.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
    expect(detailBox!.x + detailBox!.width).toBeLessThanOrEqual(rowBox!.x + rowBox!.width + 0.5);
    expect(detailBox!.x + detailBox!.width).toBeLessThanOrEqual(390);

    if (process.env.YOU_SCREENSHOT_DIR) {
      await page.screenshot({ path: `${process.env.YOU_SCREENSHOT_DIR}/day-long-title-phone.png`, fullPage: true });
    }
  });
});

async function groupEntryId(group: import("@playwright/test").Locator): Promise<string> {
  const controls = await group.getAttribute("aria-controls");
  return (controls ?? "").replace("day-title-", "");
}
