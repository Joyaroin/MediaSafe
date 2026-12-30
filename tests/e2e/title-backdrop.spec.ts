import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import sharp from "sharp";

import { bandFor } from "@/app/poster-tint";
import { asUserId, createListAndAddTitle } from "@/db/access";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { test } from "./support/fake-title";
import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { settled } from "./support/view-transition";

/**
 * Issue #712 in a real browser: TMDB's wide picture across the title page's band. Which file
 * is asked for and after what, what shows while it is on its way and when it never comes, and
 * that nothing in the band is blurred. Its fade on scrolling is `title-hero-recede.spec.ts`'s,
 * and the scrim over it `title-tint.spec.ts`'s.
 */

const COLOUR = "#2b6f8f";

/** The wide picture as TMDB's CDN answers it: two halves, so that it can be told apart from a
 *  flat colour. */
const WIDE = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#e8d5a0"/><rect width="640" height="720" fill="#a0303a"/></svg>`;
const POSTER = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#204060"/></svg>`;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1360, height: 900 };

/** A show in the account's library, and a film someone else has and this account doesn't,
 *  which is on one of the account's lists. */
let owned: SeededTitle;
let ownedWide: string;
let unownedUrl: string;
let unownedPoster: string;
let unownedWide: string;
let listUrl: string;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  const other = await seedFixtureSession();
  owned = await seedShowWithSeason(session.userId, { episodes: 2, watched: [1] });
  const film = await seedFilm(other.userId);
  ownedWide = `/e2e-wide-${owned.libraryEntryId}.jpg`;
  unownedWide = `/e2e-wide-${film.libraryEntryId}.jpg`;
  unownedPoster = film.posterPath;

  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    for (const [entryId, backdropPath] of [
      [owned.libraryEntryId, ownedWide],
      [film.libraryEntryId, unownedWide],
    ] as const) {
      const [entry] = await db
        .select({ titleId: schema.libraryEntry.titleId })
        .from(schema.libraryEntry)
        .where(eq(schema.libraryEntry.id, entryId));
      const [row] = await db
        .update(schema.title)
        .set({ backdropPath, posterColour: COLOUR })
        .where(eq(schema.title.id, entry!.titleId))
        .returning({ tmdbId: schema.title.tmdbId });
      if (entryId === film.libraryEntryId) {
        unownedUrl = `/catalogue/film/${row!.tmdbId}`;
        const made = await createListAndAddTitle(
          asUserId(session.userId),
          "Wide pictures",
          entry!.titleId,
          db,
        );
        if (!made.ok) throw new Error("the list was not made");
        listUrl = `/lists/${made.list.id}`;
      }
    }
  } finally {
    await pool.end();
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "title-backdrop-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "title-backdrop-session.json") });

/** A wide picture's request, at either of its sizes; the posters' sizes are others. */
const WIDE_REQUEST = /\/t\/p\/(w780|w1280|original)\//;

/**
 * TMDB's CDN, stood in for: every file is answered, and `held` keeps the wide picture's
 * requests for the test to answer. `asked` is every file asked for, in order.
 */
async function artwork(page: Page, { held = false } = {}) {
  const asked: string[] = [];
  const waiting: Route[] = [];
  await page.route("https://image.tmdb.org/**", (route) => {
    const file = new URL(route.request().url()).pathname.replace("/t/p/", "");
    asked.push(file);
    const wide = WIDE_REQUEST.test(route.request().url());
    if (wide && held) {
      waiting.push(route);
      return;
    }
    return route.fulfill({ contentType: "image/svg+xml", body: wide ? WIDE : POSTER });
  });
  return {
    asked,
    /** The wide picture's files alone. */
    wide: () => asked.filter((file) => /^(w780|w1280|original)\//.test(file)),
    /** The held requests, once there is one. */
    async held(): Promise<Route[]> {
      await expect.poll(() => waiting.length).toBeGreaterThan(0);
      return waiting;
    },
  };
}

const main = (page: Page) => page.getByRole("main");
const picture = (page: Page) => main(page).locator(".hero-recede-band img");

/** The picture has arrived and finished fading in. */
async function shown(page: Page) {
  await expect.poll(() => picture(page).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  await expect(picture(page)).toHaveCSS("opacity", "1");
}

/**
 * Where the things over the band are, once the page has finished arriving: the words rise into
 * place, and a box read while they do is not where they stay.
 */
async function places(page: Page) {
  await settled(page);
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter(
          (one) =>
            one.timeline instanceof DocumentTimeline &&
            one.effect?.getComputedTiming().endTime !== Infinity,
        )
        .map((one) => one.finished),
    ),
  );
  return Promise.all(
    [
      main(page).locator("[data-title-poster] .poster"),
      page.getByRole("heading", { level: 1 }),
      main(page).locator(".hero-recede-band"),
    ].map((one) => one.boundingBox()),
  );
}

for (const [size, viewport, bucket] of [
  ["390", PHONE, "w780"],
  ["1360", DESKTOP, "w1280"],
] as const) {
  test(`at ${size} a title you have and one you haven't ask for the ${bucket} file alone`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    for (const [url, wide] of [
      [`/titles/${owned.libraryEntryId}`, ownedWide],
      [unownedUrl, unownedWide],
    ] as const) {
      await page.unrouteAll();
      const files = await artwork(page);
      await page.goto(url);
      await shown(page);
      await page.waitForLoadState("networkidle");
      expect(files.wide(), url).toEqual([`${bucket}${wide}`]);
    }
  });

  test(`at ${size} a title that isn't in the database gets its picture from TMDB's summary`, async ({
    page,
    tmdb,
  }) => {
    await page.setViewportSize(viewport);
    const files = await artwork(page);
    const film = tmdb({});
    await page.goto(`/catalogue/film/${film.tmdbId}`);
    await shown(page);
    await page.waitForLoadState("networkidle");
    expect(files.wide()).toEqual([`${bucket}/e2e-backdrop.jpg`]);
  });

  /* Here React makes the images itself; on a full load the browser reads them from markup. */
  test(`at ${size} a title opened from Library asks for the ${bucket} file alone`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    const files = await artwork(page);
    await page.goto("/library");
    await page.evaluate(() => Object.assign(window, { sameDocument: true }));
    /* The cell is a button on a phone and a link on a computer. */
    await main(page)
      .getByRole("listitem")
      .filter({ hasText: owned.titleName })
      .locator("a, button")
      .first()
      .click();
    await shown(page);
    await page.waitForLoadState("networkidle");
    expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
    expect(files.wide()).toEqual([`${bucket}${ownedWide}`]);
  });
}

