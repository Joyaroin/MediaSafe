import { describe, expect, it } from "vitest";

import { narrowestForSegments } from "@/app/(signed-in)/up-next/season-bar";

/**
 * *A very long season gets one bar, not segments* (#674): the rule, swept. What a browser
 * draws by it is `tests/e2e/up-next-season-progress.spec.ts`'s.
 */

/** A segment's width in a row this wide: the 4px gaps taken out, the rest shared. */
const segment = (row: number, episodes: number) => (row - (episodes - 1) * 4) / episodes;

/** Segments while each is at least 4px wide, so a row exactly at the answer draws them. */
const draws = (row: number, episodes: number) => row >= narrowestForSegments(episodes);

describe("segments only while each would be at least 4px wide", () => {
  const seasons = Array.from({ length: 1_000 }, (_, index) => index + 1);

  it("answers the row on which each segment is exactly 4px, which draws segments", () => {
    for (const episodes of seasons) {
      const row = narrowestForSegments(episodes);
      expect(segment(row, episodes), `${episodes} episodes`).toBe(4);
      expect(draws(row, episodes), `${episodes} episodes`).toBe(true);
      expect(segment(row - 1 / 64, episodes)).toBeLessThan(4);
      expect(draws(row - 1 / 64, episodes)).toBe(false);
    }
  });

  it("agrees with a segment's own width on every row a card can be", () => {
    for (let row = 240; row <= 900; row += 0.5) {
      for (const episodes of seasons.slice(0, 200)) {
        if (draws(row, episodes) !== segment(row, episodes) >= 4) {
          expect.fail(`${episodes} episodes on ${row}px`);
        }
      }
    }
  });
});
