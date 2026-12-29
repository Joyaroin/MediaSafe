import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * A poster lifts under a mouse (spec #638, #646), and replaces the desktop tilt. What it does
 * on each screen is `tests/e2e/poster-glow.spec.ts`'s, in a browser. This holds the one thing
 * readable without one: that the rise is only ever drawn for a mouse, and never for a reader
 * who asked for reduced motion.
 */
const CSS = readFileSync("app/globals.css", "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** Every `@media` block's query and body, braces matched. */
function mediaBlocks(css: string): { query: string; body: string }[] {
  return [...css.matchAll(/@media\s+([^{]+)\{/g)].map((match) => {
    const start = match.index + match[0].length;
    let depth = 1;
    let end = start;
    while (depth > 0) {
      if (css[end] === "{") depth += 1;
      if (css[end] === "}") depth -= 1;
      end += 1;
    }
    return { query: match[1].trim(), body: css.slice(start, end - 1) };
  });
}

const RISE = /translate:\s*0 calc\(-1 \* var\(--lift-by\)\)/g;

describe("a poster rises for a mouse and nothing else", () => {
  it("is declared only where a mouse can hover and movement is wanted", () => {
    const holding = mediaBlocks(CSS).filter((block) => block.body.match(RISE) !== null);

    expect(CSS.match(RISE)).toHaveLength(1);
    expect(holding.map((block) => block.query)).toEqual([
      "(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)",
    ]);
  });
});
