import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFilm } from "./support/fixture-film";
import {
  seedShowWithSeason,
  seedUnwatchedTitle,
  seedWatchingShow,
  seedWatchlistFilms,
  type SeededTitle,
} from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Spec #638, section 5 (#642), in a real browser: pointing fills or brightens, picking fills,
 * the keyboard draws a ring that nothing cuts off, and the rails and the grid keep room to
 * draw in round a poster.
 */

let listId: string;
let seasons: SeededTitle;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  const titles: SeededTitle[] = [];
  // Enough of each to overflow a phone's rail.
  for (let n = 0; n < 6; n += 1) titles.push(await seedWatchingShow(session.userId));
  for (let n = 0; n < 4; n += 1) titles.push(await seedUnwatchedTitle(session.userId, "show"));
  for (let n = 0; n < 6; n += 1) titles.push(await seedFilm(session.userId, { watched: true }));
  for (let n = 0; n < 4; n += 1) {
    await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], abandoned: true });
  }
  seasons = await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });
  // Coming up's rows: these films have dates to come.
  await seedWatchlistFilms(session.userId, 6);

  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    const entries = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(
        inArray(
          schema.libraryEntry.id,
          titles.slice(0, 2).map((one) => one.libraryEntryId),
        ),
      );
    const [row] = await db
      .insert(schema.list)
      .values({ userId: session.userId, name: "Ring list" })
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
    // A second season, so the title page draws season chips.
    const [show] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, seasons.libraryEntryId));
    await db.insert(schema.episode).values({
      titleId: show.titleId,
      tmdbEpisodeId: Math.floor(Math.random() * 2_000_000_000),
      seasonNo: 2,
      episodeNo: 1,
      name: "Second Season",
      airDate: "2024-01-01",
    });
  } finally {
    await pool.end();
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "selection-and-focus-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "selection-and-focus-session.json") });

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1360, height: 900 };

/** The entrance animations have run: a tile still rising is not where it will be. */
async function settled(page: Page): Promise<void> {
  await page.waitForFunction(
    // A scroll-driven animation (the title page's receding head) never stops running.
    () =>
      document
        .getAnimations()
        .every((one) => !(one.timeline instanceof DocumentTimeline) || one.playState !== "running"),
    undefined,
    { timeout: 30_000 },
  );
}

/** A token as the browser computes it, in whichever scheme the page is in. */
function token(page: Page, name: string): Promise<string> {
  return page.evaluate((variable) => {
    const probe = document.createElement("div");
    probe.style.backgroundColor = `var(${variable})`;
    document.body.appendChild(probe);
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  }, name);
}

/**
 * What the focused control draws — the ring, or a field's inset line — and whether all of it
 * can be seen. Read two ways: no ancestor that clips cuts the box it is drawn in, and the
 * screen's own pixels on each of its four sides are `text`.
 */
