import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Spec #638, section 4 (#644) — one typeface, in a real browser: no serif is declared, the
 * word *Tonight* over the artwork stays large text, a clamped title shows its letters
 * whole, no measured heading's letters reach what is under it, and a long word in a
 * dialog's heading stays inside the dialog.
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
    { name: "Tonight's featured title", path: () => "/up-next", heading: "#tonight-featured-title" },
    {
      name: "a title's page",
      path: () => `/titles/${featured.libraryEntryId}`,
      heading: "main h1",
    },
    { name: "a section heading", path: () => "/up-next", heading: "#tonight-list-title" },
  ];

  for (const surface of surfaces) {
    test(`${surface.name} keeps its letters off what is under it, ${device}`, async ({ page }) => {
      await page.setViewportSize(size);
      await page.goto(surface.path());
      const heading = page.locator(surface.heading);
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
