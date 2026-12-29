import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { seedFixtureSession } from "./support/fixture-session";
import { seedUnwatchedTitle, type SeededTitle } from "./support/fixture-library";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #647: a pressed poster grows into its place on the title page, as a copy flown by
 * `app/poster-flight.ts`.
 *
 * Nothing here reads the time. The flight is paused the moment it is made, stepped to the
 * points being looked at, and let go when the test says, so a slow machine sees the same
 * positions as a fast one. Beside that, every frame from the press on counts how many
 * pictures of the pressed title are showing: it is always one.
 */

declare global {
  interface Window {
    __grow?: Animation[];
    __pressed?: Box | null;
    __shown?: number[];
  }
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const PHONE = { width: 390, height: 844 };
const PATIENCE = { timeout: 30_000 };

let shows: SeededTitle[];

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  shows = [];
  for (let i = 0; i < 4; i += 1) shows.push(await seedUnwatchedTitle(session.userId, "show"));

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "poster-grow-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({
  storageState: path.join(__dirname, ".auth", "poster-grow-session.json"),
  viewport: PHONE,
  hasTouch: true,
  isMobile: true,
});

test.beforeEach(async ({ page }) => {
  await drawArtwork(page);
  await page.addInitScript(() => {
    window.__grow = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<typeof animate>) {
      const animation = animate.apply(this, args);
      if (this.classList.contains("poster-grow")) {
        animation.pause();
        window.__grow!.push(animation);
      }
      return animation;
    };
    /* Where the pressed poster is drawn, frame by frame from the press for as long as it is
       on the page: the last of these is where the copy has to leave from. It is still
       shrunk from the press when the click lands, and springs back after. */
    document.addEventListener(
      "click",
      (event) => {
        const poster = (event.target as Element).closest("a, button")?.querySelector(".poster");
        window.__pressed = null;
        const watch = () => {
          if (!poster?.isConnected) return;
          const box = poster.getBoundingClientRect();
          window.__pressed = { x: box.x, y: box.y, width: box.width, height: box.height };
          requestAnimationFrame(watch);
        };
        watch();
      },
      true,
    );
  });
});

/** The fixtures' posters are not on TMDB, so each is drawn here: a colour of its own. */
async function drawArtwork(page: Page): Promise<void> {
  await page.route("https://image.tmdb.org/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const hue = [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 360;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${hue} 60% 45%)"/><circle cx="100" cy="110" r="60" fill="white"/></svg>`,
    });
  });
}

/** Counts, on every frame, the pictures of this title that are showing. */
async function countPosters(page: Page, title: SeededTitle): Promise<void> {
  await page.evaluate((file) => {
    window.__shown = [];
    const count = () => {
      window.__shown!.push(
        [...document.querySelectorAll(".poster")].filter(
          (poster) =>
            poster.querySelector(`img[src$="${file}"]`) !== null &&
            getComputedStyle(poster).visibility === "visible" &&
            poster.getClientRects().length > 0,
        ).length,
      );
      requestAnimationFrame(count);
    };
    count();
  }, title.posterPath);
}

async function alwaysOnePoster(page: Page): Promise<void> {
  await nextFrames(page);
  const shown = await page.evaluate(() => window.__shown ?? []);
  expect(shown.length).toBeGreaterThan(2);
  expect(shown.filter((count) => count !== 1)).toEqual([]);
}

async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

const flying = (page: Page) => page.locator("body > .poster-grow");

/** The title page's poster, or its loading screen's. */
const titlePoster = (page: Page, title: SeededTitle) =>
  page.locator(`[data-title-poster="${title.libraryEntryId}"] .poster`);

async function flightStarted(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__grow!.length > 0, undefined, PATIENCE);
}

/** Holds the copy at `fraction` of its flight and answers where it is drawn. */
async function copyAt(page: Page, fraction: number): Promise<Box> {
  await page.evaluate((at) => {
    const flight = window.__grow!.at(-1)!;
    flight.currentTime = at * Number(flight.effect!.getTiming().duration);
  }, fraction);
  await nextFrames(page);
  return (await flying(page).boundingBox())!;
}

function near(actual: Box, expected: Box, within: number): void {
  for (const side of ["x", "y", "width", "height"] as const) {
    expect(
      Math.abs(actual[side] - expected[side]),
      `${side}: ${JSON.stringify(actual)} against ${JSON.stringify(expected)}`,
    ).toBeLessThanOrEqual(within);
  }
}

/** Lets the copy land, and checks that nothing of the flight is left. */
async function land(page: Page, title: SeededTitle): Promise<void> {
  await page.evaluate(() => window.__grow!.at(-1)!.play());
  await expect(flying(page)).toHaveCount(0, PATIENCE);
  await nothingLeft(page);
  await expect(titlePoster(page, title)).toBeVisible();
}

async function nothingLeft(page: Page): Promise<void> {
  await expect(page.locator(".poster-grow")).toHaveCount(0);
  await expect(page.locator("html[data-poster-growing]")).toHaveCount(0);
}

/** The whole of one flight: start, the way there, the landing, and the page beneath. */
async function followsItsPoster(page: Page, title: SeededTitle): Promise<void> {
  await flightStarted(page);
  await expect(page).toHaveURL(`/titles/${title.libraryEntryId}`, PATIENCE);
  const pressed = (await page.evaluate(() => window.__pressed))!;

  const start = await copyAt(page, 0);
  near(start, pressed, 1);
  await expect(titlePoster(page, title)).toBeHidden();

  /* The real page, not only its loading screen: the copy follows its poster there. */
  await expect(page.locator("h1", { hasText: title.titleName })).toBeVisible(PATIENCE);
  await nextFrames(page);
  const quarter = await copyAt(page, 0.25);
  const half = await copyAt(page, 0.5);
  const end = await copyAt(page, 1);
  const target = (await titlePoster(page, title).boundingBox())!;
  near(end, target, 1);
  await expect(titlePoster(page, title)).toBeHidden();

  /* On its way: each step is nearer than the last, and none has arrived early. */
  const left = (box: Box) =>
    Math.hypot(box.x - target.x, box.y - target.y, box.width - target.width);
  expect(left(start)).toBeGreaterThan(20);
  expect(left(quarter)).toBeLessThan(left(start));
  expect(left(half)).toBeLessThan(left(quarter));
  expect(left(half)).toBeGreaterThan(1);

  await land(page, title);
  near((await titlePoster(page, title).boundingBox())!, end, 1);
  await alwaysOnePoster(page);
}

/** The third show of its row, to one side, so it has a way to travel. */
async function openLibrary(page: Page): Promise<SeededTitle> {
  await page.goto("/library");
  const posters = page.locator("button .poster img");
  await expect(posters).toHaveCount(shows.length, PATIENCE);
  await expect
    .poll(() => posters.evaluateAll((all) => all.every((img) => (img as HTMLImageElement).complete)))
    .toBe(true);
  const src = (await posters.nth(2).getAttribute("src"))!;
  return shows.find((show) => src.endsWith(show.posterPath))!;
}

const libraryCell = (page: Page, title: SeededTitle) =>
  page.getByRole("button", { name: title.titleName });

test("from Library, the copy starts on the pressed poster and lands on the title's", async ({
  page,
}) => {
  const show = await openLibrary(page);
  await countPosters(page, show);

  await libraryCell(page, show).tap();

  await followsItsPoster(page, show);
});