for (const [which, url, poster, wide] of [
  ["a title you have", () => `/titles/${owned.libraryEntryId}`, () => owned.posterPath, () => ownedWide],
  ["a title you haven't", () => unownedUrl, () => unownedPoster, () => unownedWide],
] as const) {
  test(`the poster is asked for before the wide picture on ${which}`, async ({ page }) => {
    await page.setViewportSize(PHONE);
    const files = await artwork(page);
    await page.goto(url());
    await shown(page);
    const first = files.asked.findIndex((file) => file.endsWith(poster()));
    const second = files.asked.findIndex((file) => file.endsWith(wide()));
    expect(first, files.asked.join()).toBeGreaterThanOrEqual(0);
    expect(second, files.asked.join()).toBeGreaterThan(first);
  });
}

/* The server asks for the poster ahead of its markup by itself. A page made in the browser
   asks in the order it makes its images, and a list draws a smaller poster file than the
   title page does, so both of these are asked for here. */
test("the poster is asked for before the wide picture on a title opened from a list", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const files = await artwork(page);
  await page.goto(listUrl);
  const link = main(page).locator(`a[href="${unownedUrl}"]`).first();
  await expect(link).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  const soFar = files.asked.length;
  await link.click();
  await shown(page);
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  const since = files.asked.slice(soFar);
  const first = since.indexOf(`w342${unownedPoster}`);
  const second = since.indexOf(`w780${unownedWide}`);
  expect(first, since.join()).toBeGreaterThanOrEqual(0);
  expect(second, since.join()).toBeGreaterThan(first);
});

/** The top of the page as drawn, raw: the band, the poster and the words. */
async function pixels(page: Page): Promise<Buffer> {
  return sharp(await page.screenshot({ animations: "disabled" })).raw().toBuffer();
}

/** The band's own colour behind where the picture goes. */
async function paintedColour(page: Page) {
  return main(page)
    .locator(".hero-recede-band")
    .evaluate((band) => getComputedStyle(band).getPropertyValue("--band").trim());
}

