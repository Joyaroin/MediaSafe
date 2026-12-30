import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Spec #638, section 4 (#644) — one typeface, in a real browser: no serif is declared, the
 * word *Tonight* over the artwork stays large text, a clamped title shows its letters
 * whole, no measured heading's letters reach what is under it, and a long word in a
 * dialog's heading stays inside the dialog.
 *
 * Issue #719's size of a title page's name below `lg:` is swept at the end, from 320px up, at
 * browser font sizes set larger and smaller, in the fallback font and in the first frame.
 *
 * The names are written into the headings the app drew, because a section heading never
 * shows a title's name and only one show at a time is featured.
 */

let featured: SeededTitle;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  // The second is older, so it is listed under *Also ready* and gives Tonight a section heading.
  await seedShowWithSeason(session.userId, {
    episodes: 3,
    watched: [1],
    watchedAt: new Date(Date.now() - 60_000),
  });
  featured = await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "type-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "type-session.json") });

const SIZES = [
  ["phone", { width: 390, height: 844 }],
  ["desktop", { width: 1360, height: 900 }],
] as const;

/** `lines` is what the name has to take for the case to be the one it is named after. */
const NAMES = [
  { label: "a two-line title", text: null, lines: 2 },
  { label: "Shōgun", text: "Shōgun", lines: 1 },
  {
    label: "a long German title",
    text: "Überraschung in Österreich: die unglaubliche Geschichte der jungen Köchin, die mit ihren Knödeln später in Ägypten das große Glück fand",
    lines: null,
  },
  // Lower case with tall letters after the second line, so anything the box shows of a
  // third line would be measured.
  { label: "a title of many lines", text: "Grey" + " bold".repeat(60), lines: null },
  // One word wider than the heading at every size measured.
  { label: "a title of one long word", text: "Donaudampfschifffahrtsgesellschaftskapitänswitwe", lines: null },
] as const;

/**
 * Writes `text` into the heading — or, for `null`, words until it just takes a second line —
 * and measures the letters drawn: where the highest and lowest ink of the lines on show
 * falls, against the heading's own box and the top of the element under it.
 */
async function measure(heading: Locator, text: string | null) {
  return heading.evaluate(async (element, name) => {
    const target = element.querySelector("a") ?? element;

    const linesOf = () => {
      const node = target.firstChild as Text;
      const lines: { top: number; text: string }[] = [];
      const range = document.createRange();
      for (let index = 0; index < node.length; index += 1) {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        const rect = range.getClientRects()[0];
        if (rect === undefined) continue;
        const last = lines.at(-1);
        if (last === undefined || rect.top - last.top > 2) {
          lines.push({ top: rect.top, text: node.data[index] });
        } else {
          last.text += node.data[index];
        }
      }
      return lines;
    };

    if (name === null) {
      // Every word here has a letter that hangs below the line, so whichever ends the
      // second line, its foot is measured.
      target.textContent = "Grey";
      for (let words = 0; linesOf().length < 2 && words < 40; words += 1) {
        target.textContent += " jumping";
      }
    } else {
      target.textContent = name;
    }

    const style = getComputedStyle(element);
    const font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    // The subset a letter like *ō* needs is fetched when it is first drawn.
    await document.fonts.load(font, target.textContent!);
    await document.fonts.ready;

    const context = document.createElement("canvas").getContext("2d")!;
    context.font = font;

    const lines = linesOf();
    // Where the heading clamps, a longer name is cut off after its last line on show: the
    // second, or the third of a title's page on a phone (#709).
    const clamp = Number(style.getPropertyValue("-webkit-line-clamp"));
    const shown = style.overflow === "hidden" ? lines.slice(0, clamp) : lines;
    const inkOf = (line: { top: number; text: string }) => {
      const measured = context.measureText(line.text.trim());
      const baseline = line.top + measured.fontBoundingBoxAscent;
      return {
        top: baseline - measured.actualBoundingBoxAscent,
        bottom: baseline + measured.actualBoundingBoxDescent,
      };
    };
    const ink = shown.map(inkOf);
    const hidden = lines.slice(shown.length).map(inkOf);
    const box = element.getBoundingClientRect();
    // The next thing drawn after the heading, which may be outside its own wrapper.
    let before: Element = element;
    while (before.nextElementSibling === null) before = before.parentElement!;

    return {
      canvasFont: context.font,
      family: style.fontFamily,
      weight: style.fontWeight,
      lines: shown.length,
      // Only a clamped heading cuts off what falls outside its box.
      clipped: style.overflow === "hidden",
      boxTop: box.top,
      boxBottom: box.bottom,
      inkTop: Math.min(...ink.map((line) => line.top)),
      inkBottom: Math.max(...ink.map((line) => line.bottom)),
      hiddenTop: hidden.length === 0 ? null : Math.min(...hidden.map((line) => line.top)),
      longestWord: Math.max(
        ...target.textContent!.split(" ").map((word) => context.measureText(word).width),
      ),
      width: element.clientWidth,
      overAtTheSide: element.scrollWidth - element.clientWidth,
      belowTop: before.nextElementSibling.getBoundingClientRect().top,
    };
  }, text);
}

