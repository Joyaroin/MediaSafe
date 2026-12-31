import { readFileSync } from "node:fs";
import { join } from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  APCA_CONTENT_TEXT_FLOOR,
  apcaLc,
  declaredOnce,
  gammaEncode,
  hexToSrgb,
  oklchToLinearSrgb,
  parseOklch,
  resolvedSrgb,
  wcagContrast,
} from "./support/contrast";
import { PICK_REACH } from "./support/pick-card";
import { TONIGHT_SCRIM, tonightScrimAlpha, tonightShadeAlpha } from "@/app/poster-tint";

import { WeekDays } from "@/app/(signed-in)/coming-up/week-days";
import { timelineRows } from "@/app/(signed-in)/up-next/upcoming-grouping";

/**
 * **The colour rule** (#638, section 1; built by #639): every pairing of two tokens the
 * interface relies on clears its floor, in both schemes. One table, so a new pairing is a
 * row and a new ticket runs against all of them.
 *
 * Issue #328 is where it started: a `--dim` that nobody could read. `tests/palette.test.ts`
 * no longer exists; this file is the palette's own guard.
 *
 * **Text has two floors, because the two schemes need different standards.** Light is
 * asserted against WCAG 2.2's 4.5:1. Dark is asserted against the APCA perceptual
 * content-text floor, **Lc 60**, because WCAG 2 has nothing useful to say near black: it
 * passed a shipped dark `--dim` (5.87:1) while that value sat at Lc −40, under even the
 * Lc 45 headline floor. Everything that is not body text is a WCAG ratio in both schemes.
 *
 * No DOM, no browser: a contrast figure is a pure function of two colour values, and this
 * file reads the stylesheet as text, so it cannot drift into a copy of the palette that
 * agrees with itself.
 *
 * Left out on purpose (the spec's own list): `accent` on `sunk` or on a progress track can
 * be under 3:1 in light, because it is never the only cue there. And `accent` and `danger`
 * never set text, which is a sweep's job and not a pairing.
 */

interface Pairing {
  readonly over: readonly string[];
  readonly on: readonly string[];
  /** WCAG ratios, per scheme. `apca` replaces the dark ratio for the text registers. */
  readonly light: number;
  readonly dark: number | "apca";
  readonly why: string;
}

const RULE: readonly Pairing[] = [
  { over: ["text", "dim"], on: ["ground", "raised", "sunk"], light: 4.5, dark: "apca", why: "body text" },
  { over: ["accent-ink"], on: ["accent"], light: 4.5, dark: 4.5, why: "the filled button's label" },
  { over: ["accent", "danger"], on: ["ground", "raised"], light: 3, dark: 3, why: "a shape, never text" },
  { over: ["sunk", "hair"], on: ["ground", "raised"], light: 1.2, dark: 1.2, why: "a fill or line that says something is there" },
];

const CASES = RULE.flatMap((pairing) =>
  pairing.over.flatMap((over) => pairing.on.map((on) => ({ ...pairing, over, on }))),
);

describe("the colour rule, light", () => {
  it.each(CASES)("--$over on --$on is $light:1 or better ($why)", ({ over, on, light }) => {
    expect(wcagContrast(resolvedSrgb(over), resolvedSrgb(on))).toBeGreaterThanOrEqual(light);
  });
});

describe("the colour rule, dark", () => {
  it.each(CASES)("--dark-$over on --dark-$on clears its floor of $dark ($why)", ({ over, on, dark }) => {
    const fg = resolvedSrgb(`dark-${over}`);
    const bg = resolvedSrgb(`dark-${on}`);
    if (dark === "apca") {
      expect(Math.abs(apcaLc(fg, bg))).toBeGreaterThanOrEqual(APCA_CONTENT_TEXT_FLOOR);
    } else {
      expect(wcagContrast(fg, bg)).toBeGreaterThanOrEqual(dark);
    }
  });
});

