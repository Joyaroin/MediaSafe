import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import sharp from "sharp";
import { describe, expect, it } from "vitest";

import AppleIcon from "@/app/apple-icon";
import manifest from "@/app/manifest";
import { PressMark, Wordmark } from "@/app/press-mark";
import { DARK_THEME_COLOR, LIGHT_THEME_COLOR, THEME_COLOR_SCHEME } from "@/app/theme-color";

/**
 * Issue #308 — the phone scene launches without browser chrome.
 *
 * Not named in #300's "Modules under test" list, which enumerates the other six
 * changes in that spec. `manifest.ts` and `theme-color.ts` are still exactly the shape
 * that list already establishes elsewhere — a plain function/plain values over no DOM and
 * no clock — so they are tested the same way as `gesture-rules` and `restoration`: direct
 * import, called in node, asserted on the return value.
 *
 * The acceptance criterion is explicit that this must exist: "A test asserts the
 * manifest's display mode, theme colour and icon set, so a later edit cannot drop them
 * silently."
 */

const ROOT = join(__dirname, "..");
const CSS = readFileSync(join(ROOT, "app/globals.css"), "utf8");

/** Reads a token's single declaration site — the palette test's own `declaredOnce`,
 *  reused here so the expected colours come from the stylesheet rather than from a
 *  second typed copy of the value this file would then have to keep in sync by hand.
 *  Reads `oklch()` since issue #327, not hex — see `tests/palette.test.ts`'s own
 *  `declaredOnce` for why. */
function declaredOnce(name: string): string {
  const all = [...CSS.matchAll(new RegExp(`^\\s*--${name}:\\s*(oklch\\([^;]+?\\));`, "gim"))];
  expect(all, `--${name} must have exactly one declaration site`).toHaveLength(1);
  return all[0][1].trim();
}

describe("the web app manifest", () => {
  const result = manifest();

  it("declares standalone display", () => {
    expect(result.display).toBe("standalone");
  });

  it("names the application", () => {
    expect(result.name).toBe("MediaSafe");
  });

  /**
   * Static fields — `manifest.json` has no `prefers-color-scheme` to read, the same
   * limitation `app/icon.svg`'s own docblock names for the favicon. So this fixes to the
   * dark palette's ground.
   */
  it("declares a theme colour fixed to the dark palette's ground", () => {
    expect(result.theme_color).toBe(declaredOnce("dark-ground"));
    expect(result.background_color).toBe(declaredOnce("dark-ground"));
  });

  it("declares an icon set built from the icon already in the tree", () => {
    expect(result.icons?.length).toBeGreaterThan(0);
    expect(result.icons?.map((icon) => icon.src)).toContain("/icon.svg");

    const svgIcon = result.icons?.find((icon) => icon.src === "/icon.svg");
    expect(svgIcon?.type).toBe("image/svg+xml");
  });
});

describe("the status bar's colour, in both schemes", () => {
  /**
   * This is the reactive half — `<meta name="theme-color" media="...">` — that the
   * manifest's own static field cannot be, because a manifest is fetched once and a
   * media query inside it has nowhere to attach. `app/layout.tsx`'s `viewport` export
   * reads this constant rather than declaring the pairs inline, so this file can assert
   * the values without importing `app/layout.tsx` itself — which pulls in `next/font`
   * and fails outside a Next build (verified: `Archivo is not a function` under vitest).
   */
  it("matches the light ground and the dark ground, not a new literal", () => {
    expect(LIGHT_THEME_COLOR).toBe(declaredOnce("ground"));
    expect(DARK_THEME_COLOR).toBe(declaredOnce("dark-ground"));
  });

  it("carries both schemes as the pair Next's viewport API expects", () => {
    expect(THEME_COLOR_SCHEME).toEqual([
      { media: "(prefers-color-scheme: light)", color: LIGHT_THEME_COLOR },
      { media: "(prefers-color-scheme: dark)", color: DARK_THEME_COLOR },
    ]);
  });
});

/**
 * The safe dial — spec #638, section 6. One drawing, on a 32 grid, in two fixed colours.
 * The favicon (`app/icon.svg`), the mark beside the name and the touch icon are each held
 * to it, for shape and colour.
 */
const TILE = "#090909";
const CORAL = "#ff978f";
const DRAWING = `<rect width="32" height="32" rx="7.5" fill="${TILE}"/>
<g stroke="${CORAL}" stroke-width="3.2" stroke-linecap="round" fill="none"><circle cx="16" cy="16" r="8.8"/>
<path d="M16 7.2V3.8M23.6 20.4l3 1.7M8.4 20.4l-3 1.7"/></g><path d="M13.3 11.6v8.8l7.2-4.4z" fill="${CORAL}"/>`;