/** Half a pixel of rounding between the canvas's metrics and the layout's. */
const ROUNDING = 0.5;

const openAddToList = async (page: Page) => {
  await page.goto(`/titles/${featured.libraryEntryId}`);
  await page.getByRole("button", { name: `List: add ${featured.titleName} to a list` }).click();
};

/** Every dialog whose heading prints a name. */
const DIALOGS = [
  {
    name: "Add to a list",
    heading: "[id^=add-to-list-][id$=-h]",
    around: (word: string) => `Add “${word}” to a list`,
    // Its width is set, where the others grow with their heading until the screen stops them.
    fixedWidth: true,
    open: openAddToList,
  },
  {
    name: "Delete list",
    heading: "[id^=delete-list-]",
    around: (word: string) => `Delete “${word}”?`,
    fixedWidth: false,
    open: async (page: Page, device: string) => {
      const list = `Type ${device}`;
      await openAddToList(page);
      await page.getByRole("dialog").getByRole("textbox").fill(list);
      await page.getByRole("dialog").getByRole("textbox").press("Enter");
      await page.getByRole("dialog").getByRole("button", { name: "Done" }).click();
      await page.goto("/library?view=lists");
      await page.getByRole("link", { name: new RegExp(list) }).click();
      await page.getByLabel(`More for ${list}`).filter({ visible: true }).click();
      await page.getByRole("button", { name: "Delete list" }).click();
    },
  },
  {
    name: "the watch menu",
    heading: "#watch-menu-h",
    around: (word: string) => `Season 1, Episode 1 — ${word}`,
    fixedWidth: false,
    open: async (page: Page) => {
      await page.goto(`/titles/${featured.libraryEntryId}`);
      await page.getByRole("button", { name: /watched\. Change this watch$/ }).click();
    },
  },
];

for (const [device, size] of SIZES) {
  const surfaces = [
    {
      name: "Tonight's featured title",
      path: () => "/up-next",
      heading: (main: Locator) => main.locator("#tonight-featured-title"),
    },
    {
      name: "a title's page",
      path: () => `/titles/${featured.libraryEntryId}`,
      heading: (main: Locator) => main.getByRole("heading", { level: 1 }),
    },
    {
      name: "a section heading",
      path: () => "/up-next",
      heading: (main: Locator) => main.locator("#tonight-list-title"),
    },
  ];

  for (const surface of surfaces) {
    test(`${surface.name} keeps its letters off what is under it, ${device}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto(surface.path());
      /* By its role: React's hidden copy of a page still arriving has a `<main>` too. */
      const heading = surface.heading(page.getByRole("main"));
      await expect(heading).toBeVisible();

      for (const name of NAMES) {
        const at = await measure(heading, name.text);

        // The setup: the sans at the headings' weight, and a name of the length claimed.
        expect(at.family).toContain("Instrument Sans");
        expect(at.weight).toBe("650");
        expect(at.canvasFont).toContain("650");
        if (name.lines !== null) expect(at.lines, name.label).toBe(name.lines);

        expect(at.inkBottom, `${name.label}: over what is under it`).toBeLessThanOrEqual(
          at.belowTop + ROUNDING,
        );
        if (!at.clipped) continue;
        expect(at.inkBottom, `${name.label}: cut off at the foot`).toBeLessThanOrEqual(
          at.boxBottom + ROUNDING,
        );
        expect(at.inkTop, `${name.label}: cut off at the top`).toBeGreaterThanOrEqual(
          at.boxTop - ROUNDING,
        );
        if (name.label === "a title of one long word") {
          expect(at.longestWord, "the word is wider than the heading").toBeGreaterThan(at.width);
        }
        expect(at.overAtTheSide, `${name.label}: cut off at the side`).toBeLessThanOrEqual(0);
        // The box cuts off the next line whole: none of it shows under the last.
        if (name.label === "a title of many lines") {
          expect(at.hiddenTop, "the name has a line more than shows").not.toBeNull();
          expect(at.hiddenTop!, "a cut line shows").toBeGreaterThanOrEqual(
            at.boxBottom - ROUNDING,
          );
        }
      }
    });
  }

  for (const dialog of DIALOGS) {
    test(`a long word stays inside the heading of ${dialog.name}, ${device}`, async ({ page }) => {
      await page.setViewportSize(size);
      await dialog.open(page, device);
      const heading = page.locator(dialog.heading);
      await expect(heading).toBeVisible();

      const at = await measure(heading, dialog.around("Donaudampfschifffahrtsgesellschaft"));

      if (dialog.fixedWidth || device === "phone") {
        expect(at.longestWord, "the word is wider than the heading").toBeGreaterThan(at.width);
      }
      expect(at.overAtTheSide, "over the side").toBeLessThanOrEqual(0);
    });
  }

  test(`no serif is declared, and Tonight over the artwork is large text, ${device}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/up-next");
    const title = page.getByRole("heading", { level: 1, name: "Tonight" });
    await expect(title).toBeVisible();

    // Every `@font-face` the page declares. A family that is not among them is never asked for.
    const families = await page.evaluate(() => [...document.fonts].map((face) => face.family));
    expect(families).toEqual(expect.arrayContaining([expect.stringContaining("Instrument Sans")]));
    expect(families.filter((family) => /serif/i.test(family))).toEqual([]);

    // Large text, which the 3:1 its black scrim is held to depends on.
    const px = await title.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
    expect(px).toBeGreaterThanOrEqual(24);
  });
}

