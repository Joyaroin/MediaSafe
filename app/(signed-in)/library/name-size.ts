/**
 * A name's size — issue #719, for a title page's name below `lg:`. The size is as large as
 * lets the name's longest word fit its container, between the sizes the caller gives
 * (`NameSizes`). It is a CSS size made from the name and those sizes alone, so the server
 * writes it and the browser works it out from the container's width: no script measures the
 * page. A word that doesn't fit at the smallest size is split by the browser.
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
 * Instrument Sans has no Cyrillic or Greek, so those letters' widths are the widest of that
 * Arial and the device's own font. A Greek capital's accent stands beside it and widens it, so
 * those six are listed.
 *
 * A letter or a script the table doesn't have counts as `UNKNOWN`, 1.1em, wider than the
 * Chinese, Japanese, Korean and emoji measured for it. Too wide only makes a name smaller;
 * too narrow would split a word.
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
      // Cyrillic and Greek.
      [29, "ІіјΙ"],
      [30, "ι"],
      [45, "г"],
      [46, "ґғ"],
      [48, "ζξ"],
      [49, "Ί"],
      [51, "т"],
      [52, "з"],
      [53, "τ"],
      [54, "ς"],
      [55, "кҐε"],
      [56, "қ"],
      [57, "эє"],
      [58, "аесухЈѕәұүγκλν"],
      [59, "ГҒ"],
      [60, "чяθυχ"],
      [62, "Γ"],
      [63, "ТнопрђћџңөһΖΤβδημο"],
      [64, "бвицьΣαρ"],
      [65, "З"],
      [66, "Удл"],
      [67, "КҰҮΞ"],
      [69, "ЕРХЅΕΛΡΥΧ"],
      [70, "Қ"],
      [71, "σ"],
      [73, "ЛЧҺ"],
      [74, "БИПЬЭЄЏΔφ"],
      [75, "АВНСЯъΑΒΗΚΝΠ"],
      [76, "Дм"],
      [78, "ЦӘҢψ"],
      [79, "π"],
      [80, "ОӨΘΟ"],
      [82, "ж"],
      [83, "Ω"],
      [85, "Ό"],
      [86, "шΜΦΨ"],
      [87, "МщωΏ"],
      [88, "ФыюΈ"],
      [90, "ЪфЋ"],
      [91, "Ђ"],
      [94, "њΉ"],
      [96, "Ύ"],
      [100, "љ"],
      [101, "ЖЫ"],
      [104, "Ш"],
      [105, "Щ"],
      [106, "Ю"],
      [110, "Њ"],
      [113, "Љ"],
    ] as const
  ).flatMap(([hundredths, letters]) =>
    [...letters].map((letter): [string, number] => [letter, hundredths / 100]),
  ),
);

/** A space that doesn't break, which a word can hold. */
const NON_BREAKING_SPACE = 0.29;

const UNKNOWN = 1.1;

const MARGIN = 1.05;

/** Where the browser may end a line in any name without splitting a word. */
const SPACES_AND_HYPHENS = [
  // Spaces, leaving out the ones that don't break.
  "[\\t\\n\\v\\f\\r \\u1680\\u2000-\\u2006\\u2008-\\u200B\\u205F\\u3000]+",
  // After a hyphen or a dash with two letters on each side. With fewer, or a digit, the
  // browser may hold the two together, so the estimate does too.
  "(?<=\\p{L}{2}[-‐–—])(?=\\p{L}{2})",
];

const CHINESE_OR_JAPANESE = "[\\p{sc=Han}\\p{sc=Hiragana}\\p{sc=Katakana}]";

/** What stays with the character before it: closing and joining marks, the long
 *  vowel mark, small kana and repeat marks (`line-break: strict` in `title-hero.tsx`). */
const HOLDS_BEFORE =
  "[\\p{M}\\p{Pe}\\p{Pi}\\p{Pf}\\p{Po}\\p{Pd}\\u00A0\\u202F\\u2060°℃～゛゜ﾞﾟーｰ々〻ゝゞヽヾぁぃぅぇぉっゃゅょゎゕゖァィゥェォッャュョヮヵヶㇰ-ㇿｧ-ｯ]";

/** What stays with the character after it: opening marks, quotes and currency signs. */
const HOLDS_AFTER = "[\\p{Ps}\\p{Pi}\\p{Pf}\\p{Sc}\"'\\u00A0\\u202F\\u2060]";

const BREAKS = new RegExp(
  [
    ...SPACES_AND_HYPHENS,
    // Either side of a Chinese or Japanese character, but for the marks above.
    `(?<!${HOLDS_AFTER})(?!${HOLDS_BEFORE})(?:(?=${CHINESE_OR_JAPANESE})|(?<=${CHINESE_OR_JAPANESE}))`,
  ].join("|"),
  "u",
);

/** A name with Korean in it breaks at its spaces alone (`break-keep` in `title-hero.tsx`). */
const KOREAN_BREAKS = new RegExp(SPACES_AND_HYPHENS.join("|"), "u");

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
    .split(/\p{sc=Hangul}/u.test(name) ? KOREAN_BREAKS : BREAKS)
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

/** The sizes a name is held between, each a CSS length. */
export interface NameSizes {
  readonly largest: string;
  readonly smallest: string;
  /** A name of this many characters or more is long. */
  readonly longFrom: number;
  /** The largest a long name is set at. */
  readonly longLargest: string;
}

/**
 * The `font-size` of a name: as large as lets its longest word fit, between the two sizes.
 * `100cqw` is the width of the container the name is in.
 */
export function nameSize(name: string, sizes: NameSizes): string {
  const { smallest } = sizes;
  const shown = name.normalize("NFC").replace(/\s+/g, " ").trim();
  const largest = [...shown].length >= sizes.longFrom ? sizes.longLargest : sizes.largest;
  if (largest === smallest) return smallest;
  const em = longestWordEm(shown);
  return em === 0 ? largest : `clamp(${smallest}, calc(100cqw / ${em}), ${largest})`;
}

/** A title page's sizes. A name over 26 characters is always the smallest. */
export const TITLE_NAME_SIZES: NameSizes = {
  largest: "var(--text-bill-xl)",
  smallest: "1.625rem",
  longFrom: 27,
  longLargest: "1.625rem",
};

/** A title page's name, whose container is the room beside the poster (`title-hero.tsx`). */
export function titleNameSize(name: string): string {
  return nameSize(name, TITLE_NAME_SIZES);
}

/** The sizes of a name on Tonight's pick card (spec #722 §3): below `lg:` and from there.
 *  A name over 22 characters has a smaller largest size. */
export const PICK_NAME_SIZES: { readonly below: NameSizes; readonly wide: NameSizes } = {
  below: { largest: "2.75rem", smallest: "1.625rem", longFrom: 23, longLargest: "1.85rem" },
  wide: { largest: "4rem", smallest: "2.25rem", longFrom: 23, longLargest: "2.75rem" },
};
