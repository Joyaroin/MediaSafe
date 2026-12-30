import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import sharp from "sharp";

import { bandFor, TITLE_SCRIM, titleScrimAlpha } from "@/app/poster-tint";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import {
  seedShowWithSeason,
  seedWatchingShow,
  type SeededTitle,
} from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { settled } from "./support/view-transition";

/**
 * The title hero's band in a real browser — Charcoal, issue #398, which replaced issue
 * #361's per-theme wash. The hero takes `bandFor(colour)`, one value in both themes, and a
 * title with no colour shows `raised` there.
 *
 * The colour is written straight onto the fixture title rather than extracted: fixture
 * posters are not real TMDB images, and extraction has its own tests
 * (`tests/poster-colour.test.ts`, `tests/poster-colour-fill.test.ts`).
 *
 * It also reads issue #709's scrim off the screen over pure white and pure black artwork:
 * §10's floors behind every line of the words, no visible edge anywhere in the band, and
 * the stops measured from the top of the words. And it holds the one thing
 * `tests/poster-tint.test.ts` has to take as given: that no small text sits higher in the
 * words than `TITLE_SCRIM.smallTextFrom`.
 */

const COLOUR = "#aa3119";

let tinted: SeededTitle;
let plain: SeededTitle;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  tinted = await seedWatchingShow(session.userId);
  plain = await seedWatchingShow(session.userId);

  const pool = createPool(requireDatabaseUrl());
  try {
    await drizzle(pool, { schema })
      .update(schema.title)
      .set({ posterColour: COLOUR })
      .where(eq(schema.title.name, tinted.titleName));
  } finally {
    await pool.end();
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "title-tint-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "title-tint-session.json") });

/**
 * The page a reader sees. While it streams in, React can hold a second copy of it, `<main>`
 * and all, in a hidden element: a role is never found in there, and a bare selector is.
 */
const main = (page: Page) => page.getByRole("main");

/** The hero's band layer: the `--band` it reads, and whether it painted `sunk`. */
async function heroBand(
  page: Page,
  entry: SeededTitle,
): Promise<{ band: string | null; paintsSunk: boolean }> {
  await page.goto(`/titles/${entry.libraryEntryId}`);
  await expect(page.getByRole("heading", { level: 1, name: entry.titleName })).toBeVisible();
  return main(page).locator(".hero-recede-band").evaluate((el) => {
    const band = getComputedStyle(el).getPropertyValue("--band").trim();
    // `sunk` resolved the way the browser resolves it, on a probe beside the band.
    const probe = document.createElement("div");
    probe.style.backgroundColor = "var(--color-sunk)";
    el.appendChild(probe);
    const sunk = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      band: band === "" ? null : band,
      paintsSunk: getComputedStyle(el).backgroundColor === sunk,
    };
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`the hero takes the poster's band, the same value in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const { band, paintsSunk } = await heroBand(page, tinted);
    expect(band).toBe(bandFor(COLOUR));
    expect(paintsSunk).toBe(false);
  });

  test(`a title with no colour shows sunk where the band would be, in ${theme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    const { band, paintsSunk } = await heroBand(page, plain);
    expect(band).toBeNull();
    expect(paintsSunk).toBe(true);
  });
}

/** WCAG's contrast ratio of two sRGB colours, 0 to 255 a channel. `tests/support/contrast.ts`
 *  has the same, and imports Vitest, which Playwright can't load. */
function contrast(a: readonly number[], b: readonly number[]): number {
  const luminance = (colour: readonly number[]) =>
    colour
      .map((value) => value / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, at) => sum + value * [0.2126, 0.7152, 0.0722][at]!, 0);
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

/** A long name takes three lines on a phone, and two on a computer. */
const LONG_NAME =
  "The Extraordinarily Unfortunate Gentleman Who Could Not Possibly Stop Watching Television";

/** The artwork a title page's band can be at its worst. */
const ARTWORK = { white: "#fff", black: "#000" } as const;

/** The title's wide picture made one flat colour, drawn as the page draws it. */
async function openOverFlatArtwork(
  page: Page,
  entry: SeededTitle,
  { artwork, theme }: { artwork: keyof typeof ARTWORK; theme: "light" | "dark" },
): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  await page.route("https://image.tmdb.org/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="${ARTWORK[artwork]}"/></svg>`,
    }),
  );
  await page.goto(`/titles/${entry.libraryEntryId}`);
  await expect(main(page).locator(".hero-recede-band img")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect
    .poll(() =>
      main(page)
        .locator(".hero-recede-band img")
        .evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  /* It fades in once it has loaded. */
  await expect(main(page).locator(".hero-recede-band img")).toHaveCSS("opacity", "1");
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
}

/** The screen's pixels, and a reader of one of them. */
async function screen(page: Page) {
  const { data, info } = await sharp(await page.screenshot())
    .raw()
    .toBuffer({ resolveWithObject: true });
  return (x: number, y: number): [number, number, number] => {
    const at = (Math.round(y) * info.width + Math.round(x)) * info.channels;
    return [data[at]!, data[at + 1]!, data[at + 2]!];
  };
}

/** The words' own column, the row it sits at the foot of, and the poster. */
async function places(page: Page) {
  /* The name is inside a wrapper of its own. */
  const column = page.getByRole("heading", { level: 1 }).locator("xpath=../..");
  const row = column.locator("xpath=../..");
  return {
    column,
    row,
    words: (await column.boundingBox())!,
    band: (await row.boundingBox())!,
    poster: (await main(page).locator("[data-title-poster] .poster").boundingBox())!,
  };
}

let short: SeededTitle;
let long: SeededTitle;

test.describe("the scrim under the words", () => {
  test.beforeAll(async () => {
    const session = await seedFixtureSession();
    short = await seedShowWithSeason(session.userId, { episodes: 2, watched: [1] });
    long = await seedShowWithSeason(session.userId, {
      episodes: 2,
      watched: [1],
      abandoned: true,
    });

    const pool = createPool(requireDatabaseUrl());
    try {
      const db = drizzle(pool, { schema });
      for (const [seeded, name] of [
        [short, "Up"],
        [long, LONG_NAME],
      ] as const) {
        const [entry] = await db
          .select({ titleId: schema.libraryEntry.titleId })
          .from(schema.libraryEntry)
          .where(eq(schema.libraryEntry.id, seeded.libraryEntryId));
        await db
          .update(schema.title)
          .set({ name, backdropPath: `/e2e-wide-${seeded.libraryEntryId}.jpg` })
          .where(eq(schema.title.id, entry!.titleId));
      }
    } finally {
      await pool.end();
    }

    writeFileSync(
      path.join(__dirname, ".auth", "title-scrim-session.json"),
      JSON.stringify(toStorageState(session), null, 2),
    );
  });

  test.use({ storageState: path.join(__dirname, ".auth", "title-scrim-session.json") });

  for (const size of [
    { width: 360, height: 780 },
    { width: 390, height: 844 },
    { width: 1360, height: 900 },
  ]) {
    for (const theme of ["light", "dark"] as const) {
      for (const artwork of ["white", "black"] as const) {
        /**
         * Handoff §10's floors, read off the screen: every pixel behind each line of the
         * words, against that line's own colour. 3:1 for the name, which is large text,
         * and 4.5:1 for the rest.
         */
        test(`every line clears its floor over ${artwork} artwork, ${theme}, ${size.width} wide`, async ({
          page,
        }) => {
          await page.setViewportSize(size);
          for (const title of [short, long]) {
            await openOverFlatArtwork(page, title, { artwork, theme });
            const { column } = await places(page);
            /* On a phone the long name is at its smallest, on three lines (#719). */
            if (title === long && size.width < 1024) {
              expect(
                await column.locator("h1").evaluate((h1) => {
                  const style = getComputedStyle(h1);
                  return [style.fontSize, Math.round(h1.clientHeight / parseFloat(style.lineHeight))];
                }),
              ).toEqual(["26px", 3]);
            }
            const lines = await column.evaluate((column) => {
              const context = document.createElement("canvas").getContext("2d")!;
              const visibleLines = column.querySelectorAll(
                ':scope > div > h1, :scope > p, :scope > button[aria-haspopup="menu"] > span:not([aria-hidden])',
              );
              return [...visibleLines].map((line) => {
                context.fillStyle = getComputedStyle(line).color;
                context.fillRect(0, 0, 1, 1);
                const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
                const letters = document.createRange();
                letters.selectNodeContents(line);
                /* A cut name's clipped lines are not drawn. */
                const own = line.getBoundingClientRect();
                return {
                  large: line.tagName === "H1",
                  colour: [r!, g!, b!],
                  boxes: [...letters.getClientRects()]
                    .map((box) => ({
                      left: box.left,
                      right: box.right,
                      top: Math.max(box.top, own.top),
                      bottom: Math.min(box.bottom, own.bottom),
                    }))
                    .filter((box) => box.bottom > box.top && box.right > box.left),
                };
              });
            });
            /* The name, the line under it, and the state button's word. */
            expect(lines).toHaveLength(3);
            expect(lines.every((line) => line.boxes.length > 0)).toBe(true);

            await column.evaluate((one) => (one.style.visibility = "hidden"));
            const pixel = await screen(page);
            for (const [at, line] of lines.entries()) {
              let worst = Infinity;
              for (const box of line.boxes) {
                for (let y = Math.ceil(box.top); y < box.bottom - 1; y += 1) {
                  for (let x = Math.ceil(box.left); x < box.right - 1; x += 1) {
                    worst = Math.min(worst, contrast(line.colour, pixel(x, y)));
                  }
                }
              }
              expect(worst, `line ${at} of ${title.titleName}`).toBeGreaterThanOrEqual(
                line.large ? 3 : 4.5,
              );
            }
          }
        });

        test(`no edge shows above, beside or under the words over ${artwork} artwork, ${theme}, ${size.width} wide`, async ({
          page,
        }) => {
          await page.setViewportSize(size);
          for (const title of [short, long]) {
            await openOverFlatArtwork(page, title, { artwork, theme });
            const { column, words, band, poster } = await places(page);
            /* The band alone: the scrim over the artwork, with nothing drawn on it. */
            await column.evaluate((one) => (one.style.visibility = "hidden"));
            await main(page)
              .locator("[data-title-poster]")
              .evaluate((one) => (one.style.visibility = "hidden"));
            await page
              .getByRole("link", { name: /^Back to/ })
              .evaluate((one) => (one.style.visibility = "hidden"));
            const pixel = await screen(page);

            /* From well above the scrim to under the band's foot, over its whole width:
               beside the words and behind where the poster hangs. */
            const top = Math.max(0, Math.floor(words.y) - 160);
            const bottom = Math.ceil(band.y + band.height) + 8;
            const left = Math.ceil(band.x);
            const right = Math.floor(band.x + band.width) - 1;
            expect(poster.x).toBeGreaterThan(left);
            let step = 0;
            let where = "";
            for (let y = top; y < bottom; y += 1) {
              for (let x = left; x < right; x += 1) {
                const here = pixel(x, y);
                for (const next of [pixel(x + 1, y), pixel(x, y + 1)]) {
                  for (let channel = 0; channel < 3; channel += 1) {
                    const difference = Math.abs(here[channel]! - next[channel]!);
                    if (difference > step) {
                      step = difference;
                      where = `${x},${y}`;
                    }
                  }
                }
              }
            }
            expect(step, `${title.titleName}, at ${where}`).toBeLessThanOrEqual(4);

            /* Solid at the foot, all along it: the band's last row is the page's ground, to
               the step or two a gradient is dithered by. */
            const foot = Math.floor(band.y + band.height) - 1;
            const ground = pixel(left, bottom);
            let showing = 0;
            for (let x = left; x < right; x += 1) {
              for (let channel = 0; channel < 3; channel += 1) {
                showing = Math.max(showing, Math.abs(pixel(x, foot)[channel]! - ground[channel]!));
              }
            }
            expect(showing, `${title.titleName}, the foot`).toBeLessThanOrEqual(2);
          }
        });
      }
    }

    /**
     * Where the scrim starts is read off the screen too, in the margin beside the words: how
     * much `ground` lies over the artwork at each depth from the words' own top, against
     * `TITLE_SCRIM`. A scrim measured from the row would not move with the name.
     */
    for (const [theme, artwork] of [
      ["dark", "white"],
      ["light", "black"],
    ] as const) {
      test(`the scrim is measured from the top of the words, ${size.width} wide, ${theme}`, async ({
        page,
      }) => {
        await page.setViewportSize(size);
        const tops: number[] = [];
        for (const title of [short, long]) {
          await openOverFlatArtwork(page, title, { artwork, theme });
          const { words, band } = await places(page);
          tops.push(words.y);
          const pixel = await screen(page);
          const x = Math.floor(band.x + band.width) - 6;
          /* The top of the page is above the words' box, so it is the artwork alone. */
          const art = pixel(x, 1)[0];
          const ground = pixel(x, Math.ceil(band.y + band.height) + 6)[0];
          expect(Math.abs(art - ground)).toBeGreaterThan(200);
          const cover = (offset: number) => (art - pixel(x, words.y + offset)[0]) / (art - ground);

          /* Clear where the words' box starts, then the stops, each at its own depth. */
          expect(cover(-111), title.titleName).toBeLessThanOrEqual(0.01);
          for (const offset of [-75, -47, -20, 0, 20]) {
            expect(
              Math.abs(cover(offset) - titleScrimAlpha(offset)),
              `${title.titleName}, ${offset}px from the words: ${cover(offset)}`,
            ).toBeLessThanOrEqual(0.03);
          }
        }
        /* And the two names did put the words at different heights. */
        expect(tops[0]! - tops[1]!).toBeGreaterThan(30);
      });
    }
  }
});

/**
 * No small text sits higher in the words than the depth where the scrim reaches the
 * small-text floor, which is what `tests/poster-tint.test.ts` takes as given.
 */
for (const { label, width, height } of [
  { label: "phone", width: 390, height: 844 },
  { label: "desktop", width: 1280, height: 860 },
] as const) {
  test(`no small text sits above the depth where the scrim reaches the small-text floor, ${label}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`/titles/${tinted.libraryEntryId}`);
    const heading = page.getByRole("heading", { level: 1, name: tinted.titleName });
    await expect(heading).toBeVisible();

    const offsets = await heading.evaluate((h1) => {
      const name = h1.parentElement!;
      const column = name.parentElement!;
      const textTop = column.getBoundingClientRect().top;
      const smallText = column.querySelectorAll(
        ':scope > p, :scope > button[aria-haspopup="menu"] > span:not([aria-hidden])',
      );
      return [...smallText].map((line) => line.getBoundingClientRect().top - textTop);
    });

    /* The line under the name and the state. */
    expect(offsets.length).toBe(2);
    for (const offset of offsets) {
      expect(offset).toBeGreaterThanOrEqual(TITLE_SCRIM.smallTextFrom);
    }
  });
}