/* ── A title page's name below `lg:`, issue #719 ─────────────────────────────────────── */

/** `main` by its role: React's hidden copy of a page still arriving has a `<main>` too. */
const titleName = (page: Page) => page.getByRole("main").getByRole("heading", { level: 1 });

const SWEPT = [
  "Severance",
  "Westworld",
  "Wednesday",
  "Mindhunter",
  "Homecoming",
  /* 26 characters and 27. */
  "Mindhunter: Homecoming Two",
  "Mindhunter: Homecoming Four",
  "Spider-Man: Homecoming",
  "WOMAN MAMMOTH",
  /* Words Chromium's hyphenation or line balancing splits, at some width, though they fit. */
  "The Unfortunate Mindhunter Investigation",
  "the international representation committee",
  "Преступление и наказание",
  "오징어 게임",
  "千と千尋の神隠し",
  /* One word of 30 letters. */
  "Donaudampfschifffahrtsgesellsc",
];

/** Names in letters the estimate has widths for, so what it makes of them is close. */
const LATIN = SWEPT.filter((name) => /^[\x20-\x7e]+$/.test(name));

const WIDTHS = [320, 340, 360, 375, 390, 414, 430, 480, 540, 600, 720, 768, 900, 1023, 1024];

interface Named {
  readonly name: string;
  /** Its page as a title you haven't added, and as one you dropped. */
  readonly pages: readonly string[];
}

/** The name as drawn: its size, and any word the lines split. */
async function drawnName(page: Page) {
  return titleName(page).evaluate(async (h1) => {
    const style = getComputedStyle(h1);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    /* One test keeps the app's font away, and the load is then refused. */
    await document.fonts.load(`650 16px ${style.fontFamily}`, h1.textContent!).catch(() => {});
    await document.fonts.ready;
    const context = document.createElement("canvas").getContext("2d")!;
    const widthAt = (text: string, px: number) => {
      context.font = `650 ${px}px ${style.fontFamily}`;
      context.letterSpacing = `${-0.01 * px}px`;
      return context.measureText(text).width;
    };
    const node = h1.firstChild as Text;
    const size = parseFloat(style.fontSize);
    /* A word is what the browser may not break: to a space, to after a hyphen, or one Chinese
       or Japanese character. */
    const words = [
      ...node.data.matchAll(
        /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]|[^\s\-\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}]+-?/gu,
      ),
    ].map((found) => ({ word: found[0], from: found.index, to: found.index + found[0].length }));
    const range = document.createRange();
    const lineOf = (index: number) => {
      range.setStart(node, index);
      range.setEnd(node, index + 1);
      return Math.round(range.getClientRects()[0]!.top);
    };
    const split = words.filter(({ from, to }) => {
      for (let index = from + 1; index < to; index += 1) {
        if (Math.abs(lineOf(index) - lineOf(from)) > 2) return true;
      }
      return false;
    });
    const room = h1.clientWidth;
    const over = () =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const pageOver = over();
    /* How much of that is there with no name on the page. */
    (h1 as HTMLElement).style.display = "none";
    const pageOverWithoutName = over();
    (h1 as HTMLElement).style.display = "";
    return {
      size,
      rem,
      room,
      wide: matchMedia("(min-width: 64rem)").matches,
      split: split.map(({ word }) => word),
      splitThoughItFits: split
        .filter(({ word }) => widthAt(word, 1.625 * rem) <= room)
        .map(({ word }) => word),
      widest: Math.max(...words.map(({ word }) => widthAt(word, size))),
      pageOver,
      pageOverWithoutName,
      nameOver: h1.scrollWidth - h1.clientWidth,
      fonts: [...document.fonts]
        .filter((face) => face.family.replaceAll('"', "") === "Instrument Sans")
        .map((face) => face.status),
    };
  });
}

