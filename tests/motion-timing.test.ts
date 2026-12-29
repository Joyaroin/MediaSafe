import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { HOLD_MS } from "@/app/(signed-in)/up-next/up-next-card";
import { join as seasonJoin } from "@/app/motion";

/**
 * **The timing rule** (#638, section 7; built by #639): a movement that answers a mark has
 * finished before the mark's hold does, so nothing is cut off when the card changes.
 *
 * Two movements answer a mark:
 *
 * - **A season finishing** (#648): its segments join over `--dur-travel`, then a light runs
 *   over `--dur-sweep`, one after the other. The join is Motion's, so its time is a number in
 *   `app/motion.ts`, held to the token here.
 * - **The tick**: it draws itself over `--dur-travel`.
 *
 * The durations are read from `app/globals.css` as text, the join from the transition the
 * segments are given, and the hold is the constant the app counts down, so a longer token or
 * number, or a shorter hold, fails here.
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
    // Read off the rule that draws the light: its duration, then what it waits for the join.
    const light = CSS.match(
      /animation:\s*season-light\s+var\(--([\w-]+)\)\s+var\(--[\w-]+\)\s+var\(--([\w-]+)\)/,
    );
    expect(light, "season-light is timed and delayed by duration tokens").not.toBeNull();
    const [, sweep, wait] = light!;
    const joining = seasonJoin.duration * 1000;

    expect(joining, "the join in app/motion.ts is --dur-travel").toBe(duration("dur-travel"));
    expect(duration(wait), "the light starts when the join is over").toBe(joining);
    expect(duration(wait) + duration(sweep)).toBeLessThan(HOLD_MS);
  });

  it("the tick drawing", () => {
    // Read off the rule that draws it, so a tick moved onto a longer token fails here.
    const token = CSS.match(/animation:\s*tick-draw\s+var\(--([\w-]+)\)/)?.[1];
    expect(token, "tick-draw is timed by a duration token").toBeDefined();
    expect(duration(token!)).toBeLessThan(HOLD_MS);
  });
});
