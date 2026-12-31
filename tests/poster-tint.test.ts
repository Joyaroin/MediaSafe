import { describe, expect, it } from "vitest";

import {
  BAND,
  bandFor,
  LIFT,
  liftColourFor,
  posterBandStyle,
  posterLiftStyle,
  TITLE_SCRIM,
  titleScrimAlpha,
  titleScrimGradient,
  TONIGHT_SCRIM,
  tonightScrimAlpha,
  tonightScrimVars,
  tonightShadeAlpha,
  tonightShadeGradient,
} from "@/app/poster-tint";
import { hexToOklch, inSrgbGamut, oklabToHex } from "@/lib/oklab";

import {
  gammaEncode,
  oklchToLinearSrgb,
  parseOklch,
  resolvedSrgb,
  wcagContrast,
} from "./support/contrast";

/**
 * A poster's colour in the roles it plays — the lift's shadow, the band — and the scrims that keep
 * text legible over artwork (handoff §10). Contrast is computed by `tests/contrast.test.ts`'s
 * own functions (`tests/support/contrast.ts`) against the same declarations. A poster can be
 * any colour, so each sweep is every hue at full and at low chroma, and every lightness a
 * poster's dominant colour could have.
 *
 * Issue #361's wash and its assertions went with it (Charcoal, issue #400): the band and
 * Tonight's featured block replaced the only two surfaces that painted it.
 */

/** A poster colour at every hue, from the darkest to the lightest and the dullest to the most vivid. */
function posterColours(): string[] {
  const colours: string[] = [];
  for (let h = 0; h < 360; h += 3) {
    for (const l of [0.05, 0.35, 0.65, 0.95]) {
      for (const c of [0.005, 0.05, 0.15, 0.3]) {
        const rad = (h * Math.PI) / 180;
        colours.push(oklabToHex({ l, a: c * Math.cos(rad), b: c * Math.sin(rad) }));
      }
    }
  }
  return colours;
}

/** A wash declaration, resolved to the gamma-encoded sRGB a browser would paint. */
function painted(wash: string): [number, number, number] {
  const [L, C, H] = parseOklch(wash);
  return gammaEncode(oklchToLinearSrgb(L / 100, C, H));
}

describe("the shadow a lifted poster casts (#646)", () => {
  it("keeps the poster's hue at a lightness both grounds can see", () => {
    const blue = "#1e3cdc";
    const [L, C, H] = parseOklch(liftColourFor(blue));
    expect(L).toBeCloseTo(LIFT.l * 100, 1);
    expect(C).toBe(LIFT.maxChroma);
    expect(H).toBeCloseTo(hexToOklch(blue).h, 0);
  });

  it("is given no colour for a title with none, which leaves the plain shadow", () => {
    expect(posterLiftStyle(null)).toBeUndefined();
    expect(posterLiftStyle("#1e3cdc")).toEqual({ "--lift-colour": liftColourFor("#1e3cdc") });
  });
});

describe("the band (Charcoal, issue #398) — white on it clears 4.5:1 at every hue", () => {
  /**
   * Handoff §10: the stored hue, 52% lightness, chroma capped at 0.17 and then reduced
   * until the colour is inside sRGB. The sweep is the wash's: every hue, from the darkest
   * poster to the palest and the dullest to the most vivid.
   */
  const colours = posterColours();
  const WHITE: [number, number, number] = [1, 1, 1];

  it("is inside sRGB as written, so no browser ever clips it", () => {
    for (const colour of colours) {
      const [L, C, H] = parseOklch(bandFor(colour));
      expect(inSrgbGamut({ l: L / 100, c: C, h: H }), `${colour} → ${bandFor(colour)}`).toBe(true);
    }
  });

  it("is always at 52% lightness, with chroma at most 0.17", () => {
    for (const colour of colours) {
      const [L, C] = parseOklch(bandFor(colour));
      expect(L).toBeCloseTo(BAND.l * 100, 5);
      expect(C).toBeLessThanOrEqual(BAND.maxChroma);
    }
  });

  it("puts white at 4.5:1 or better on every band — and at the 5.1:1 the handoff measured", () => {
    const worst = Math.min(...colours.map((c) => wcagContrast(WHITE, painted(bandFor(c)))));
    expect(worst).toBeGreaterThanOrEqual(4.5);
    expect(worst).toBeGreaterThanOrEqual(5.1);
  });

  it("keeps the stored hue, and takes the cap only when the gamut allows it", () => {
    const red = "#e01b24";
    const [, C, H] = parseOklch(bandFor(red));
    expect(H).toBeCloseTo(hexToOklch(red).h, 0);
    expect(C).toBe(BAND.maxChroma);
  });

  it("reduces chroma rather than clipping where 0.17 is outside sRGB", () => {
    // Yellow at 52% cannot hold 0.17; handoff §10's table gives #f2c200 a muddy gold.
    const [, C] = parseOklch(bandFor("#f2c200"));
    expect(C).toBeLessThan(BAND.maxChroma);
    expect(C).toBeGreaterThan(0.1);
  });

  it("leaves a grey poster grey", () => {
    expect(parseOklch(bandFor("#8a8a8a"))[1]).toBeLessThan(0.001);
  });

  it("is one value for both themes, and nothing at all for a title with no colour", () => {
    expect(posterBandStyle("#e01b24")).toEqual({ "--band": bandFor("#e01b24") });
    expect(posterBandStyle(null)).toBeUndefined();
  });
});