/** Everything that is wrong with the name as drawn, in words. */
function faultsOf(name: string, at: Awaited<ReturnType<typeof drawnName>>): string[] {
  const floor = 1.625 * at.rem;
  const ceiling = 2.8 * at.rem;
  const faults: string[] = [];
  /* At a browser font of 32px the row of buttons under the name is wider than a 390px
     screen by itself, so there only what the name adds is counted. */
  const allowed = at.rem > 26 ? at.pageOverWithoutName : 0;
  if (at.pageOver > allowed) faults.push(`the page scrolls ${at.pageOver}px sideways`);
  if (at.nameOver > 0) faults.push(`the name is ${at.nameOver}px wider than its box`);
  if (at.wide) {
    if (Math.abs(at.size - ceiling) > 0.05) faults.push(`${at.size}px from lg:, not ${ceiling}px`);
    return faults;
  }
  if (at.splitThoughItFits.length > 0) faults.push(`split though it fits: ${at.splitThoughItFits}`);
  if (at.size < floor - 0.05 || at.size > ceiling + 0.05) faults.push(`${at.size}px`);
  if ([...name].length > 26) {
    if (Math.abs(at.size - floor) > 0.05) faults.push(`${at.size}px over 26 characters`);
    return faults;
  }
  /* Above the floor, the widest word fits: the estimate is not too small. */
  if (at.size > floor + 0.05 && at.widest > at.room + 0.5) {
    faults.push(`the widest word is ${at.widest}px in ${at.room}px`);
  }
  /* And under Title size, it is not much smaller than it could be. */
  if (
    LATIN.includes(name) &&
    at.size > floor + 0.05 &&
    at.size < ceiling - 0.05 &&
    at.widest < 0.85 * at.room
  ) {
    faults.push(`smaller than it need be: ${at.widest}px in ${at.room}px`);
  }
  return faults;
}