/**
 * The floors above read `--x` and `--dark-x` as declared. What a browser paints is the
 * *mapped* value, so every dark token has to be mapped in both dark blocks: one left out
 * would draw the light value on a black page while the table stayed green.
 */
describe("both dark blocks map every token the rule measures", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const blocks = {
    "the system's dark": css.match(/:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/)?.[1],
    "a chosen Dark": css.match(/:root\[data-theme="dark"\]\s*\{([^}]*)\}/)?.[1],
  };
  const tokens = [...new Set(CASES.flatMap(({ over, on }) => [over, on]))];

  it.each(Object.entries(blocks))("%s", (_, body) => {
    for (const token of tokens) {
      expect(body, `--${token}`).toMatch(new RegExp(`--${token}:\\s*var\\(--dark-${token}\\);`));
    }
  });

  it("gives Tailwind every one of them as a colour, so `bg-sunk` exists", () => {
    for (const token of tokens) {
      expect(css).toContain(`--color-${token}: var(--${token});`);
      declaredOnce(token);
    }
  });
});

/**
 * `.dark-colours` draws one element dark in either theme (issue #779). It sets `--color-*`
 * where the theme blocks set `--*`, so a colour in their list and not in its own would be the
 * light theme's on a dark card. Whole lists are compared, not the tokens the table measures.
 */
describe("the dark class sets what the dark theme sets", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  /** The custom properties a block declares, as `[name without --, value]`. */
  const declared = (block: RegExp): [string, string][] => {
    const body = css.match(block)?.[1];
    expect(body, `${block} is in the stylesheet`).toBeDefined();
    return [...body!.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name!, value!]);
  };
  const theClass = () => Object.fromEntries(declared(/\.dark-colours\s*\{([^}]*)\}/));

  it.each([
    ["the system's dark", /:root:not\(\[data-theme="light"\]\)\s*\{([^}]*)\}/],
    ["a chosen Dark", /:root\[data-theme="dark"\]\s*\{([^}]*)\}/],
  ])("every colour of %s, at the same value", (_, block) => {
    const theirs = declared(block).map(([name, value]) => [`color-${name}`, value]);
    expect(theClass()).toEqual(Object.fromEntries(theirs));
  });

  it("every value in the dark set", () => {
    const set = [...css.matchAll(/^\s*--dark-([\w-]+):/gm)].map(([, name]) => name!);
    expect(set.length).toBeGreaterThan(0);
    expect(theClass()).toEqual(
      Object.fromEntries(set.map((name) => [`color-${name}`, `var(--dark-${name})`])),
    );
  });

  it("the dark theme's version of what more contrast changes", () => {
    const more = String.raw`@media \(prefers-contrast: more\)\s*\{\s*`;
    const root = declared(new RegExp(String.raw`${more}:root\s*\{([^}]*)\}`));
    const card = declared(
      new RegExp(String.raw`${more}:root\s*\{[^}]*\}\s*\.dark-colours\s*\{([^}]*)\}`),
    );
    expect(root.length).toBeGreaterThan(0);
    expect(Object.fromEntries(card)).toEqual(
      Object.fromEntries(
        root.map(([name, value]) => [name, value.replace("var(--", "var(--dark-")]),
      ),
    );
  });
});

/**
 * The table holds `sunk` to 1.2:1 on `ground` and on `raised`; this holds the three things
 * the spec draws in it to being drawn in it, on the page and on a card alike.
 */
describe("a quiet button, an artwork placeholder and a loading block are sunk", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  /** The first background a utility declares, which is its own and not a child's. */
  const fill = (utility: string) =>
    css.match(new RegExp(`@utility ${utility}\\s*\\{[^{}]*?background(?:-color)?:\\s*([^;]+);`))?.[1];

  it.each(["quiet-fill", "poster", "pending-bar"])("%s", (utility) => {
    expect(fill(utility)).toBe("var(--color-sunk)");
  });

  it("and no card repaints a quiet button or a loading block", () => {
    expect(css).not.toContain("--quiet-fill");
    expect(css.match(/\.pending-bar\b[^{}]*\{[^{}]*background/g)).toBeNull();
  });
});

