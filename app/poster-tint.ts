import type { CSSProperties } from "react";

import { hexToOklch, inSrgbGamut } from "@/lib/oklab";

/**
 * A title's poster colour, in the two roles it plays — the lift's shadow (spec #638, #646)
 * and the band (Charcoal, issue #398) — plus the scrims that keep text legible over artwork.
 *
 * `title.poster_colour` is the poster's dominant colour as it is, and as it is it can be
 * anything: a near-black, a neon green. So it is never painted as stored: each role keeps
 * its **hue** and replaces its lightness, and caps its chroma.
 *
 * ── The tint is not the accent ───────────────────────────────────────────────────────
 *
 * Never on a control and never on watch state. `app/accent-meaning.ts` is unchanged by
 * it: the accent says what a control does, and a poster's colour says only *this is that
 * title*.
 *
 * ── The wash is gone — Charcoal, issue #400 ───────────────────────────────────────────
 *
 * Issue #361's per-theme wash (`WASH`, `--tint-light`, `--tint-dark`, `--tint`) painted the
 * title hero and then Up next's featured card. The band replaced it on the hero (#398) and
 * Tonight's featured block replaced the card, so nothing read it, and it went with its
 * assertions, as #398 said it should once nothing did.
 */

/**
 * The colour of the shadow a lifted poster casts (`.poster-lift`, `app/globals.css`).
 *
 * A mid lightness either theme can see against its ground, with the chroma capped so a neon
 * poster casts softly. The hue is the poster's. One value for both themes: there is no text
 * on a shadow, so there is nothing for the theme to choose.
 */
export const LIFT = { l: 0.62, maxChroma: 0.14 } as const;

/** The shadow's colour, as the `oklch()` a stylesheet reads. */
export function liftColourFor(colour: string): string {
  const { c, h } = hexToOklch(colour);
  const { l, maxChroma } = LIFT;
  return `oklch(${round(l * 100, 1)}% ${round(Math.min(c, maxChroma), 4)} ${round(h, 1)})`;
}

/**
 * The custom property a coloured poster carries, read by `.poster-lift` in `app/globals.css`,
 * or nothing for a title with no colour, which then casts the plain shadow.
 */
export function posterLiftStyle(colour: string | null): CSSProperties | undefined {
  if (colour === null) return undefined;
  return { "--lift-colour": liftColourFor(colour) } as CSSProperties;
}

/**
 * The band — Charcoal, issue #398 (handoff §10). The fill behind a title's hero artwork,
 * and what shows while the artwork loads or when there is none. The third role a poster's
 * colour plays, and the first one with white over it: the wash's numbers only ever had
 * `--text` and `--dim` on them, and the lift's shadow has no text at all.
 *
 * - **The stored hue**, as the wash and the lift's shadow keep it.
 * - **52% lightness**, where white on it clears 4.5:1 at every hue the sRGB gamut allows.
 * - **Chroma capped at 0.17**, then **reduced until the colour is inside sRGB**. At 52%
 *   lightness a vivid green or blue is far outside the gamut, and a browser handed one
 *   clips it channel by channel — which moves its lightness, and the contrast with it.
 *   So the gamut mapping happens here, along chroma alone, and the browser is only ever
 *   handed a colour it can paint as written.
 *
 * **One value for both themes**, like the lift's shadow: it sits under a scrim in the theme's own
 * `ground` (`TITLE_SCRIM` below), so it never has to clear a theme's text by itself.
 * A title with no stored colour gets no band at all — the area shows `sunk`. Never on
 * a control, never on watch state.
 */
export const BAND = { l: 0.52, maxChroma: 0.17 } as const;

/** The band, as the `oklch()` a stylesheet reads — always inside sRGB as written. */
export function bandFor(colour: string): string {
  const stored = hexToOklch(colour);
  const h = round(stored.h, 1);
  // The search runs on the hue as it will be written, so rounding the hue for the string
  // cannot carry a colour that was in gamut back out of it.
  let inside = 0;
  let outside = Math.min(stored.c, BAND.maxChroma);
  if (inSrgbGamut({ l: BAND.l, c: outside, h })) {
    inside = outside;
  } else {
    for (let step = 0; step < 32; step += 1) {
      const mid = (inside + outside) / 2;
      if (inSrgbGamut({ l: BAND.l, c: mid, h })) inside = mid;
      else outside = mid;
    }
  }
  // Down, not to nearest: rounding up could step back over the gamut's edge.
  const c = Math.floor(inside * 10_000) / 10_000;
  return `oklch(${round(BAND.l * 100, 1)}% ${c} ${h})`;
}

/**
 * The custom property a banded surface carries, or nothing for a title with no colour —
 * which then reads `var(--band, var(--color-sunk))` as `sunk`. Nothing is guessed.
 */
export function posterBandStyle(colour: string | null): CSSProperties | undefined {
  if (colour === null) return undefined;
  return { "--band": bandFor(colour) } as CSSProperties;
}

/**
 * The scrim on a title page — handoff §10's *text over artwork has a floor*. Artwork can
 * be anything, so the hero's text never sits on it bare: a `ground` scrim rises behind
 * it, **measured from the top of the text block** rather than from the artwork's box, so
 * the block and its scrim move together however long the name runs.
 *
 * `stops` are px from the text block's top (negative is above it) and the alpha of
 * `ground` there; the scrim rises to the first from clear at its box's top, and is solid at
 * the band's foot.
 * `tests/poster-tint.test.ts` composites these exact numbers over pure white and pure
 * black artwork, in both themes, against the floors:
 *
 * - **Large text** (the name, 24px and up, in `text`): 3:1 at the text's weakest edge —
 *   its top, so the scrim's alpha at offset `0`.
 * - **Small text** (meta, the state, in `text` or `dim`): 4.5:1. Nothing small sits higher
 *   than `smallTextFrom` below the block's top — the name always comes first — and
 *   `tests/e2e/title-tint.spec.ts` measures that.
 */
