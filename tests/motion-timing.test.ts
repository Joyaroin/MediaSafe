import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { HOLD_MS } from "@/app/(signed-in)/up-next/up-next-card";

/**
 * **The timing rule** (#638, section 7; built by #639): a movement that answers a mark has
 * finished before the mark's hold does, so nothing is cut off when the card changes.
 *
 * Two movements answer a mark:
 *
 * - **A season finishing**, not built yet: with #648 its segments will join over
 *   `--dur-travel` (they join on a spring today), then a light will run over `--dur-sweep`,
 *   one after the other.
 * - **The tick**: it draws itself over `--dur-travel`.
 *
 * The durations are read from `app/globals.css` as text, and the hold is the constant the
 * app counts down, so a longer token or a shorter hold fails here.
 */

const CSS = readFileSync(join(__dirname, "../app/globals.css"), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);

/** A duration token in milliseconds, from its one declaration. */
function duration(name: string): number {
  const all = [...CSS.matchAll(new RegExp(`^\\s*--${name}:\\s*([^;]+);`, "gm"))];
  expect(all, `--${name} must have exactly one declaration`).toHaveLength(1);
  const value = all[0][1].trim().match(/^([\d.]+)(ms|s)$/);
  expect(value, `--${name} must be a plain time, not ${all[0][1]}`).not.toBeNull();
  return Number(value![1]) * (value![2] === "s" ? 1000 : 1);
}

describe("every movement that answers a mark ends before the hold does", () => {
  it("a season's join and then its light", () => {
    expect(duration("dur-travel") + duration("dur-sweep")).toBeLessThan(HOLD_MS);
  });

  it("the tick drawing", () => {
    // Read off the rule that draws it, so a tick moved onto a longer token fails here.
    const token = CSS.match(/animation:\s*tick-draw\s+var\(--([\w-]+)\)/)?.[1];
    expect(token, "tick-draw is timed by a duration token").toBeDefined();
    expect(duration(token!)).toBeLessThan(HOLD_MS);
  });
});