/** Everything a drawing paints: each element inside the `<svg>`, with how deep it sits (so
 *  what a group hands down is part of the shape) and every attribute it carries. */
function shapes(markup: string): string[] {
  const found: string[] = [];
  let depth = 0;
  const tags = markup.replace(/<!--[\s\S]*?-->/g, "").matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)(\/?)>/g);
  for (const [, closing, name, attributes, selfClosing] of tags) {
    if (name === "svg") continue;
    if (closing) {
      depth -= 1;
      continue;
    }
    const pairs = [...attributes.matchAll(/([\w:-]+)="([^"]*)"/g)].map((a) => `${a[1]}=${a[2]}`);
    found.push(`${depth} ${name} ${pairs.sort().join(" ")}`);
    if (!selfClosing) depth += 1;
  }
  return found;
}

const viewBox = (markup: string) => markup.match(/<svg\b[^>]*\bviewBox="([^"]*)"/)?.[1];

async function pixels(image: Buffer) {
  return sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

describe("the favicon", () => {
  const icon = readFileSync(join(ROOT, "app/icon.svg"), "utf8");

  it("is the drawing", () => {
    expect(viewBox(icon)).toBe("0 0 32 32");
    expect(shapes(icon)).toEqual(shapes(DRAWING));
  });

  /** A tab draws the file as XML, where one stray `--` in its comment is a broken
   *  document and no icon at all. */
  it("parses as an image", async () => {
    const { info } = await pixels(Buffer.from(icon));

    expect([info.width, info.height]).toEqual([32, 32]);
  });
});

describe("the mark beside the name", () => {
  const mark = renderToStaticMarkup(createElement(PressMark));

  it("is the drawing, in the same fixed colours in every scheme", () => {
    expect(viewBox(mark)).toBe("0 0 32 32");
    expect(shapes(mark)).toEqual(shapes(DRAWING));
  });

  it("is hidden from screen readers beside the word", () => {
    const wordmark = renderToStaticMarkup(createElement(Wordmark, { markClassName: "h-5 w-5" }));

    expect(wordmark).toMatch(/<svg\b[^>]*aria-hidden="true"/);
    expect(wordmark).toContain(">MediaSafe</span>");
  });
});

describe("the apple touch icon", () => {
  /**
   * Read off the PNG the route serves, against a second rasteriser's picture of the
   * drawing with its corners squared, because iOS rounds them itself. The two disagree
   * only about how to shade an edge, so wherever the reference is one flat colour the
   * icon has to be exactly that colour.
   */
  it("is the drawing as a full, opaque 180px square", async () => {
    const icon = await pixels(Buffer.from(await AppleIcon().arrayBuffer()));
    const reference = await pixels(
      Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="180" height="180">` +
          `${DRAWING.replace(' rx="7.5"', "")}</svg>`,
      ),
    );
    expect([icon.info.width, icon.info.height]).toEqual([180, 180]);
    expect([reference.info.width, reference.info.height]).toEqual([180, 180]);

    const colourAt = (data: Buffer, x: number, y: number) =>
      `#${data.subarray((y * 180 + x) * 4, (y * 180 + x) * 4 + 3).toString("hex")}`;
    const flat: Record<string, number> = {};
    const wrong: string[] = [];
    let farOff = 0;
    let seeThrough = 0;

    for (let y = 0; y < 180; y += 1) {
      for (let x = 0; x < 180; x += 1) {
        const at = (y * 180 + x) * 4;
        if (icon.data[at + 3] !== 255) seeThrough += 1;
        if ([0, 1, 2].some((c) => Math.abs(icon.data[at + c] - reference.data[at + c]) > 96)) {
          farOff += 1;
        }

        const colour = colourAt(reference.data, x, y);
        const isFlat = [-1, 0, 1].every((dy) =>
          [-1, 0, 1].every((dx) => {
            const nx = Math.min(179, Math.max(0, x + dx));
            const ny = Math.min(179, Math.max(0, y + dy));
            return colourAt(reference.data, nx, ny) === colour;
          }),
        );
        if (!isFlat) continue;
        flat[colour] = (flat[colour] ?? 0) + 1;
        if (colourAt(icon.data, x, y) !== colour) {
          wrong.push(`${x},${y} is ${colourAt(icon.data, x, y)}, not ${colour}`);
        }
      }
    }

    // The reference really drew both colours; a blank one would agree with a blank icon.
    expect(Object.keys(flat).sort()).toEqual([TILE, CORAL]);
    expect(flat[TILE]).toBeGreaterThan(10_000);
    expect(flat[CORAL]).toBeGreaterThan(3_000);

    expect(seeThrough).toBe(0);
    expect(wrong.slice(0, 5)).toEqual([]);
    expect(farOff).toBeLessThan(50);
  });
});