test.describe("a title page's name, below lg:", () => {
  let swept: Named[];

  test.beforeAll(async () => {
    const session = await seedFixtureSession();
    const pool = createPool(requireDatabaseUrl());
    try {
      const db = drizzle(pool, { schema });
      swept = [];
      for (const name of SWEPT) {
        const tmdbId = Math.floor(Math.random() * 200_000_000);
        const [title] = await db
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
        const [entry] = await db
          .insert(schema.libraryEntry)
          .values({ userId: session.userId, titleId: title!.id, abandonedAt: new Date() })
          .returning({ id: schema.libraryEntry.id });
        swept.push({ name, pages: [`/catalogue/film/${tmdbId}`, `/titles/${entry!.id}`] });
      }
    } finally {
      await pool.end();
    }
    writeFileSync(
      path.join(__dirname, ".auth", "name-size-session.json"),
      JSON.stringify(toStorageState(session), null, 2),
    );
  });

  test.use({ storageState: path.join(__dirname, ".auth", "name-size-session.json") });
  test.describe.configure({ timeout: 240_000 });

  /** Opens a title's page and waits for its name. */
  async function open(page: Page, url: string, name: string) {
    await page.goto(url);
    await expect(titleName(page)).toHaveText(name, { timeout: 30_000 });
  }

  const named = (name: string) => swept.find((title) => title.name === name)!;

  test("from 320 up to lg:, no word splits that fits, and the page never widens", async ({
    page,
  }) => {
    const faults: string[] = [];
    const sizes: number[] = [];
    for (const title of swept) {
      for (const [at, url] of title.pages.entries()) {
        /* A title you haven't added is at the same size: a few widths say so. */
        const widths = at === 0 ? [320, 390, 720] : WIDTHS;
        await page.setViewportSize({ width: 390, height: 844 });
        await open(page, url, title.name);
        for (const width of widths) {
          await page.setViewportSize({ width, height: 844 });
          const drawn = await drawnName(page);
          expect(drawn.wide).toBe(width >= 1024);
          if (title.name === "Mindhunter") sizes.push(drawn.size);
          faults.push(
            ...faultsOf(title.name, drawn).map((fault) => `${title.name}, ${width}: ${fault}`),
          );
          /* The long word doesn't fit at 320 and is split, so a split is seen when there is one. */
          if (title.name.startsWith("Donau") && width === 320) {
            expect(drawn.split).toEqual([title.name]);
          }
        }
      }
    }
    expect(faults).toEqual([]);
    /* And a name did shrink: "Mindhunter" is smaller at 320 than at 720. */
    expect(Math.min(...sizes)).toBeLessThan(Math.max(...sizes) - 8);
  });

  test("at 390 with the browser's font set larger and smaller", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const devtools = await page.context().newCDPSession(page);
    await devtools.send("Page.enable");
    const faults: string[] = [];
    for (const font of [9, 12, 20, 26, 32]) {
      await devtools.send("Page.setFontSizes", { fontSizes: { standard: font, fixed: font } });
      for (const title of swept) {
        await open(page, title.pages[1]!, title.name);
        const drawn = await drawnName(page);
        expect(drawn.rem, "the browser's font is set").toBe(font);
        expect(drawn.wide).toBe(false);
        faults.push(
          ...faultsOf(title.name, drawn).map((fault) => `${title.name}, ${font}px: ${fault}`),
        );
      }
    }
    expect(faults).toEqual([]);
  });

  test("in the font that stands in while the app's own loads", async ({ page }) => {
    await page.route("**/*.woff2", (route) => route.abort());
    const faults: string[] = [];
    for (const name of LATIN) {
      await page.setViewportSize({ width: 390, height: 844 });
      await open(page, named(name).pages[1]!, name);
      for (const width of [320, 360, 390, 430]) {
        await page.setViewportSize({ width, height: 844 });
        const drawn = await drawnName(page);
        expect(drawn.fonts, "the app's font did not load").not.toContain("loaded");
        faults.push(
          ...faultsOf(name, drawn)
            /* The stand-in is narrower in places, which only leaves room over. */
            .filter((fault) => !fault.startsWith("smaller than"))
            .map((fault) => `${name}, ${width}: ${fault}`),
        );
      }
    }
    expect(faults).toEqual([]);
  });

  test("the size in the first painted frame is its last", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const url = named("Mindhunter").pages[1]!;
    /* The server writes the rule into the page: nothing has to run for it. */
    expect(await (await page.request.get(url)).text()).toContain("--name-size:clamp(1.625rem");

    /* The name's size in every frame it is drawn in, read before the frame is painted. */
    await page.addInitScript(() => {
      const sizes: string[] = [];
      Object.assign(window, { __sizes: sizes });
      const look = () => {
        for (const h1 of document.querySelectorAll("main h1")) {
          if (h1.getClientRects().length > 0) sizes.push(getComputedStyle(h1).fontSize);
        }
        requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    await page.route("**/*.woff2", async (route) => {
      await held;
      await route.continue();
    });
    const sizes = () => page.evaluate(() => (window as unknown as { __sizes: string[] }).__sizes);

    await page.goto(url, { waitUntil: "domcontentloaded" });
    await expect.poll(async () => (await sizes()).length, { timeout: 30_000 }).toBeGreaterThan(3);
    const first = (await sizes())[0]!;
    /* The app's font is still on its way, and the name is already between the two sizes. */
    expect(
      await page.evaluate(() =>
        [...document.fonts]
          .filter((face) => face.family.replaceAll('"', "") === "Instrument Sans")
          .map((face) => face.status),
      ),
    ).not.toContain("loaded");
    expect(parseFloat(first)).toBeGreaterThan(26);
    expect(parseFloat(first)).toBeLessThan(44.8);

    release();
    await page.waitForLoadState("load");
    await page.evaluate(() => document.fonts.ready);
    const drawn = (await sizes()).length;
    await expect.poll(async () => (await sizes()).length).toBeGreaterThan(drawn + 3);
    expect([...new Set(await sizes())]).toEqual([first]);
  });
});
