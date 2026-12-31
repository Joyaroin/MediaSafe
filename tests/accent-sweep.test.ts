import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative as relativeTo } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The contract step — issue #312, the sweep #310 and #311 promised. `app/accent-meaning.ts`
 * names the accent's sanctioned meanings (three then, two since #409) and #310/#311 migrated the disputed call
 * sites onto them; this file is what makes a fourth meaning impossible to add silently,
 * the way `tests/press-spring.test.ts`'s `PRESS_CALL_SITES` sweep already does for the
 * press register and `tests/accent-migrate.test.ts`'s `DIALOG_FILES` already does for the
 * five re-narrowed dialogs.
 *
 * ── What counts as an accent use ─────────────────────────────────────────────────────
 *
 * Every utility class that ends in `-accent` or `-accent-ink` (with or without variant
 * prefixes), `filled-pointed` (the accent under a name of its own), every `var(--accent)` or
 * `var(--color-accent)`, and every read of one of `app/accent-meaning.ts`'s meanings or icon
 * exports. Read from source with comments
 * blanked first, because this codebase discusses the accent at length in prose, and from
 * TypeScript with the `import` statements blanked too, so naming a meaning at the top of a
 * file is not a use of it. `app/globals.css` is read as well as the components; the lines
 * that declare the accent tokens are not uses.
 *
 * ── Two ways to pass, and nothing else ───────────────────────────────────────────────
 *
 * A call site either **declares** a meaning — every use in the file is read off it, or off
 * its `_ICON` export — or it is named in `ACCENT_CALL_SITES` below with a reason. The
 * stylesheet cannot import, so its entry names the meaning and keeps the literal. Nor can a
 * class that mixes the accent be built from a constant, since Tailwind reads whole class
 * names from the source, so an entry counts its `mixes`. The walk covers every `.ts`/`.tsx`
 * file under `app/`, `errors/` and `lib/`.
 *
 * ── The accent never sets text ───────────────────────────────────────────────────────
 *
 * No entry can excuse it. An icon takes its colour from its meaning's `_ICON` export, so a
 * `text-accent` typed by hand, or a `color:` declaration reading the accent, is text.
 */

const ROOT = join(__dirname, "..");

/** Source with comments blanked, length preserved. Every sweep in this repository reads
 *  this rather than the raw file, for the reason the file header gives. */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/\/\/[^\n]*/g, (line) => " ".repeat(line.length));
}

function source(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

function relative(path: string): string {
  return relativeTo(ROOT, path);
}

/** The directories that ship, walked from their own roots — `tests/palette.test.ts`'s
 *  `SHIPPING_DIRECTORIES`, for the reason its own docblock gives: a skip-list over the
 *  repository root swept `.claude/worktrees/` once, auditing other builders' work in
 *  progress rather than this tree. */
const SHIPPING_DIRECTORIES = ["app", "errors", "lib"];

/** `app/accent-meaning.ts` is excluded: it is the declaration site the meanings' literals
 *  live in, and a sweep that swept its own source would be checking the manifest against
 *  itself. */
const DECLARATION_FILE = join("app", "accent-meaning.ts");

const STYLESHEET = "app/globals.css";

function sourceFiles(): string[] {
  const found: string[] = [];

  function walk(dir: string): void {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.tsx?$/.test(name)) found.push(path);
    }
  }

  for (const dir of SHIPPING_DIRECTORIES) walk(join(ROOT, dir));
  return found.filter((path) => relative(path) !== DECLARATION_FILE);
}

/** What is left of a TypeScript file once its comments and imports are gone. */
function typescript(text: string): string {
  return code(text).replace(/\bimport\b[^;]*?\bfrom\s*["'][^"']+["'];?/g, "");
}

/** What is left of the stylesheet once its comments and the accent's own token
 *  declarations are gone. */
function stylesheet(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(?<![\w-])--(?:dark-|color-)?accent(?:-ink)?\s*:[^;]*;/g, "");
}

const MEANING_NAMES = "THE_BUTTON_REGISTER|HOW_FAR_YOU_ARE|WHERE_YOU_ARE";

