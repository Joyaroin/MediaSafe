/**
 * A title page's name below `lg:` — issue #719. The size is as large as lets the name's
 * longest word fit the room beside the poster, never over Title size and never under
 * 1.625rem; a name over 26 characters is always 1.625rem. It is a CSS size made from the
 * name alone, so the server writes it and the browser works it out from the screen's width:
 * no script measures the page. A word that doesn't fit at 1.625rem is split by the browser.
 *
 * ── The estimate ─────────────────────────────────────────────────────────────────────
 *
 * A word's width is the sum of its letters' widths from `WIDTHS`: each the widest of
 * Instrument Sans at weight 650 and the Arial that stands in while it loads, measured in
 * Chromium and WebKit, in em and rounded up. `MARGIN` adds 5% on top, and the name's
 * -0.01em tracking is not taken off, which is a little more. An accented letter the table
 * doesn't list is as wide as the letter under its accent, and a mark that only sits on a
 * letter adds nothing.
 *
 * A letter or a script the table doesn't have counts as `UNKNOWN`, 1.1em, wider than the
 * Cyrillic, Chinese, Japanese, Korean and emoji measured for it. Too wide only makes a
 * name smaller; too narrow would split a word.
 */

const WIDTHS: ReadonlyMap<string, number> = new Map(
  (
    [
      [27, "'"],
      [29, ",.Iijl|ı‘’‚"],
      [31, "ł"],
      [35, "!:;·¡"],
      [36, "`•"],
      [37, "‹›"],
      [38, "f"],
      [40, "rľ"],
      [42, "t°"],
      [44, "*"],
      [45, "()/[\\]{}"],
      [49, '"-‐‑'],
      [50, "ť"],
      [52, "z“”„"],
      [57, "÷±"],
      [58, "127J_aceksvyĳ«»¢§"],
      [59, "35"],
      [60, "+<=>^x~×−"],
      [61, "8–£"],
      [62, "46"],
      [63, "9?FLbdghnopquðøþđħŁŋ¿"],
      [64, "Zß"],
      [65, "$¥"],
      [66, "¶"],
      [67, "T"],
      [68, "0"],
      [69, "EPSÞ"],
      [71, "Y"],
      [72, "Xẞ€"],
      [73, "#ơ"],
      [74, "Vď"],
      [75, "ABCHKNRUĦŊư"],
      [76, "D"],
      [77, "ÐĐ"],
      [78, "&"],
      [80, "GOØ"],
      [81, "QwĲ"],
      [82, "©®"],
      [88, "Ư"],
      [89, "Ơ"],
      [90, "M"],
      [92, "%æ"],
      [95, "m"],
      [97, "œ"],
      [103, "Æ—…™"],
      [105, "@"],
      [109, "WŒ"],
    ] as const
  ).flatMap(([hundredths, letters]) =>
    [...letters].map((letter): [string, number] => [letter, hundredths / 100]),
  ),
);

/** A space that doesn't break, which a word can hold. */
const NON_BREAKING_SPACE = 0.29;

const UNKNOWN = 1.1;

const MARGIN = 1.05;

/** Where the browser may end a line without splitting a word. */
const BREAKS = new RegExp(
  [
    // Spaces, leaving out the ones that don't break.
    "[\\t\\n\\v\\f\\r \\u1680\\u2000-\\u2006\\u2008-\\u200B\\u205F\\u3000]+",
    // After a hyphen or a dash with two letters on each side. With fewer, or a digit, the
    // browser may hold the two together, so the estimate does too.
    "(?<=\\p{L}{2}[-‐–—])(?=\\p{L}{2})",
    // Either side of a Chinese or Japanese character.
    "(?=[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}])",
    "(?<=[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}])",
  ].join("|"),
  "u",
);

function letterWidth(letter: string): number {
  const known = WIDTHS.get(letter);
  if (known !== undefined) return known;
  if (letter === "\u00A0" || letter === "\u202F") return NON_BREAKING_SPACE;
  if (/[\p{Mn}\p{Me}\p{Cf}]/u.test(letter)) return 0;
  const [base, ...marks] = letter.normalize("NFD");
  const under = marks.length === 0 ? undefined : WIDTHS.get(base!);
  return under !== undefined && marks.every((mark) => /\p{Mn}/u.test(mark)) ? under : UNKNOWN;
}

/** How wide the name's widest word is at most, in em, the margin included. */
export function longestWordEm(name: string): number {
  const widest = name
    .normalize("NFC")
    .split(BREAKS)
    .reduce(
      (most, word) =>
        Math.max(
          most,
          [...word].reduce((width, letter) => width + letterWidth(letter), 0),
        ),
      0,
    );
  // Rounded up, never down, to a thousandth.
  return Math.ceil(widest * MARGIN * 1000 - 1e-6) / 1000;
}

/**
 * The name's `font-size`. `100cqw` is the width of the container the name is in, which is the
 * room beside the poster (`title-hero.tsx`).
 */
export function titleNameSize(name: string): string {
  const shown = name.normalize("NFC").replace(/\s+/g, " ").trim();
  if ([...shown].length > 26) return "1.625rem";
  const em = longestWordEm(shown);
  return em === 0
    ? "var(--text-bill-xl)"
    : `clamp(1.625rem, calc(100cqw / ${em}), var(--text-bill-xl))`;
}
