import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { liftColourFor } from "@/app/poster-tint";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";
import { THEME_STORAGE_KEY } from "@/lib/theme";

import { seedWatchingShow, seedWatchlistFilms, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Spec #638 (#646) in a real browser: a poster lifts 7px under a mouse, with a soft shadow in
 * the title's own colour (#363's glow, before it), in grids, rails and shelves. Nothing clips
 * it, nothing lifts on touch or with reduced motion, and a press puts it flat at once.
 *
 * The colour is written straight onto the fixture title, for `title-tint.spec.ts`'s
 * reason: fixture posters are not real images.
 */

const COLOUR = "#1e3cdc";
const LIFT = 7;

let coloured: SeededTitle;
let plain: SeededTitle;
let listId: string;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  coloured = await seedWatchingShow(session.userId);
  plain = await seedWatchingShow(session.userId);
  const shows = [coloured, plain];
  // Enough of each for a rail to scroll and the grid to have a second row.
  for (let n = 0; n < 7; n += 1) shows.push(await seedWatchingShow(session.userId));
  await seedWatchlistFilms(session.userId, 8);

  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    await db
      .update(schema.title)
      .set({ posterColour: COLOUR })
      .where(eq(schema.title.name, coloured.titleName));

    const entries = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(
        inArray(
          schema.libraryEntry.id,
          shows.map((one) => one.libraryEntryId),
        ),
      );
    const [row] = await db
      .insert(schema.list)
      .values({ userId: session.userId, name: "Lift list" })
      .returning({ id: schema.list.id });
    listId = row.id;
    await db.insert(schema.listMembership).values(
      entries.map((entry, position) => ({
        listId: row.id,
        titleId: entry.titleId,
        userId: session.userId,
        position,
      })),
    );
  } finally {
    await pool.end();
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "poster-glow-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "poster-glow-session.json") });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1360, height: 900 };

/** The entrance animations and any transition have run. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(
    () =>
      document
        .getAnimations()
        .every((one) => !(one.timeline instanceof DocumentTimeline) || one.playState !== "running"),
    undefined,
    { timeout: 30_000 },
  );
}

const SURFACES = [
  {
    name: "Library's shelves",
    url: () => "/library",
    tiles: (page: Page) => page.locator("main ol").first().locator("button"),
  },
  {
    name: "Library's grid",
    url: () => "/library?view=show&section=watching",
    tiles: (page: Page) => page.locator("main ol button"),
  },
  {
    name: "You's rails",
    url: () => "/you",
    tiles: (page: Page) => page.locator("main ol").first().locator("a"),
  },
  {
    name: "Search's rails",
    url: () => "/search",
    tiles: (page: Page) => page.locator("main ol").first().locator("a"),
  },
  {
    name: "a list's Icons view",
    url: () => `/lists/${listId}`,
    tiles: (page: Page) => page.locator("main ol > li"),
  },
  {
    name: "Coming up's films",
    url: () => "/coming-up",
    tiles: (page: Page) =>
      page
        .locator("section", { has: page.getByRole("heading", { name: "Upcoming films" }) })
        .locator("ol a"),
  },
] as const;

const [, GRID, YOU, , LIST] = SURFACES;

async function open(page: Page, surface: (typeof SURFACES)[number]): Promise<Locator> {
  await page.goto(surface.url());
  const tiles = surface.tiles(page);
  await expect(tiles.first().locator(".poster")).toBeVisible();
  await settled(page);
  return tiles;
}

/** How far the tile's poster has risen from the tile, which holds still. */
function rise(tile: Locator): Promise<number> {
  return tile.evaluate((el) =>
    Math.round(
      el.getBoundingClientRect().top - el.querySelector(".poster")!.getBoundingClientRect().top,
    ),
  );
}

/** The shadow cast by the box round the poster. */
function shadow(tile: Locator): Promise<string> {
  return tile.evaluate(
    (el) => getComputedStyle(el.querySelector(".poster")!.parentElement!).boxShadow,
  );
}

/** A tile scrolled to the middle of the screen and pointed at, with its transition over. */
async function point(page: Page, tile: Locator): Promise<void> {
  await tile.evaluate((el) => el.scrollIntoView({ block: "center", inline: "nearest" }));
  await tile.hover();
  expect(await tile.evaluate((el) => el.matches(":hover"))).toBe(true);
  await settled(page);
}

/**
 * What cuts the risen poster or its shadow: any ancestor that clips, the screen's sides, and,
 * as the browser hit-tests it, the top edge itself.
 */
function cuts(tile: Locator): Promise<string[]> {
  return tile.evaluate((el) => {
    const poster = el.querySelector(".poster")!;
    const box = poster.getBoundingClientRect();
    const shadow = getComputedStyle(poster.parentElement!).boxShadow;
    const [x, y, blur, spread] = shadow
      .match(/(-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px (-?[\d.]+)px/)!
      .slice(1)
      .map(Number);
    const side = blur / 2 + spread;
    const reach = {
      top: box.top - Math.max(0, side - y),
      bottom: box.bottom + side + y,
      left: box.left - side + x,
      right: box.right + side + x,
    };
    const problems: string[] = [];
    for (let up = poster.parentElement; up && up !== document.body; up = up.parentElement) {
      const of = getComputedStyle(up);
      const contained = of.contentVisibility === "auto" || of.contain.includes("paint");
      if (!contained && of.overflowX === "visible" && of.overflowY === "visible") continue;
      const margin = contained ? parseFloat(of.overflowClipMargin) || 0 : 0;
      const edge = up.getBoundingClientRect();
      if (
        reach.left < edge.left - margin - 0.5 ||
        reach.top < edge.top - margin - 0.5 ||
        reach.right > edge.right + margin + 0.5 ||
        reach.bottom > edge.bottom + margin + 0.5
      ) {
        problems.push(`cut by ${up.tagName}.${up.className}`);
      }
    }
    if (reach.left < 0 || reach.right > innerWidth) problems.push("past the screen's side");
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + 1);
    if (top === null || !poster.contains(top)) problems.push("the top edge is not the poster's");
    return problems;
  });
}

/** The computed form of a shadow in `colour`, to compare a tile's against. */
function shadowOf(page: Page, colour: string): Promise<string> {
  return page.evaluate((value) => {
    const probe = document.createElement("div");
    probe.style.boxShadow = `0 16px 30px -12px ${value}`;
    document.body.appendChild(probe);
    const computed = getComputedStyle(probe).boxShadow;
    probe.remove();
    return computed;
  }, colour);
}

const colouredShadow = (page: Page) => shadowOf(page, liftColourFor(COLOUR));

for (const viewport of [PHONE, DESKTOP]) {
  for (const surface of SURFACES) {
    test(`${surface.name}: the first and last posters lift, uncut, at ${viewport.width}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const tiles = await open(page, surface);
      const count = await tiles.count();
      expect(count).toBeGreaterThan(1);

      for (const index of [0, count - 1]) {
        const tile = tiles.nth(index);
        // A rail is read at its own end: the first tile at rest, the last once scrolled there.
        await tile.evaluate((el, last) => {
          el.closest("ol")!.scrollLeft = last ? 1e6 : 0;
          el.scrollIntoView({ block: "center", inline: "nearest" });
        }, index > 0);
        await page.mouse.move(0, 0);
        await settled(page);
        expect(await rise(tile)).toBe(0);
        expect(await shadow(tile)).toBe("none");
        const at = (await tile.boundingBox())!;

        await point(page, tile);
        expect(await rise(tile)).toBe(LIFT);
        expect(await shadow(tile)).not.toBe("none");
        expect(await cuts(tile)).toEqual([]);
        // The tile itself holds still.
        expect((await tile.boundingBox())!.y).toBeCloseTo(at.y, 0);
      }
    });
  }
}

test("a shadow is in the title's own colour, and black without one in light", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  for (const surface of [GRID, YOU]) {
    const tiles = await open(page, surface);
    const tile = tiles.filter({ hasText: coloured.titleName }).first();
    await point(page, tile);
    expect(await shadow(tile)).toBe(await colouredShadow(page));
    const other = tiles.filter({ hasText: plain.titleName }).first();
    await point(page, other);
    expect(await shadow(other)).toBe(await shadowOf(page, "rgb(0 0 0 / 45%)"));
  }
  // A list is given no colour, so even a coloured title casts the plain shadow there.
  const tiles = await open(page, LIST);
  const tile = tiles.filter({ hasText: coloured.titleName }).first();
  await point(page, tile);
  expect(await shadow(tile)).toBe(await shadowOf(page, "rgb(0 0 0 / 45%)"));
});

for (const scheme of ["system", "chosen"] as const) {
  test(`with no colour the shadow is faint in the ${scheme} dark, never a white glow`, async ({
    page,
  }) => {
    if (scheme === "chosen") {
      await page.addInitScript((key) => localStorage.setItem(key, "dark"), THEME_STORAGE_KEY);
      await page.emulateMedia({ colorScheme: "light" });
    } else {
      await page.emulateMedia({ colorScheme: "dark" });
    }
    const tiles = await open(page, GRID);
    expect(await page.locator("html").getAttribute("data-theme")).toBe(
      scheme === "chosen" ? "dark" : null,
    );
    const tile = tiles.filter({ hasText: plain.titleName }).first();
    await point(page, tile);
    const drawn = await shadow(tile);
    // `color-mix` of `text` and nothing: `text`'s own light colour, at a low alpha.
    const alpha = Number(drawn.match(/\/ ([\d.]+)\)/)![1]);
    expect(alpha).toBeGreaterThan(0);
    expect(alpha).toBeLessThanOrEqual(0.12);

    const other = tiles.filter({ hasText: coloured.titleName }).first();
    await point(page, other);
    expect(await shadow(other)).toBe(await colouredShadow(page));
  });
}

test("row thumbnails and a title page's own poster don't lift", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  const unmoved = async (poster: Locator) => {
    await expect(poster).toBeVisible();
    await settled(page);
    await poster.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const before = (await poster.boundingBox())!;
    await poster.hover();
    expect(await poster.evaluate((el) => el.matches(":hover"))).toBe(true);
    await settled(page);
    expect((await poster.boundingBox())!.y).toBeCloseTo(before.y, 0);
    expect(
      await poster.evaluate((el) => getComputedStyle(el.parentElement!).boxShadow),
    ).toBe("none");
  };

  await page.goto("/up-next");
  await unmoved(page.locator("main li .poster").first());

  await page.goto(`/lists/${listId}`);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(page.getByRole("button", { name: /^Reorder / }).first()).toBeVisible();
  await unmoved(page.locator("main li .poster").first());

  await page.goto(`/titles/${coloured.libraryEntryId}`);
  await unmoved(page.locator("main .poster").first());
});

test("a poster stays flat with reduced motion, and its shadow comes at once", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const surface of SURFACES) {
    const tiles = await open(page, surface);
    expect(await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)).toBe(
      true,
    );
    await point(page, tiles.first());
    // The hover arrived: it has its shadow.
    expect(await shadow(tiles.first())).not.toBe("none");
    expect(await rise(tiles.first())).toBe(0);
  }
});

test.describe("on a device that cannot hover", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

  test("nothing lifts or casts", async ({ page }) => {
    for (const surface of SURFACES) {
      const tiles = await open(page, surface);
      expect(await page.evaluate(() => matchMedia("(hover: hover)").matches)).toBe(false);
      await point(page, tiles.first());
      expect(await rise(tiles.first())).toBe(0);
      expect(await shadow(tiles.first())).toBe("none");
    }
  });
});

/** A point on the risen poster's top edge, above where the flat poster starts. */
async function topStrip(page: Page, tile: Locator): Promise<{ x: number; y: number }> {
  await point(page, tile);
  expect(await rise(tile)).toBe(LIFT);
  const flat = (await tile.boundingBox())!;
  const at = { x: flat.x + flat.width / 2, y: flat.y - LIFT + 1 };
  await page.mouse.move(at.x, at.y);
  expect(
    await tile.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), at),
  ).toBe(true);
  return at;
}

test("a press puts the poster flat at once, not eased back", async ({ page }) => {
  const tiles = await open(page, GRID);
  const tile = tiles.first();
  await point(page, tile);
  expect(await rise(tile)).toBe(LIFT);

  await tile.evaluate((el) => {
    const seen: string[] = [];
    (window as unknown as { seen: string[] }).seen = seen;
    el.addEventListener("transitionrun", (event) => {
      seen.push((event as TransitionEvent).propertyName);
    });
  });
  await page.mouse.down();
  // The press's own shrink runs, so the poster's own `translate` is what is read.
  expect(
    await tile.evaluate((el) => getComputedStyle(el.querySelector(".poster")!.parentElement!).translate),
  ).toBe("none");
  expect(await shadow(tile)).toBe("none");
  // The shrink's transition is reported, so the listener was live; the lift's is not.
  await page.waitForFunction(() => (window as unknown as { seen: string[] }).seen.includes("transform"));
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).not.toContain(
    "translate",
  );
  await page.mouse.move(2, 2);
  await page.mouse.up();
});

test("a hold on a risen poster's top edge still selects, and a picked one stays flat", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  const tiles = await open(page, GRID);
  const tile = tiles.first();
  const at = await topStrip(page, tile);
  await page.mouse.down();
  // A hand is never quite still, and a move is what tells a tile the pointer has left it.
  await page.mouse.move(at.x + 1, at.y);
  await expect(tile).toHaveAttribute("aria-pressed", "true");
  await page.mouse.up();
  await expect(tile).toHaveAttribute("aria-pressed", "true");

  await page.mouse.move(0, 0);
  await point(page, tile);
  expect(await rise(tile)).toBe(0);
  expect(await shadow(tile)).toBe("none");
  // One not picked still answers the pointer.
  await point(page, tiles.nth(1));
  expect(await rise(tiles.nth(1))).toBe(LIFT);
});

for (const surface of [GRID, YOU]) {
  test(`a click on a risen poster's top edge opens the title from ${surface.name}`, async ({
    page,
  }) => {
    const tiles = await open(page, surface);
    await topStrip(page, tiles.first());
    await page.mouse.down();
    await page.mouse.up();
    await expect(page).toHaveURL(/\/titles\//);
  });
}

test("a tile the keyboard is on stays flat under the pointer, so its ring is whole", async ({
  page,
}) => {
  for (const surface of [GRID, LIST]) {
    const tiles = await open(page, surface);
    const tile = tiles.first();
    const control = surface === LIST ? tile.locator("a") : tile;
    await page.keyboard.press("Shift");
    await control.focus();
    expect(await control.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    await point(page, tile);
    expect(await rise(tile)).toBe(0);
    expect(await shadow(tile)).toBe("none");
  }
});

test("a list's take-off button keeps the poster up, and its disc goes with it", async ({
  page,
}) => {
  const tiles = await open(page, LIST);
  const tile = tiles.first();
  const button = tile.getByRole("button", { name: /^Take / });
  const offset = () =>
    button.evaluate((el) =>
      Math.round(el.firstElementChild!.getBoundingClientRect().top - el.getBoundingClientRect().top),
    );
  await settled(page);
  const resting = await offset();
  await button.hover();
  await settled(page);
  expect(await rise(tile)).toBe(LIFT);
  expect(await offset()).toBe(resting - LIFT);
});

/** A list's first tile pointed at by its take-off button, and the risen disc in it. */
async function risenDisc(page: Page) {
  await page.setViewportSize(DESKTOP);
  const tiles = await open(page, LIST);
  const tile = tiles.first();
  const button = tile.getByRole("button", { name: /^Take / });
  await tile.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await button.hover();
  await settled(page);
  expect(await rise(tile)).toBe(LIFT);
  const disc = (await button.locator("> span").boundingBox())!;
  // Above the button's own top, where only the disc is under the pointer.
  expect(disc.y).toBeLessThan((await button.boundingBox())!.y - 1);
  return { tiles, tile, button, disc };
}

test("a click on the poster just above a list's risen take-off disc opens the title", async ({
  page,
}) => {
  const { tile, disc } = await risenDisc(page);
  const at = { x: disc.x + disc.width / 2, y: (await tile.boundingBox())!.y - LIFT + 1 };
  expect(at.y).toBeLessThan(disc.y);
  await page.mouse.move(at.x, at.y);
  await settled(page);
  expect(
    await tile
      .locator("a")
      .evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), at),
  ).toBe(true);
  await page.mouse.down();
  await page.mouse.up();
  await expect(page).toHaveURL(/\/titles\//);
});

// Last, because it takes a title off the list the tests above read.
test("a click on the top edge of a list's risen take-off disc takes the title off", async ({
  page,
}) => {
  const { tiles, button, disc } = await risenDisc(page);
  const before = await tiles.count();
  const at = { x: disc.x + disc.width / 2, y: disc.y + 1 };
  await page.mouse.move(at.x, at.y);
  await settled(page);
  expect(
    await button.evaluate((el, p) => el.contains(document.elementFromPoint(p.x, p.y)), at),
  ).toBe(true);
  await page.mouse.down();
  await page.mouse.up();
  await expect(tiles).toHaveCount(before - 1);
  await expect(page.locator("[data-undo-bar]").getByText("Taken off Lift list.")).toBeVisible();
});