async function focusDrawn(page: Page): Promise<string[]> {
  const drawn = await page.evaluate(() => {
    const focused = document.activeElement as HTMLElement;
    const well = focused.closest<HTMLElement>(".field-well");
    const field = focused.matches("input, select, textarea") && well !== null;
    const ringed = [focused, ...focused.querySelectorAll<HTMLElement>("*"), focused.parentElement!]
      .find((one) => {
        const style = getComputedStyle(one);
        return style.outlineStyle === "solid" && style.outlineWidth === "2px";
      });
    const target = field ? well : ringed;
    if (target === undefined || target === null) return null;

    const style = getComputedStyle(target);
    const rect = target.getBoundingClientRect();
    // How far past the box the drawing reaches: a ring `3px` out and `2px` thick, a line inside.
    const reach = field ? 0 : parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
    const problems: string[] = [];
    if (field && !(style.boxShadow.includes("inset") && style.boxShadow.includes("2px"))) {
      problems.push(`field line is ${style.boxShadow}`);
    }
    if (!field && style.outlineOffset !== "3px") problems.push(`offset ${style.outlineOffset}`);

    const box = {
      left: rect.left - reach,
      top: rect.top - reach,
      right: rect.right + reach,
      bottom: rect.bottom + reach,
    };
    for (let up = target.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const of = getComputedStyle(up);
      const contained = of.contentVisibility === "auto" || of.contain.includes("paint");
      const clips = contained || of.overflowX !== "visible" || of.overflowY !== "visible";
      if (!clips || up === document.body) continue;
      const margin =
        contained || of.overflowX === "clip" ? parseFloat(of.overflowClipMargin) || 0 : 0;
      const edge = up.getBoundingClientRect();
      const cut =
        box.left < edge.left - margin - 0.5 ||
        box.top < edge.top - margin - 0.5 ||
        box.right > edge.right + margin + 0.5 ||
        box.bottom > edge.bottom + margin + 0.5;
      if (cut) problems.push(`cut by ${up.tagName}.${up.className}`);
    }
    // Half a pixel of slack: scroll positions are whole and boxes are not.
    if (
      box.left < -0.5 ||
      box.top < -0.5 ||
      box.right > innerWidth + 0.5 ||
      box.bottom > innerHeight + 0.5
    ) {
      problems.push(`off screen ${JSON.stringify(box)}`);
    }

    // The middle of the drawing on each side: `4px` outside for a ring, `1px` inside for a line.
    const at = field ? -1 : reach - 1;
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    return {
      problems,
      points: [
        { side: "top", x, y: rect.top - at },
        { side: "bottom", x, y: rect.bottom + at },
        { side: "left", x: rect.left - at, y },
        { side: "right", x: rect.right + at, y },
      ],
    };
  });
  if (drawn === null) return ["no ring and no field line"];

  const shot = await page.screenshot({ animations: "disabled", caret: "hide" });
  const text = await token(page, "--color-text");
  const missed = await page.evaluate(
    async ({ png, points, colour }) => {
      const image = new Image();
      image.src = `data:image/png;base64,${png}`;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = image.width;
      canvas.height = image.height;
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      const pixel = (x: number, y: number) => context.getImageData(x, y, 1, 1).data;
      const want = (() => {
        const probe = document.createElement("canvas").getContext("2d")!;
        probe.fillStyle = colour;
        probe.fillRect(0, 0, 1, 1);
        return probe.getImageData(0, 0, 1, 1).data;
      })();
      return points
        .filter(({ x, y }) => {
          const got = pixel(Math.floor(x), Math.floor(y));
          return [0, 1, 2].some((channel) => Math.abs(got[channel] - want[channel]) > 40);
        })
        .map(({ side }) => `${side} side not drawn`);
    },
    { png: shot.toString("base64"), points: drawn.points, colour: text },
  );
  if (missed.length > 0) {
    await test.info().attach(`shot-${Math.round(drawn.points[3]!.y)}`, { body: shot, contentType: "image/png" });
    return [...drawn.problems, ...missed.map((one) => `${one} ${JSON.stringify(drawn.points[3])}`)];
  }
  return [...drawn.problems, ...missed];
}

/** Tab through the whole page, and report every stop whose focus is not wholly drawn. */
async function tabThrough(page: Page): Promise<{ stops: string[]; broken: string[] }> {
  const stops: string[] = [];
  const broken: string[] = [];
  for (let n = 0; n < 150; n += 1) {
    await page.keyboard.press("Tab");
    const stop = await page.evaluate(() => {
      const focused = document.activeElement as HTMLElement | null;
      if (focused === null || focused === document.body) return null;
      if (focused.dataset.tabSeen) return null;
      focused.dataset.tabSeen = "1";
      const words = focused.getAttribute("aria-label") ?? focused.textContent ?? "";
      return `${focused.tagName.toLowerCase()} ${words.replace(/\s+/g, " ").trim().slice(0, 50)}`;
    });
    if (stop === null) break;
    stops.push(stop);
    await settled(page);
    const problems = await focusDrawn(page);
    if (problems.length > 0) broken.push(`${stop}: ${problems.join(", ")}`);
  }
  return { stops, broken };
}

const SCREENS = [
  { name: "Library", url: "/library", stops: 12 },
  { name: "Library's grid", url: "/library?view=show&section=watching", stops: 8 },
  { name: "You", url: "/you", stops: 10 },
  { name: "Search", url: "/search", stops: 8 },
  { name: "Settings", url: "/settings", stops: 8 },
  { name: "Coming up", url: "/coming-up", stops: 8 },
] as const;

for (const viewport of [PHONE, DESKTOP]) {
  for (const screen of SCREENS) {
    test(`every stop on ${screen.name} is whole at ${viewport.width}`, async ({ page }) => {
      test.setTimeout(240_000);
      await page.setViewportSize(viewport);
      await page.goto(screen.url);
      await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      if (screen.name === "Search") {
        await expect(page.getByRole("heading", { name: "Recently added" })).toBeVisible();
      }
      await settled(page);
      const { stops, broken } = await tabThrough(page);
      // The walk happened: it reached the page's own controls, not only the navigation.
      expect(stops.length, stops.join("\n")).toBeGreaterThanOrEqual(screen.stops);
      expect(broken).toEqual([]);
    });
  }
}