describe("text over a title's artwork keeps §10's floors (Charcoal, issue #398)", () => {
  /**
   * The hero's scrim, composited the way a browser composites a translucent layer — in
   * gamma-encoded sRGB — over the worst artwork there is: pure white and pure black. In
   * both themes, at each kind of text's weakest edge.
   */
  const ARTWORK: Record<string, [number, number, number]> = {
    white: [1, 1, 1],
    black: [0, 0, 0],
  };
  const THEMES = [
    { theme: "light", ground: "ground", text: "text", dim: "dim" },
    { theme: "dark", ground: "dark-ground", text: "dark-text", dim: "dark-dim" },
  ] as const;

  function over(
    top: [number, number, number],
    alpha: number,
    under: [number, number, number],
  ): [number, number, number] {
    return top.map((c, i) => alpha * c + (1 - alpha) * under[i]) as [number, number, number];
  }

  const cases = THEMES.flatMap((t) =>
    Object.entries(ARTWORK).map(([artwork, rgb]) => ({ ...t, artwork, rgb })),
  );

  it.each(cases)("large text: --$text on the scrim over $artwork artwork, $theme, is 3:1 or better", (c) => {
    const backdrop = over(resolvedSrgb(c.ground), titleScrimAlpha(0), c.rgb);
    expect(wcagContrast(resolvedSrgb(c.text), backdrop)).toBeGreaterThanOrEqual(3);
  });

  it.each(cases)("small text: --$text and --$dim over $artwork artwork, $theme, are 4.5:1 or better", (c) => {
    const backdrop = over(resolvedSrgb(c.ground), titleScrimAlpha(TITLE_SCRIM.smallTextFrom), c.rgb);
    expect(wcagContrast(resolvedSrgb(c.text), backdrop)).toBeGreaterThanOrEqual(4.5);
    expect(wcagContrast(resolvedSrgb(c.dim), backdrop)).toBeGreaterThanOrEqual(4.5);
  });

  it("meets §10's minimum scrims: 60% at large text, 90% at small", () => {
    expect(titleScrimAlpha(0)).toBeGreaterThanOrEqual(0.6);
    expect(titleScrimAlpha(TITLE_SCRIM.smallTextFrom)).toBeGreaterThanOrEqual(0.9);
  });

  it("only rises downward, so text pushed lower by a wrapped name sits on more scrim, not less", () => {
    let previous = 0;
    for (let offset = -120; offset <= 200; offset += 1) {
      const alpha = titleScrimAlpha(offset);
      expect(alpha).toBeGreaterThanOrEqual(previous);
      previous = alpha;
    }
  });

  it("paints the same stops it is tested with", () => {
    const gradient = titleScrimGradient("var(--scrim-run)");
    for (const { at, alpha } of TITLE_SCRIM.stops) {
      expect(gradient).toContain(
        `var(--color-ground) ${alpha * 100}%, transparent) calc(var(--scrim-run) ${at < 0 ? "-" : "+"} ${Math.abs(at)}px)`,
      );
    }
    expect(gradient).toMatch(/var\(--color-ground\) 100%\)$/);
  });
});

describe("the pick's shade is painted as it is tested (#768)", () => {
  /* The floors over white and black pictures are `tests/contrast.test.ts`'s, which CI runs. */
  it("below lg: rises only downward, from 90% at the label to solid", () => {
    const { atLabel, fadeAbove, solidBelow } = TONIGHT_SCRIM.below;
    expect(tonightScrimAlpha(0)).toBeCloseTo(atLabel, 10);
    let previous = 0;
    for (let offset = -100; offset <= 200; offset += 1) {
      const alpha = tonightScrimAlpha(offset);
      expect(alpha).toBeGreaterThanOrEqual(previous);
      previous = alpha;
    }
    expect(tonightScrimAlpha(solidBelow)).toBe(1);
    expect(tonightScrimAlpha(-fadeAbove)).toBe(0);
  });

  it("below lg: paints those measures", () => {
    const vars = tonightScrimVars() as Record<string, string>;
    expect(vars["--tonight-fade"]).toBe("60px");
    expect(vars["--tonight-scrim"]).toContain(
      "var(--color-ground) 90%, transparent) var(--tonight-fade), var(--color-ground) 170px)",
    );
  });

  it("from lg: is clear at the right edge and above 330px, away from the left", () => {
    expect(tonightShadeAlpha(1, 330)).toBe(0);
    expect(tonightShadeAlpha(1, 0)).toBeCloseTo(0.78, 10);
    expect(tonightShadeAlpha(0, 330)).toBeCloseTo(0.86, 10);
    expect(tonightShadeAlpha(0.6, 330)).toBeCloseTo(0.52, 10);
    /* The two together, as two layers of one colour composite. */
    expect(tonightShadeAlpha(0.6, 150)).toBeCloseTo(1 - (1 - 0.52) * (1 - 0.55), 10);
  });

  it("from lg: paints the stops it is computed from", () => {
    const layers = tonightShadeGradient();
    const ground = (percent: number) =>
      `color-mix(in oklab, var(--color-ground) ${percent}%, transparent)`;
    expect(layers).toBe(
      `linear-gradient(to right, ${ground(86)} 0%, ${ground(52)} 60%, ${ground(0)} 100%), ` +
        `linear-gradient(to top, ${ground(78)} 0px, ${ground(55)} 150px, ${ground(35)} 230px, ${ground(0)} 330px)`,
    );
  });
});