/**
 * The filled button under a pointer is no token: it is `--accent` mixed towards `--text` in
 * oklab (`filled-pointed`, `app/globals.css`). Held to what a reader would notice: it gets
 * darker in light and lighter in dark, and the label on it stays readable.
 */
describe("the filled button under a pointer", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");
  const share = Number(
    css.match(
      /@utility filled-pointed\s*\{\s*background-color: color-mix\(in oklab, var\(--color-accent\) (\d+)%, var\(--color-text\)\);/,
    )?.[1],
  ) / 100;

  /** The mix as a screen paints it, and its oklab lightness. */
  const pointed = (scheme: "" | "dark-") => {
    const lab = (name: string) => {
      const [l, c, h] = parseOklch(declaredOnce(`${scheme}${name}`));
      return [l / 100, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
    };
    const accent = lab("accent");
    const text = lab("text");
    const [L, a, b] = accent.map((value, i) => value * share + text[i] * (1 - share));
    return {
      lightness: L,
      rest: accent[0],
      srgb: gammaEncode(oklchToLinearSrgb(L, Math.hypot(a, b), (Math.atan2(b, a) * 180) / Math.PI)),
    };
  };

  it("is darker in light and lighter in dark", () => {
    const light = pointed("");
    const dark = pointed("dark-");

    expect(light.lightness).toBeLessThan(light.rest);
    expect(dark.lightness).toBeGreaterThan(dark.rest);
  });

  it.each(["", "dark-"] as const)("keeps its %saccent-ink label at 4.5:1", (scheme) => {
    expect(
      wcagContrast(resolvedSrgb(`${scheme}accent-ink`), pointed(scheme).srgb),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

/**
 * **The *Undo* message** (#857) is a card of its own: `--raised` mixed a step towards `--text`
 * (`undo-card`, `app/globals.css`). Its title is in `text` and its second line in `dim`; *Undo*
 * is the filled button, so its word and its arrow are `accent-ink` on `accent`. The coral's own
 * edge against the light card is under 3:1 and is not held: the word and the arrow say what the
 * button is. Under more contrast `dim` is `text`, the first line's pairing.
 */
describe("the Undo message's card", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const share =
    Number(
      css.match(
        /\.undo-card \{[^}]*?background: color-mix\(in oklab, var\(--color-raised\) (\d+)%, var\(--color-text\)\);/,
      )?.[1],
    ) / 100;

  /** The face as a screen paints it: two greys, so only lightness moves. */
  const card = (scheme: "" | "dark-") => {
    const [raised] = parseOklch(declaredOnce(`${scheme}raised`));
    const [text] = parseOklch(declaredOnce(`${scheme}text`));
    return gammaEncode(oklchToLinearSrgb((raised * share + text * (1 - share)) / 100, 0, 0));
  };

  it("is a card a step off a card on the page", () => {
    expect(share).toBeGreaterThan(0.8);
    expect(share).toBeLessThan(1);
  });

  it.each(["text", "dim"])("keeps %s at the text floor, in both themes", (colour) => {
    expect(wcagContrast(resolvedSrgb(colour), card(""))).toBeGreaterThanOrEqual(4.5);
    expect(Math.abs(apcaLc(resolvedSrgb(`dark-${colour}`), card("dark-")))).toBeGreaterThanOrEqual(
      APCA_CONTENT_TEXT_FLOOR,
    );
  });

  it.each(["", "dark-"] as const)("keeps the %sbutton's word and arrow at 4.5:1", (scheme) => {
    expect(
      wcagContrast(resolvedSrgb(`${scheme}accent-ink`), resolvedSrgb(`${scheme}accent`)),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

/**
 * The solid `text` button under a pointer — an error's *Try again* — is `--text` mixed back
 * towards `--ground` (`solid-pointed`, `app/globals.css`): `text` is at the end of its scale
 * already. Held to what a reader would notice: the change can be seen, by the same 1.2:1 as
 * any fill that says something is there, and the `ground` label on it keeps the text floor.
 */
describe("the solid text button under a pointer", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8");
  const share =
    Number(
      css.match(
        /@utility solid-pointed\s*\{\s*background-color: color-mix\(in oklab, var\(--color-text\) (\d+)%, var\(--color-ground\)\);/,
      )?.[1],
    ) / 100;

  /** The mix as a screen paints it: both are greys, so only lightness moves. */
  const pointed = (scheme: "" | "dark-") => {
    const [text] = parseOklch(declaredOnce(`${scheme}text`));
    const [ground] = parseOklch(declaredOnce(`${scheme}ground`));
    return gammaEncode(oklchToLinearSrgb((text * share + ground * (1 - share)) / 100, 0, 0));
  };

  it.each(["", "dark-"] as const)("differs from the resting %sfill enough to be seen", (scheme) => {
    expect(wcagContrast(resolvedSrgb(`${scheme}text`), pointed(scheme))).toBeGreaterThanOrEqual(1.2);
  });

  it("keeps its ground label at 4.5:1 in light", () => {
    expect(wcagContrast(resolvedSrgb("ground"), pointed(""))).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps its ground label at the APCA text floor in dark", () => {
    expect(Math.abs(apcaLc(resolvedSrgb("dark-ground"), pointed("dark-")))).toBeGreaterThanOrEqual(
      APCA_CONTENT_TEXT_FLOOR,
    );
  });
});

/**
 * A day of Coming up's 7 with nothing on it has no fill and stays readable (spec #722, section
 * 11): its words are on the page's ground, in the two colours the table above holds there.
 */
describe("a day with nothing on it keeps the text floor", () => {
  const markup = renderToStaticMarkup(
    createElement(WeekDays, {
      today: "2026-08-24",
      // One date past the 7, so all of them are drawn and empty.
      rows: timelineRows(
        [],
        [{ libraryEntryId: "a", titleName: "A", posterPath: null, releaseDate: "2026-12-01" }],
        "2026-08-24",
        "each-day",
      ),
    }),
  );

  it("sets every word in `text` or `dim`, with no fill and nothing faded", () => {
    const words = [...markup.matchAll(/<span class="([^"]*)"[^>]*>(?:Today|[A-Z][a-z]{2}|\d+)<\/span>/g)];

    // A weekday and a number for each of the 7.
    expect(words).toHaveLength(14);
    for (const [, classes] of words) expect(classes).toMatch(/\btext-(text|dim)(\s|$)/);
    expect(markup).not.toMatch(/quiet-fill|\bbg-|opacity-|\btext-(?:text|dim)\//);
  });
});

describe("the gap between the two standards is real, not asserted past", () => {
  /**
   * The shipped pre-refit dark `--dim` is the worked example: 5.87:1 by WCAG 2 while
   * sitting at Lc −40. If APCA and WCAG never disagreed, the dark text floor above would be
   * redundant with a WCAG check. The values are the committed pre-refit hex (`bf57dfa`).
   */
  it("the pre-refit dark --dim passed WCAG while failing Lc 60 on --dark-ground", () => {
    const shippedDarkDim = hexToSrgb("#8c8c8a");
    const shippedDarkGround = hexToSrgb("#0a0a0b");

    expect(wcagContrast(shippedDarkDim, shippedDarkGround)).toBeGreaterThanOrEqual(4.5);
    expect(Math.abs(apcaLc(shippedDarkDim, shippedDarkGround))).toBeLessThan(APCA_CONTENT_TEXT_FLOOR);
  });
});

/**
 * **The pick's card** (spec #722, section 3; #768): its words over the worst pictures there
 * are, pure white and pure black, under its own shade. The card is `.dark-colours` in both
 * themes, so its colours are read from that class, and from its rule under more contrast.
 * The shade is composited as a browser does it, in gamma-encoded sRGB.
 */
describe("the pick's card keeps its floors over any picture", () => {
  const css = readFileSync(join(__dirname, "../app/globals.css"), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
  const mapped = (block: RegExp): Record<string, string> =>
    Object.fromEntries(
      [...css.match(block)![1]!.matchAll(/--color-([\w-]+):\s*var\(--([\w-]+)\);/g)].map(
        ([, name, token]) => [name!, token!],
      ),
    );
  const usual = mapped(/\n\.dark-colours\s*\{([^}]*)\}/);
  const more = {
    ...usual,
    ...mapped(/@media \(prefers-contrast: more\)[\s\S]*?\.dark-colours\s*\{([^}]*)\}/),
  };
  const PICTURES: Record<string, [number, number, number]> = { white: [1, 1, 1], black: [0, 0, 0] };

  const cases = Object.entries({ usual, "more contrast": more }).flatMap(([contrast, card]) =>
    Object.entries(PICTURES).flatMap(([picture, rgb]) =>
      ([1, 2] as const).map((lines) => ({ contrast, card, picture, rgb, lines })),
    ),
  );

  const under = (
    card: Record<string, string>,
    alpha: number,
    picture: [number, number, number],
  ): [number, number, number] => {
    const ground = resolvedSrgb(card.ground!);
    return ground.map((c, i) => alpha * c + (1 - alpha) * picture[i]!) as [number, number, number];
  };

  it("has its colours from the class, and more contrast changes one", () => {
    expect([usual.ground, usual.text, usual.dim]).toEqual(["dark-ground", "dark-text", "dark-dim"]);
    expect(more.dim).toBe("dark-text");
  });

  it.each(cases)(
    "below lg:, $contrast, over $picture, a $lines-line name",
    ({ card, rgb, lines }) => {
      /* Px from the label's top: the scrim is measured from the words. 2.75rem is the
         name's largest here, and the finish line's box is the episode line's. */
      const name = 20 + 6;
      const episode = name + 44 * lines + 8;
      for (const [line, at, colour, floor] of [
        ["the label", 0, "text", 4.5],
        ["the name", name, "text", 3],
        ["the episode line", episode, "text", 4.5],
        ["the length and the count", episode + 24 + 8, "dim", 4.5],
      ] as const) {
        const behind = under(card, tonightScrimAlpha(at), rgb);
        expect(wcagContrast(resolvedSrgb(card[colour]!), behind), line).toBeGreaterThanOrEqual(floor);
      }
    },
  );

  it.each(cases)(
    "from lg:, $contrast, over $picture, a $lines-line name, cards 560 to 1080 wide",
    ({ card, rgb, lines }) => {
      const worst: Record<string, number> = {};
      for (let width = 560; width <= 1080; width += 10) {
        for (const [line, reach, colour] of [
          ["label", PICK_REACH.label, "text"],
          ["name", PICK_REACH.name, "text"],
          ["episode", PICK_REACH.episode, "text"],
          ["facts", PICK_REACH.facts, "dim"],
        ] as const) {
          /* The words' right edge is the least shaded point of a line. */
          const across =
            line === "label" ? PICK_REACH.labelRight / width : TONIGHT_SCRIM.wide.words;
          const behind = under(card, tonightShadeAlpha(across, reach[lines]), rgb);
          const ratio = wcagContrast(resolvedSrgb(card[colour]!), behind);
          worst[line] = Math.min(worst[line] ?? Infinity, ratio);
        }
      }
      expect(worst.name).toBeGreaterThanOrEqual(3);
      expect(worst.label).toBeGreaterThanOrEqual(4.5);
      expect(worst.episode).toBeGreaterThanOrEqual(4.5);
      expect(worst.facts).toBeGreaterThanOrEqual(4.5);
    },
  );
});