/** `var(--accent)`, `var(--color-accent)`, `var(--dark-accent)` and their `-ink`s. */
const ACCENT_VAR = String.raw`var\(\s*--(?:color-|dark-)?accent(?:-ink)?\b[^)]*\)`;

/** The filled button's face under a pointer, a utility in the stylesheet: the accent, under a
 *  name that does not say so. It belongs to `THE_BUTTON_REGISTER` alone. */
const FILLED_POINTED = "filled-pointed";

/**
 * Every accent use in already stripped source, in order. The utility alternative folds
 * variant prefixes into the match, so `hover:bg-accent` and `bg-accent` are two uses.
 */
const ACCENT_TOKEN = new RegExp(
  [
    String.raw`(?:[\w-]+:)*(?:text|bg|border(?:-[trblxyse])?|decoration|outline|ring|inset-ring|ring-offset|fill|stroke|from|via|to|shadow|inset-shadow|caret|divide|placeholder|accent)-accent(?:-ink)?\b`,
    String.raw`(?:[\w-]+(?:/[\w-]+)?:)*(?<![\w-])${FILLED_POINTED}(?![\w-])`,
    String.raw`\b(?:${MEANING_NAMES})(?:_ICON\b|\.\w+|\b)`,
    ACCENT_VAR,
  ].join("|"),
  "g",
);

/**
 * The accent setting text: the text utility by name or through a variable, and a `color`
 * declaration — in the stylesheet or an inline style — that reads it. `accent-ink` is not
 * the accent: it is what the filled button's label is set in.
 */
const ACCENT_AS_TEXT = new RegExp(
  [
    String.raw`(?:[\w-]+:)*text-accent(?![\w-])`,
    String.raw`(?:[\w-]+:)*text-[\[(][^\])\s]*--(?:color-|dark-)?accent(?![\w-])[^\s"'\x60]*`,
    String.raw`(?<![\w-])(?:color|-webkit-text-fill-color|WebkitTextFillColor)\s*:\s*[^;{}]*var\(\s*--(?:color-|dark-)?accent(?![\w-])`,
  ].join("|"),
  "g",
);

const matches = (pattern: RegExp, text: string): string[] =>
  [...text.matchAll(pattern)].map((match) => match[0]);

/** A shipping file as the two patterns read it. */
function stripped(file: string): string {
  return file === STYLESHEET ? stylesheet(source(file)) : typescript(source(file));
}

const accentTokens = (file: string): string[] => matches(ACCENT_TOKEN, stripped(file));

type Meaning = "THE_BUTTON_REGISTER" | "HOW_FAR_YOU_ARE" | "WHERE_YOU_ARE" | "LITERAL_EXCEPTION";

interface AccentSite {
  /** One of the three sanctioned meanings, or a documented literal exception. */
  readonly meaning: Meaning;
  /** How many uses the sweep finds in this file. Not merely "has some": a call site gaining
   *  or losing one must fail. */
  readonly tokens: number;
  /** How many of them are `var(--color-accent)` inside a `color-mix` class. */
  readonly mixes?: number;
  readonly reason: string;
}

