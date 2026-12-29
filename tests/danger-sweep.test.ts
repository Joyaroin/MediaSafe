import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * **No text is set in `danger`** (spec #638, sections 1 and 3; #641). `danger` does not clear
 * the text floor in both schemes, so it is a line, a sign or an icon, and the words beside it
 * are `text`. `tests/contrast.test.ts` cannot see this: it measures pairs of tokens, not who
 * uses them.
 *
 * No manifest and no exception: a graphic takes its colour from `stroke-danger`,
 * `fill-danger` or the `danger-line` utility, none of which colours a word. So any way of
 * setting a text colour to `danger`, anywhere under `app/` or `errors/`, is the breach.
 */

const ROOT = join(__dirname, "..");

/** Comments blanked: this codebase discusses `danger` at length in prose. */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

const DANGER_TOKEN = String.raw`--(?:color-|dark-)?danger(?![\w-])`;

/**
 * The text utility with any variant or modifier, the same utility holding the token by hand,
 * and a `color` declaration (stylesheet, arbitrary property or inline style) that reads it.
 */
const DANGER_AS_TEXT = new RegExp(
  [
    String.raw`(?<![\w-])text-danger(?![\w-])`,
    String.raw`(?<![\w-])text-\[[^\]\s]*${DANGER_TOKEN}`,
    String.raw`(?<![\w-])text-\([^)\s]*${DANGER_TOKEN}`,
    String.raw`(?<![\w-])(?:color|-webkit-text-fill-color|WebkitTextFillColor)\s*:\s*[^;{}]*var\(\s*${DANGER_TOKEN}`,
  ].join("|"),
  "g",
);

const asText = (source: string) => [...code(source).matchAll(DANGER_AS_TEXT)].map((m) => m[0]);

function shippingFiles(): string[] {
  const found: string[] = [];

  function walk(dir: string): void {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(tsx?|css)$/.test(name)) found.push(relative(ROOT, path));
    }
  }

  walk(join(ROOT, "app"));
  walk(join(ROOT, "errors"));
  return found;
}

describe("no text is set in danger", () => {
  const files = shippingFiles();

  it("sweeps app/, its stylesheet and errors/", () => {
    expect(files.length).toBeGreaterThan(100);
    expect(files).toContain("app/globals.css");
    expect(files).toContain("errors/failure-treatment.ts");
    // The sweep reads files that do use `danger`, so a green run is not an empty one.
    expect(files.some((file) => code(readFileSync(join(ROOT, file), "utf8")).includes("stroke-danger"))).toBe(
      true,
    );
  });

  it.each(files)("%s", (file) => {
    expect(asText(readFileSync(join(ROOT, file), "utf8"))).toEqual([]);
  });
});

describe("what the sweep catches", () => {
  it.each([
    'const a = "text-danger";',
    'const a = "hover:text-danger";',
    'const a = "group-hover/take-off:text-danger";',
    'const a = "text-danger/80";',
    'const a = "text-[var(--color-danger)]";',
    'const a = "text-(--danger)";',
    'const a = "[color:var(--danger)]";',
    'const a = { color: "var(--color-danger)" };',
    ".a { color: var(--color-danger); }",
    ".a { -webkit-text-fill-color: var(--danger); }",
  ])("danger as text: %s", (source) => {
    expect(asText(source)).toHaveLength(1);
  });

  it.each([
    'const a = "danger-line";',
    'const a = "stroke-danger fill-danger";',
    ".a { box-shadow: inset 0 0 0 1px var(--color-danger); }",
    ".a { border-color: var(--color-danger); }",
    ":root { --danger: var(--dark-danger); --color-danger: var(--danger); }",
    "/* text-danger is what this used to be */",
  ])("danger as a graphic, or a mention: %s", (source) => {
    expect(asText(source)).toEqual([]);
  });
});
