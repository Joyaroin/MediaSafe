import { describe, expect, it } from "vitest";

import { seasonProgress } from "@/app/(signed-in)/up-next/up-next-mark";
import type { QueuedEpisode } from "@/db/access";
import {
  episodeCode,
  remainingInWords,
  rowLine,
  seasonCountInWords,
} from "@/app/(signed-in)/up-next/episode-card-line";

/**
 * The strings Tonight's and Coming up's rows print — issue #250.
 *
 * They are a module rather than expressions inside the card precisely so this suite can
 * exist: `vitest.config.mts` runs in `node` with no DOM, which is the same split
 * `up-next-mark.ts` and `tests/up-next-tile-mark.test.ts` already draw. A rule that only
 * exists inside a component is a rule nothing here can assert.
 */
describe("episodeCode", () => {
  it.each([
    [0, 3, "Specials E3"],
    [1, 1, "S1 E1"],
    [2, 4, "S2 E4"],
    [12, 24, "S12 E24"],
    [1, 104, "S1 E104"],
    [10, 100, "S10 E100"],
  ])("writes season %i, episode %i as %s", (seasonNo, episodeNo, code) => {
    expect(episodeCode(seasonNo, episodeNo)).toBe(code);
  });
});

describe("remainingInWords", () => {
  it("reads as an addition to the episode being offered", () => {
    expect(remainingInWords(8)).toBe("+8 remaining");
  });

  /** Withheld at zero: with aired-only counting, zero is *this is the last one out*. */
  it("goes absent at zero", () => {
    expect(remainingInWords(0)).toBeNull();
  });
});

/**
 * A Tonight row's line, spec #722 §6 (issue #769). The length is apart from the rest so that
 * the row can cut the one and never the other. Every part may be missing, and no dot may
 * stand with nothing on one side of it: the sweep is all eight.
 */
describe("rowLine", () => {
  const CODE = "S2 E2";
  const NAME = "Pasta";

  it.each([
    [CODE, NAME, 31, "S2 E2 · Pasta", " · 31 min"],
    [CODE, NAME, null, "S2 E2 · Pasta", null],
    [CODE, null, 31, "S2 E2", " · 31 min"],
    [CODE, null, null, "S2 E2", null],
    [null, NAME, 31, "Pasta", " · 31 min"],
    [null, NAME, null, "Pasta", null],
    [null, null, 31, "", "31 min"],
    [null, null, null, "", null],
  ])("of %s, %s and %s reads %j then %j", (code, name, mins, episode, length) => {
    expect(rowLine(code, name, mins)).toEqual({ episode, length });
  });

  it.each(["", "   ", "\n\t"])("takes the name %j for no name", (name) => {
    expect(rowLine(CODE, name, 31)).toEqual({ episode: CODE, length: " · 31 min" });
  });

  it("takes a length of 0 for none", () => {
    expect(rowLine(CODE, NAME, 0)).toEqual({ episode: "S2 E2 · Pasta", length: null });
  });

  it("leaves a name of marks alone as it is written", () => {
    expect(rowLine(CODE, "**** <>", 72)).toEqual({
      episode: "S2 E2 · **** <>",
      length: " · 1 h 12 min",
    });
  });
});

/**
 * Issue #538: a Tonight row counts the season, not the show. `n` is what is watched before
 * the episode on the row, `m` what has aired in its season — the featured slot's own
 * `N of M`, from the same `seasonProgress`.
 */
describe("seasonCountInWords", () => {
  it("reads as n of m in the season", () => {
    expect(seasonCountInWords({ watched: 1, released: 10 })).toBe("1 of 10 this season");
  });

  it("reads 0 of 8 on the first episode of a new season", () => {
    const entry = {
      seasonNo: 1,
      seasonWatched: 8,
      seasonReleased: 8,
      queue: { episodes: [queued(1, 8, 8), queued(2, 1, 8)], more: false },
    };
    // Season 2's opener, with the finale of season 1 marked from the row.
    expect(seasonCountInWords(seasonProgress(entry, entry.queue.episodes[1], 1))).toBe(
      "0 of 8 this season",
    );
  });

  it("counts what is watched before a season's last episode, not the episode itself", () => {
    const entry = {
      seasonNo: 1,
      seasonWatched: 9,
      seasonReleased: 10,
      queue: { episodes: [queued(1, 10, 10)], more: false },
    };
    expect(seasonCountInWords(seasonProgress(entry, entry.queue.episodes[0], 0))).toBe(
      "9 of 10 this season",
    );
  });

  it("is the same count the row has after marking the episode in front of it", () => {
    const entry = {
      seasonNo: 1,
      seasonWatched: 1,
      seasonReleased: 10,
      queue: { episodes: [queued(1, 2, 10), queued(1, 3, 10)], more: false },
    };
    expect(seasonCountInWords(seasonProgress(entry, entry.queue.episodes[0], 0))).toBe(
      "1 of 10 this season",
    );
    expect(seasonCountInWords(seasonProgress(entry, entry.queue.episodes[1], 1))).toBe(
      "2 of 10 this season",
    );
  });
});

function queued(seasonNo: number, episodeNo: number, seasonReleased: number) {
  return {
    episodeId: `e-${seasonNo}-${episodeNo}`,
    seasonNo,
    episodeNo,
    episodeName: null,
    stillPath: null,
    seasonReleased,
  } as unknown as QueuedEpisode;
}