for (const fate of ["answers 404", "is dropped", "never answers"] as const) {
  test(`a wide picture that ${fate} leaves the colour, no broken image, and nothing moved`, async ({
    page,
  }) => {
    await page.setViewportSize(PHONE);
    const files = await artwork(page, { held: true });
    await page.goto(`/titles/${owned.libraryEntryId}`, { waitUntil: "commit" });
    const [route] = await files.held();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    /* On its way: the colour alone. */
    await expect(picture(page)).toHaveCSS("opacity", "0");
    expect(await picture(page).evaluate((img: HTMLImageElement) => img.complete)).toBe(false);
    expect(await paintedColour(page)).toBe(bandFor(COLOUR));
    await expect
      .poll(() =>
        main(page)
          .locator("[data-title-poster] img")
          .evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0),
      )
      .toBe(true);
    const before = { places: await places(page), pixels: await pixels(page) };

    if (fate === "answers 404") await route!.fulfill({ status: 404, body: "" });
    if (fate === "is dropped") await route!.abort();
    if (fate !== "never answers") {
      await expect
        .poll(() => picture(page).evaluate((img: HTMLImageElement) => img.complete))
        .toBe(true);
    }

    await expect(picture(page)).toHaveCSS("opacity", "0");
    expect(await picture(page).evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(0);
    expect(await places(page)).toEqual(before.places);
    expect((await pixels(page)).equals(before.pixels)).toBe(true);
  });
}

for (const motion of ["no-preference", "reduce"] as const) {
  test(`a wide picture that arrives late ${motion === "reduce" ? "just appears with reduced motion" : "fades in"}, and nothing moves`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: motion });
    await page.setViewportSize(PHONE);
    const files = await artwork(page, { held: true });
    await page.goto(`/titles/${owned.libraryEntryId}`, { waitUntil: "commit" });
    const [route] = await files.held();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(picture(page)).toHaveCSS("opacity", "0");
    const before = await places(page);

    await picture(page).evaluate((img) => {
      img.addEventListener("transitionrun", () => img.setAttribute("data-faded", ""));
    });
    await route!.fulfill({ contentType: "image/svg+xml", body: WIDE });
    await shown(page);
    expect(await picture(page).getAttribute("data-faded")).toBe(
      motion === "no-preference" ? "" : null,
    );
    expect(await places(page)).toEqual(before);
  });
}

test("a picture that arrived before the page's scripts ran is still shown", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await artwork(page);
  const scripts: Route[] = [];
  let holding = true;
  await page.route("**/_next/static/**/*.js", (route) => {
    if (holding) scripts.push(route);
    else return route.continue();
  });
  await page.goto(`/titles/${owned.libraryEntryId}`, { waitUntil: "commit" });
  await expect
    .poll(() => picture(page).evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  /* Nobody was listening when it arrived. */
  await expect(picture(page)).toHaveCSS("opacity", "0");
  expect(scripts.length).toBeGreaterThan(0);

  holding = false;
  await Promise.all(scripts.splice(0).map((route) => route.continue()));
  await expect(picture(page)).toHaveCSS("opacity", "1");
});

for (const [size, viewport] of [
  ["390", PHONE],
  ["1360", DESKTOP],
] as const) {
  test(`nothing in the band or the page is blurred or filtered, at ${size}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await artwork(page);
    for (const url of [`/titles/${owned.libraryEntryId}`, unownedUrl]) {
      await page.goto(url);
      await shown(page);
      const found = await main(page).evaluate((root) =>
        [root, ...root.querySelectorAll("*")].flatMap((element) =>
          ["", "::before", "::after", "::backdrop"].flatMap((pseudo) => {
            const style = getComputedStyle(element, pseudo || null);
            const inBand = element.closest(".hero-recede-band") !== null;
            return [style.filter, style.backdropFilter].some((value) =>
              /* The band takes no filter at all; the page, no blur. */
              inBand ? value !== "none" && value !== "" : value.includes("blur"),
            )
              ? [`${element.tagName}.${element.getAttribute("class")}${pseudo}`]
              : [];
          }),
        ),
      );
      expect(await main(page).locator(".hero-recede-band *").count()).toBeGreaterThan(0);
      expect(found, url).toEqual([]);
    }
  });
}