export const TITLE_SCRIM = {
  stops: [
    { at: -75, alpha: 0.1 },
    { at: -20, alpha: 0.72 },
    { at: 20, alpha: 0.9 },
  ],
  smallTextFrom: 20,
} as const;

/** The scrim's alpha at a px offset from the text block's top, as the gradient paints it. */
export function titleScrimAlpha(offset: number): number {
  const { stops } = TITLE_SCRIM;
  if (offset <= stops[0].at) return offset < stops[0].at ? 0 : stops[0].alpha;
  for (let i = 1; i < stops.length; i += 1) {
    const [from, to] = [stops[i - 1], stops[i]];
    if (offset <= to.at) {
      return from.alpha + ((to.alpha - from.alpha) * (offset - from.at)) / (to.at - from.at);
    }
  }
  return stops[stops.length - 1].alpha;
}

/**
 * The scrim as a CSS gradient, for a box whose text block starts `textTop` from its top
 * (a `calc()`-able length). Clear at the box's top, the stops above, solid at its foot.
 * The box's foot is the text block's foot — the band ends where the text does — so
 * *solid by the foot of the band* holds however long the name runs.
 */
export function titleScrimGradient(textTop: string): string {
  const stops = TITLE_SCRIM.stops.map(
    ({ at, alpha }) =>
      `color-mix(in oklab, var(--color-ground) ${round(alpha * 100, 1)}%, transparent) calc(${textTop} ${at < 0 ? "-" : "+"} ${Math.abs(at)}px)`,
  );
  return `linear-gradient(to bottom, transparent 0, ${stops.join(", ")}, var(--color-ground) 100%)`;
}

/**
 * The pick's shade — spec #722 §3 (#768). The card's words sit over the title's picture, so
 * they never sit on it bare. All of it is in `ground`, which on the card is the dark
 * theme's in both themes (`.dark-colours`).
 *
 * - **Below `lg:`** the words are as wide as the card and the scrim is their own background,
 *   measured from the top of the label: clear `fadeAbove` px above it, `atLabel` there and
 *   solid `solidBelow` px below. A longer name only moves the lines under it into more of it.
 * - **From `lg:`** the words keep to the left `words` of the card, and the shade comes from
 *   two sides, so the picture stays clear on the right: `left` by the share of the card's
 *   width, and `foot` by the px above the card's foot.
 *
 * `tests/contrast.test.ts` composites these numbers over pure white and pure black pictures.
 */
export const TONIGHT_SCRIM = {
  below: { atLabel: 0.9, fadeAbove: 60, solidBelow: 110 },
  wide: {
    words: 0.6,
    left: [
      [0, 0.86],
      [0.6, 0.52],
      [1, 0],
    ],
    foot: [
      [0, 0.78],
      [150, 0.55],
      [230, 0.35],
      [330, 0],
    ],
  },
} as const;

/** The scrim below `lg:`: its alpha at a px offset from the label's top. */
export function tonightScrimAlpha(offset: number): number {
  const { atLabel, fadeAbove, solidBelow } = TONIGHT_SCRIM.below;
  if (offset <= -fadeAbove) return 0;
  if (offset <= 0) return (atLabel * (offset + fadeAbove)) / fadeAbove;
  if (offset >= solidBelow) return 1;
  return atLabel + ((1 - atLabel) * offset) / solidBelow;
}

/** A gradient's alpha at `at`, held past its last stop, as CSS paints it. */
function alphaAt(stops: readonly (readonly [number, number])[], at: number): number {
  for (let i = 1; i < stops.length; i += 1) {
    const [from, start] = stops[i - 1]!;
    const [to, end] = stops[i]!;
    if (at <= to) return start + ((end - start) * Math.max(0, at - from)) / (to - from);
  }
  return stops[stops.length - 1]![1];
}

/** The shade from `lg:`, both sides composited: `across` the card from its left edge, 0 to 1,
 *  and `up` px above its foot. */
export function tonightShadeAlpha(across: number, up: number): number {
  const { left, foot } = TONIGHT_SCRIM.wide;
  return 1 - (1 - alphaAt(left, across)) * (1 - alphaAt(foot, up));
}

const groundAt = (alpha: number) =>
  `color-mix(in oklab, var(--color-ground) ${round(alpha * 100, 1)}%, transparent)`;

/** The shade from `lg:`, as two layers of a CSS background. */
export function tonightShadeGradient(): string {
  const { left, foot } = TONIGHT_SCRIM.wide;
  const stops = (of: readonly (readonly [number, number])[], unit: (at: number) => string) =>
    of.map(([at, alpha]) => `${groundAt(alpha)} ${unit(at)}`).join(", ");
  return [
    `linear-gradient(to right, ${stops(left, (at) => `${round(at * 100, 1)}%`)})`,
    `linear-gradient(to top, ${stops(foot, (at) => `${at}px`)})`,
  ].join(", ");
}

/**
 * The scrim below `lg:`, as the custom properties the words' box reads: its top padding,
 * which is the scrim's fade, and the gradient itself. Properties rather than a
 * `background-image` of its own, so that from `lg:` the box simply doesn't use them.
 */
export function tonightScrimVars(): CSSProperties {
  const { atLabel, fadeAbove, solidBelow } = TONIGHT_SCRIM.below;
  return {
    "--tonight-fade": `${fadeAbove}px`,
    "--tonight-scrim": `linear-gradient(to bottom, transparent 0, ${groundAt(atLabel)} var(--tonight-fade), var(--color-ground) ${fadeAbove + solidBelow}px)`,
  } as CSSProperties;
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}