/** The frozen manifest. */
const ACCENT_CALL_SITES: Readonly<Record<string, AccentSite>> = {
  // ── The one main action ────────────────────────────────────────────────────────────

  "app/buttons.ts": {
    meaning: "THE_BUTTON_REGISTER",
    tokens: 3,
    reason:
      "the primary button — issue #357's one solid main action per surface — and the face " +
      "it and Search's Add pill take under a pointer",
  },
  "app/(signed-in)/library/action-toast-toasts.tsx": {
    meaning: "THE_BUTTON_REGISTER",
    tokens: 2,
    reason: "*Undo*, the message's one main action, and its face under a pointer (#857)",
  },
  "app/globals.css": {
    meaning: "THE_BUTTON_REGISTER",
    tokens: 2,
    reason: "filled-pointed, the filled button's face under a pointer: its name and its fill",
  },

  // ── How far you are ────────────────────────────────────────────────────────────────

  "app/(signed-in)/library/title-actions.tsx": {
    meaning: "HOW_FAR_YOU_ARE",
    tokens: 1,
    reason: "the Watching dot in the title's state menu button",
  },
  "app/(signed-in)/library/title-hero.tsx": {
    meaning: "HOW_FAR_YOU_ARE",
    tokens: 1,
    reason: "the title page's season progress bar",
  },
  "app/(signed-in)/library/episode-line.ts": {
    meaning: "HOW_FAR_YOU_ARE",
    tokens: 1,
    reason: "the line round the Up next episode on a title's page",
  },
  "app/(signed-in)/up-next/season-bar.tsx": {
    meaning: "HOW_FAR_YOU_ARE",
    tokens: 2,
    reason: "Tonight's watched segments, and the fill of a long season's one bar",
  },
  "app/(signed-in)/up-next/row-season-bar.tsx": {
    meaning: "HOW_FAR_YOU_ARE",
    tokens: 1,
    reason: "the fill of a Tonight row's season bar",
  },
  "app/(signed-in)/you/year-heatmap.tsx": {
    meaning: "HOW_FAR_YOU_ARE",
    tokens: 4,
    mixes: 3,
    reason: "You's year of watching: the fullest step, and the three mixed from coral into sunk",
  },

  // ── Where you are ──────────────────────────────────────────────────────────────────

  "app/sidebar-nav.tsx": {
    meaning: "WHERE_YOU_ARE",
    tokens: 1,
    reason: "the current destination's icon on the sidebar",
  },
  "app/tab-bar.tsx": {
    meaning: "WHERE_YOU_ARE",
    tokens: 1,
    reason: "the current destination's icon on the phone bar",
  },
};