/**
 * The room round each poster: on each side, how far to the nearest edge that would cut what is
 * drawn there. A rail's sides are read at its two ends — its first poster at rest and its last
 * once scrolled there — since a tile half scrolled away is meant to be cut. Sideways, the
 * screen's own edge is the limit wherever it is nearer.
 */
function roomRound(page: Page) {
  return page.evaluate(() => {
    const measure = (poster: Element) => {
      const rect = poster.getBoundingClientRect();
      const room = { top: Infinity, bottom: Infinity, left: Infinity, right: Infinity };
      for (let up = poster.parentElement; up && up !== document.body; up = up.parentElement) {
        // The poster's own box clips its picture, not what is drawn round it.
        if (up.classList.contains("poster")) continue;
        const of = getComputedStyle(up);
        const contained = of.contentVisibility === "auto" || of.contain.includes("paint");
        if (!contained && of.overflowX === "visible" && of.overflowY === "visible") continue;
        const margin = contained ? parseFloat(of.overflowClipMargin) || 0 : 0;
        const edge = up.getBoundingClientRect();
        room.top = Math.min(room.top, rect.top - edge.top + margin);
        room.bottom = Math.min(room.bottom, edge.bottom - rect.bottom + margin);
        room.left = Math.min(room.left, rect.left - edge.left + margin);
        room.right = Math.min(room.right, edge.right - rect.right + margin);
      }
      return { ...room, toLeft: rect.left, toRight: innerWidth - rect.right };
    };

    const tracks = [...document.querySelectorAll("main ol")].filter((track) =>
      track.querySelector(".poster"),
    );
    return tracks.flatMap((track) => {
      const posters = [...track.querySelectorAll(".poster")];
      const sideways = getComputedStyle(track).overflowX === "auto";
      const all = posters.map(measure);
      const vertical = all.map(({ top, bottom }) => ({ top, bottom }));
      if (!sideways) {
        return [{ vertical, sides: all }];
      }
      track.scrollLeft = 0;
      const first = measure(posters[0]);
      track.scrollLeft = track.scrollWidth;
      const last = measure(posters.at(-1)!);
      track.scrollLeft = 0;
      // Only the end the poster is at: the far side of the first is another poster.
      return [
        {
          vertical,
          sides: [
            { ...first, right: Infinity },
            { ...last, left: Infinity },
          ],
        },
      ];
    });
  });
}

const DRAWN = [
  { name: "Library's shelves", url: "/library" },
  { name: "Library's grid", url: "/library?view=show&section=watching" },
  { name: "You's rails", url: "/you" },
  { name: "Search's rails", url: "/search" },
] as const;