describe("every accent use in the shipping tree is classified, and no others", () => {
  const files = sourceFiles();

  it("sweeps app/, errors/ and lib/ and nothing else", () => {
    // A floor and a ceiling against the walk breaking silently — `tests/palette.test.ts`'s
    // own guard for its shadow sweep, restated for this one.
    expect(files.length).toBeGreaterThan(100);
    expect(files.length).toBeLessThan(600);
    expect(files.map(relative).filter((path) => path.startsWith(".claude"))).toEqual([]);
    expect(
      files.map(relative).every((path) => SHIPPING_DIRECTORIES.some((d) => path.startsWith(d))),
    ).toBe(true);
  });

  const found = [...files.map(relative), STYLESHEET]
    .map((file) => ({ file, tokens: accentTokens(file) }))
    .filter((site) => site.tokens.length > 0);

  it("finds every file the manifest expects, and no file the manifest does not", () => {
    // The whole-tree property #312 exists for: a call site gaining the accent with no
    // entry here fails this, and a classified file losing every accent use fails it too
    // — `tests/press-spring.test.ts`'s `PRESS_CALL_SITES` proves the same property the
    // same way, by strict set equality rather than a fixed list somebody remembers to grow.
    expect(found.map((site) => site.file).sort()).toEqual(
      Object.keys(ACCENT_CALL_SITES).sort(),
    );
  });

  it.each(Object.entries(ACCENT_CALL_SITES))(
    "%s carries exactly the accent uses the manifest counts",
    (file, site) => {
      const tokens = accentTokens(file);
      expect(
        tokens.length,
        `${file}: found ${JSON.stringify(tokens)}, manifest says ${site.tokens}`,
      ).toBe(site.tokens);
    },
  );

  it.each(
    Object.entries(ACCENT_CALL_SITES).filter(
      ([file, site]) => file !== STYLESHEET && site.meaning !== "LITERAL_EXCEPTION",
    ),
  )("%s names its meaning at every use", (file, site) => {
    const mixes = matches(/color-mix\(in_oklab,var\(--color-accent\)_\d+%,/g, stripped(file));
    expect(mixes).toHaveLength(site.mixes ?? 0);
    for (const token of accentTokens(file)) {
      if (site.meaning === "THE_BUTTON_REGISTER" && token.endsWith(FILLED_POINTED)) continue;
      if (site.mixes !== undefined && token === "var(--color-accent)") continue;
      expect(token).toMatch(new RegExp(`^${site.meaning}(?:_ICON$|\\.)`));
    }
  });

  it("names every literal exception with a reason, rather than skipping it silently", () => {
    for (const [file, site] of Object.entries(ACCENT_CALL_SITES)) {
      expect(site.reason.length, `${file} must document why`).toBeGreaterThan(10);
    }
  });

  it.each([...files.map(relative), STYLESHEET])("%s sets no text in the accent", (file) => {
    expect(matches(ACCENT_AS_TEXT, stripped(file))).toEqual([]);
  });
});

/** The two patterns, held to sources that are not in the tree. */
describe("what the sweep catches", () => {
  const uses = (text: string) => matches(ACCENT_TOKEN, typescript(text));
  const asText = (text: string) => matches(ACCENT_AS_TEXT, typescript(text));

  it.each([
    'const a = "bg-accent";',
    'const a = "hover:border-t-accent";',
    'const a = "inset-ring inset-ring-accent";',
    'const a = "fill-accent";',
    'const a = "filled-pointed";',
    'const a = "group-hover/pill:filled-pointed";',
    'const a = "bg-[var(--color-accent)]";',
    'const a = "bg-[color-mix(in_oklab,var(--accent)_14%,transparent)]";',
  ])("a use that names no meaning: %s", (text) => {
    expect(uses(text)).toHaveLength(1);
  });

  it.each([
    "HOW_FAR_YOU_ARE.fill",
    "HOW_FAR_YOU_ARE.line",
    "THE_BUTTON_REGISTER.solid",
    "THE_BUTTON_REGISTER_ICON",
    "HOW_FAR_YOU_ARE_ICON",
    "WHERE_YOU_ARE_ICON",
  ])("a declared use: %s", (name) => {
    const text = `import { x } from "@/app/accent-meaning";\nconst a = ${name};`;
    expect(uses(text)).toEqual([name]);
  });

  it.each([
    'const a = "text-accent";',
    'const a = "group-hover:text-accent";',
    'const a = "text-[var(--color-accent)]";',
    'const a = "text-(--accent)";',
    'const a = { color: "var(--color-accent)" };',
  ])("the accent as text: %s", (text) => {
    expect(asText(text)).toHaveLength(1);
  });

  it("the accent as text in the stylesheet, and not its token declarations", () => {
    expect(matches(ACCENT_AS_TEXT, stylesheet(".a { color: var(--color-accent); }"))).toHaveLength(1);
    expect(matches(ACCENT_TOKEN, stylesheet(":root { --accent: var(--dark-accent); }"))).toEqual([]);
  });

  it("leaves a fill, and the ink on a fill, out of the text rule", () => {
    expect(asText('const a = "bg-accent text-accent-ink";')).toEqual([]);
    expect(matches(ACCENT_AS_TEXT, stylesheet(".a { background-color: var(--color-accent); }"))).toEqual(
      [],
    );
  });
});

describe("comments are blanked before matching, so prose about the accent cannot pass or fail the sweep", () => {
  it("does not count a token merely quoted inside a comment", () => {
    // `app/buttons.ts`'s docblock talks about the accent in prose; only its one real
    // declaration — the primary button's `THE_BUTTON_REGISTER.solid` — may count.
    expect(accentTokens("app/buttons.ts")).toHaveLength(ACCENT_CALL_SITES["app/buttons.ts"].tokens);
  });

  it("blanks a block comment to spaces of the same length, so an offset still lands on the right line", () => {
    const blanked = code("const x = 1; /* text-accent lives here */ const y = 2;");
    expect(blanked).not.toContain("text-accent");
    expect(blanked.length).toBe("const x = 1; /* text-accent lives here */ const y = 2;".length);
  });

  it("blanks a line comment the same way", () => {
    const blanked = code('const cls = "bg-accent"; // never border-accent, only bg-accent');
    expect(matches(ACCENT_TOKEN, blanked)).toHaveLength(1);
  });
});