for (const viewport of [PHONE, DESKTOP]) {
  for (const screen of DRAWN) {
    test(`${screen.name} leave 24px round a poster at ${viewport.width}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.goto(screen.url);
      await expect(page.locator("main ol .poster").first()).toBeVisible();
      await settled(page);

      const tracks = await roomRound(page);
      expect(tracks.length).toBeGreaterThan(0);
      for (const { vertical, sides } of tracks) {
        for (const { top, bottom } of vertical) {
          expect(top).toBeGreaterThanOrEqual(24);
          expect(bottom).toBeGreaterThanOrEqual(24);
        }
        for (const { left, right, toLeft, toRight } of sides) {
          // A phone's gutter is `22px`, and the screen ends there.
          expect(left).toBeGreaterThanOrEqual(Math.min(24, toLeft) - 0.5);
          expect(right).toBeGreaterThanOrEqual(Math.min(24, toRight) - 0.5);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(viewport.width);
    });
  }
}

// From the desktop breakpoint up, beside the sidebar.
for (const width of [1024, 1280]) {
  test(`Coming up's list never makes the page scroll sideways at ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/coming-up");
    await expect(page.locator("main ul .poster").first()).toBeVisible();
    await settled(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test("a rail moves for a tile the keyboard reaches cut off, and for nothing else", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await page.goto("/library");
  await settled(page);
  const rail = page.locator("main ol").first();
  const tiles = rail.locator("button");
  const scrolled = () => rail.evaluate((el) => el.scrollLeft);
  const cut = await tiles.evaluateAll((all) =>
    all.findIndex((one) => one.getBoundingClientRect().right > innerWidth),
  );
  // There is a whole tile before the cut one, and the cut one shows in part.
  expect(cut).toBeGreaterThan(0);
  const peek = (await tiles.nth(cut).boundingBox())!;
  expect(peek.x).toBeLessThan(PHONE.width);

  // A press that focuses the cut tile leaves the rail where it is.
  await page.mouse.move(peek.x + 4, peek.y + 20);
  await page.mouse.down();
  await expect(tiles.nth(cut)).toBeFocused();
  expect(await scrolled()).toBe(0);
  await page.mouse.move(2, 2);
  await page.mouse.up();

  // By keyboard: a whole tile leaves it too, and the cut one is brought in.
  await tiles.first().focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(tiles.first()).toBeFocused();
  expect(await scrolled()).toBe(0);
  for (let n = 0; n < cut; n += 1) await page.keyboard.press("Tab");
  await expect(tiles.nth(cut)).toBeFocused();
  await expect.poll(scrolled).toBeGreaterThan(0);
  await expect
    .poll(() => tiles.nth(cut).evaluate((el) => el.getBoundingClientRect().right))
    .toBeLessThanOrEqual(PHONE.width - 5);
});

test("a picked poster keeps its outline, and focused shows the ring as well", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/library?view=show&section=watching");
  await settled(page);
  const cell = page.locator("main li button").nth(1);
  const outline = () =>
    cell.evaluate((el) => ({
      own: `${getComputedStyle(el).outlineStyle} ${getComputedStyle(el).outlineOffset}`,
      after: `${getComputedStyle(el, "::after").outlineStyle} ${getComputedStyle(el, "::after").outlineOffset}`,
    }));

  await cell.hover();
  await page.mouse.down();
  // The hold has landed: the cell says it is picked.
  await expect(cell).toHaveAttribute("aria-pressed", "true");
  await page.mouse.up();
  await expect(cell).toHaveAttribute("aria-pressed", "true");
  expect(await outline()).toEqual({ own: "solid -2px", after: "none 0px" });

  // Away and back by keyboard, so the focus is the keyboard's.
  await cell.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(cell).toBeFocused();
  await settled(page);
  expect(await outline()).toEqual({ own: "solid 3px", after: "solid -2px" });
  expect(await focusDrawn(page)).toEqual([]);
});

for (const scheme of ["light", "dark"] as const) {
  test(`what is picked is filled, and what is not has a line, in ${scheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.setViewportSize(DESKTOP);
    await page.goto("/settings");
    const [sunk, text, ground, hair, accent] = await Promise.all(
      ["--color-sunk", "--color-text", "--color-ground", "--color-hair", "--color-accent"].map(
        (name) => token(page, name),
      ),
    );
    const colourOf = (locator: Locator, property: "backgroundColor" | "color") =>
      locator.evaluate((el, key) => getComputedStyle(el)[key], property);

    const current = page.locator('aside a[aria-current="page"]');
    await expect.poll(() => colourOf(current.locator("[data-selection-fill]"), "backgroundColor")).toBe(sunk);
    expect(await colourOf(current.locator("svg"), "color")).toBe(accent);
    await expect.poll(() => colourOf(current, "color")).toBe(text);

    const segment = page.locator('[role="group"] button[aria-pressed="true"]');
    expect(await colourOf(segment.locator("[data-selection-fill]"), "backgroundColor")).toBe(sunk);
    const track = await segment.evaluate((el) => getComputedStyle(el.parentElement!).boxShadow);
    expect(track).toContain(hair);
    const field = await page
      .locator(".field-well")
      .first()
      .evaluate((el) => getComputedStyle(el).boxShadow);
    expect(field).toContain(hair);

    await page.goto(`/titles/${seasons.libraryEntryId}`);
    // By role: React's hidden copy of a page still arriving has these too.
    const chips = page.getByRole("main").getByRole("group", { name: "Choose a season" });
    const picked = chips.getByRole("button", { pressed: true });
    const unpicked = chips.getByRole("button", { pressed: false });
    expect(await colourOf(picked.locator("[data-selection-fill]"), "backgroundColor")).toBe(text);
    await expect.poll(() => colourOf(picked.locator("span").first(), "color")).toBe(ground);
    expect(await unpicked.locator("span").first().evaluate((el) => getComputedStyle(el).boxShadow)).toContain(hair);

    // The phone bar: the coral icon alone, with nothing filled behind it.
    await page.setViewportSize(PHONE);
    await page.goto("/search");
    const tab = page.locator('nav.phone-tab-bar a[aria-current="page"]');
    expect(await colourOf(tab.locator("svg"), "color")).toBe(accent);
    const fills = await tab.evaluate((el) =>
      [el, ...el.querySelectorAll("*")]
        .map((one) => getComputedStyle(one).backgroundColor)
        .filter((colour) => colour !== "rgba(0, 0, 0, 0)"),
    );
    expect(fills).toEqual([]);
  });
}

test("a list row under the pointer, and a pressed card, are sunk", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto(`/lists/${listId}`);
  await page.getByRole("button", { name: "List", exact: true }).click();
  const sunk = await token(page, "--color-sunk");
  const row = page.locator("main li a").first();
  await row.hover();
  await expect.poll(() => row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(sunk);

  await page.goto("/library?view=lists");
  const card = page.locator("main a.pressable.bg-raised").first();
  await card.hover();
  await page.mouse.down();
  await expect.poll(() => card.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(sunk);
  // Let go somewhere else, so nothing opens.
  await page.mouse.move(2, 2);
  await page.mouse.up();
});

/**
 * Where the fill is in every frame from the press until it rests: what the next frame draws,
 * whatever the machine's speed.
 */
async function travel(page: Page, group: Locator, option: Locator): Promise<number[]> {
  const frames = group.evaluate(
    (root) =>
      new Promise<number[]>((resolve) => {
        const fill = () => root.querySelector("[data-selection-fill]")!.getBoundingClientRect().x;
        const from = fill();
        const seen: number[] = [];
        let still = 0;
        const step = () => {
          const x = fill();
          if (x !== from || seen.length > 0) {
            still = x === seen.at(-1) ? still + 1 : 0;
            seen.push(x);
          }
          if (still < 10) requestAnimationFrame(step);
          else resolve(seen);
        };
        root.addEventListener("click", () => requestAnimationFrame(step), { once: true, capture: true });
        root.setAttribute("data-recording", "");
      }),
  );
  await expect(group).toHaveAttribute("data-recording", "");
  await option.click();
  return frames;
}

for (const reducedMotion of ["no-preference", "reduce"] as const) {
  test(`the fill ${reducedMotion === "reduce" ? "jumps" : "travels"} with motion ${reducedMotion}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await page.setViewportSize(DESKTOP);

    const check = async (group: Locator, option: Locator) => {
      await settled(page);
      const frames = await travel(page, group, option);
      await expect(option).toHaveAttribute("aria-pressed", "true");
      const rest = frames.at(-1)!;
      const between = frames.filter((x) => Math.abs(x - rest) > 0.5);
      if (reducedMotion === "reduce") expect(between).toEqual([]);
      else expect(between.length).toBeGreaterThan(0);
    };

    await page.goto("/settings");
    const appearance = page.locator('[role="group"][aria-label="Appearance"]');
    await check(appearance, appearance.getByRole("button", { name: "Dark" }));

    await page.goto(`/titles/${seasons.libraryEntryId}`);
    const chips = page.locator('[aria-label="Choose a season"]');
    await check(chips, chips.getByRole("button", { name: "Season 2" }));
  });
}

/**
 * The words and icons of a group's options that the fill is over now, and whether each is painted
 * above it. Read from what the browser hits first, once the fill can be hit at all.
 */
function underFill(group: Locator): Promise<{ option: string; above: boolean }[]> {
  return group.evaluate((root) => {
    const fill = root.querySelector<HTMLElement>("[data-selection-fill]")!;
    const area = fill.getBoundingClientRect();
    fill.style.setProperty("pointer-events", "auto", "important");
    const found = [...root.children].flatMap((option) =>
      [...option.children]
        .filter((part) => part !== fill)
        .flatMap((part) => {
          const box = part.getBoundingClientRect();
          const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
          if (x < area.left || x > area.right || y < area.top || y > area.bottom) return [];
          const stack = document.elementsFromPoint(x, y);
          const words = stack.findIndex((one) => part.contains(one));
          return [
            { option: option.textContent!, above: words >= 0 && words < stack.indexOf(fill) },
          ];
        }),
    );
    fill.style.removeProperty("pointer-events");
    return found;
  });
}

for (const by of ["keyboard", "mouse"] as const) {
  test(`the fill passes under the words of the options between, picked by ${by}`, async ({
    page,
  }) => {
    await page.setViewportSize(DESKTOP);
    await page.clock.install();
    await page.goto("/settings");
    const group = page.locator('[role="group"][aria-label="Appearance"]');
    const dark = group.getByRole("button", { name: "Dark" });
    await expect(group.getByRole("button", { name: "System" })).toHaveAttribute("aria-pressed", "true");
    await settled(page);
    await page.waitForLoadState("networkidle");
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

    if (by === "keyboard") {
      await page.keyboard.press("Tab");
      await dark.focus();
      expect(await dark.evaluate((el) => el.matches(":focus-visible"))).toBe(true);
      await page.keyboard.press("Space");
    } else {
      await dark.click();
    }
    await expect(dark).toHaveAttribute("aria-pressed", "true");

    const passed: { option: string; above: boolean }[] = [];
    for (let frame = 0; frame < 60; frame += 1) {
      await page.clock.runFor(16);
      passed.push(...(await underFill(group)));
    }
    expect(new Set(passed.map(({ option }) => option))).toEqual(new Set(["System", "Light", "Dark"]));
    expect(passed.filter(({ above }) => !above)).toEqual([]);
  });
}

test("the sidebar's fill passes under every destination's icon and words, from a focused one", async ({
  page,
}) => {
  await page.setViewportSize(DESKTOP);
  await page.goto("/search");
  await settled(page);
  const nav = page.locator('aside nav[aria-label="Primary"]');
  const current = nav.locator('a[aria-current="page"]');
  await page.keyboard.press("Tab");
  await current.focus();
  expect(await current.evaluate((el) => el.matches(":focus-visible"))).toBe(true);

  // Held over each destination by hand: the sidebar's fill jumps, and this is about its layer.
  const names = await nav.locator("a").allTextContents();
  expect(names.length).toBe(5);
  for (const [n, option] of names.entries()) {
    await nav.evaluate((root, to) => {
      const fill = root.querySelector<HTMLElement>("[data-selection-fill]")!;
      fill.style.transform = "none";
      const by = root.children[to].getBoundingClientRect().y - fill.getBoundingClientRect().y;
      fill.style.transform = `translateY(${by}px)`;
    }, n);
    expect(await underFill(nav)).toEqual([
      { option, above: true },
      { option, above: true },
    ]);
  }
});

test("the Google connected apps link is a quiet button under its paragraph, and opens a new tab", async ({
  page,
  context,
}) => {
  await context.route("https://myaccount.google.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<p>stub</p>" }),
  );
  await page.goto("/settings/delete-account");
  const link = page.getByRole("link", { name: "Your Google connected apps" });
  const paragraph = page.getByText("Deleting your account here does not remove MediaSafe");
  const [above, button] = [await paragraph.boundingBox(), await link.boundingBox()];
  expect(button!.y).toBeGreaterThanOrEqual(above!.y + above!.height);
  expect(button!.height).toBeGreaterThanOrEqual(44);
  expect(await link.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
    await token(page, "--color-sunk"),
  );

  const [opened] = await Promise.all([context.waitForEvent("page"), link.click()]);
  await opened.waitForURL("https://myaccount.google.com/permissions");
  expect(new URL(page.url()).pathname).toBe("/settings/delete-account");
});

test("the reference id is a plain button with a copy icon, and says Copied", async ({
  page,
  context,
}) => {
  // The app shows a reference only when it can report to Sentry, so the build needs a DSN.
  // One that points nowhere will do: `NEXT_PUBLIC_SENTRY_DSN=http://e2e@localhost:<port>/1`.
  test.skip(!process.env.NEXT_PUBLIC_SENTRY_DSN, "needs a build with a Sentry DSN");
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize(PHONE);
  await page.goto("/search");
  // The search itself never arrives, which is the failure whose reference is shown.
  await page.route("**/search", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.getByRole("searchbox").fill("anything");
  const reference = page.getByRole("button", { name: /^Reference / }).first();
  await expect(reference).toBeVisible({ timeout: 30_000 });
  const id = (await reference.innerText()).replace("Reference ", "").trim();
  expect(id.length).toBeGreaterThan(8);
  await expect(reference.locator("svg")).toBeVisible();
  await expect(page.getByText("Copied")).toHaveCount(0);

  // `44px` of target round a line of words: a press just above the words is the button's.
  await reference.scrollIntoViewIfNeeded();
  const box = (await reference.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y - 9);
  await expect(page.getByText("Copied")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
});
