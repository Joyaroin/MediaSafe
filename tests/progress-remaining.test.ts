import { describe, expect, it } from "vitest";

import { progressWords, seasonWatchProgress } from "@/app/(signed-in)/library/progress-remaining";
import { nextToWatch } from "@/app/(signed-in)/library/title-page";
import type { EpisodeDetail } from "@/db/access";

const TODAY = "2026-09-23";
const PAST = "2026-09-01";
const FUTURE = "2026-10-01";

/**
 * `stillPath` and `runtimeMins` are `null` on every episode here and are never read by
 * anything under test. They are written out rather than cast away so that this factory keeps
 * producing a real `EpisodeDetail`, and a field added to that type in future still fails here
 * rather than being absorbed by an `as`.
 */
const ep = (
  seasonNo: number,
  episodeNo: number,
  watched: boolean,
  airDate: string | null = PAST,
): EpisodeDetail => ({
  id: `${seasonNo}-${episodeNo}`,
  seasonNo,
  episodeNo,
  name: `Episode ${episodeNo}`,
  // Derived rather than passed: this factory's one input about watching is `watched`, and
  // a count that disagreed with it would be a fixture describing a row the read cannot
  // produce (`db/access.ts` computes both from one number).
  watches: watched ? 1 : 0,
  stillPath: null,
  airDate,
  runtimeMins: null,
  watched,
  upNext: false,
});

/**
 * One season's count on the title page, which season is the one the reader is in, and how
 * many aired episodes are left in all (issues #403 and #716).
 */
describe("seasonWatchProgress", () => {
  const show = [
    ep(0, 1, false),
    ep(1, 1, true),
    ep(1, 2, true),
    ep(2, 1, true),
    ep(2, 2, false),
    ep(2, 3, false),
  ];

  it("counts the season the next episode is in, and only that season", () => {
    expect(seasonWatchProgress(show, show[4], TODAY)).toEqual({
      seasonNo: 2,
      watched: 1,
      total: 3,
      leftInAll: 2,
    });
  });

  it("falls back to the last regular season when nothing is next", () => {
    // Caught up or finished: no next episode, so the last season stands for the show.
    expect(seasonWatchProgress(show, null, TODAY)).toMatchObject({
      seasonNo: 2,
      watched: 1,
      total: 3,
    });
  });

  it("does not take the order of the list on trust", () => {
    expect(seasonWatchProgress([...show].reverse(), null, TODAY)?.seasonNo).toBe(2);
  });

  it("never reports the specials as the season you are in", () => {
    // A next episode in the specials still reads the last regular season.
    expect(seasonWatchProgress(show, show[0], TODAY)?.seasonNo).toBe(2);
  });

  it("has no season to report for a show with only specials, or none at all", () => {
    expect(seasonWatchProgress([ep(0, 1, true)], null, TODAY)).toBeNull();
    expect(seasonWatchProgress([], null, TODAY)).toBeNull();
  });
});

/** Issue #716: the line under the bar. */
describe("progress in words", () => {
  const words = (episodes: readonly EpisodeDetail[]) => {
    const progress = seasonWatchProgress(episodes, nextToWatch(episodes, TODAY), TODAY);
    return progress === null ? null : progressWords(progress);
  };

  it("counts none watched from 0, with every aired episode left", () => {
    expect(words([ep(1, 1, false), ep(1, 2, false), ep(2, 1, false)])).toBe(
      "0 of 2 in season 1, 3 episodes left in all",
    );
  });

  it("says the season you are in, and what is left in every regular season", () => {
    expect(
      words([ep(1, 1, true), ep(1, 2, false), ep(2, 1, true), ep(2, 2, false), ep(2, 3, false)]),
    ).toBe("1 of 3 in season 2, 3 episodes left in all");
  });

  it("drops the second half when all are watched", () => {
    expect(words([ep(1, 1, true), ep(2, 1, true), ep(2, 2, true)])).toBe("2 of 2 in season 2");
  });

  it("counts Specials neither as the season nor in what is left", () => {
    expect(words([ep(0, 1, true), ep(0, 2, false), ep(1, 1, false)])).toBe(
      "0 of 1 in season 1, 1 episode left in all",
    );
  });

  it("says nothing for a show with only Specials, watched or not", () => {
    expect(words([ep(0, 1, true)])).toBeNull();
    expect(words([ep(0, 1, false)])).toBeNull();
  });

  it("counts every listed episode of the season, but only aired ones as left", () => {
    expect(
      words([ep(1, 1, true), ep(1, 2, false), ep(1, 3, false, FUTURE), ep(1, 4, false, null)]),
    ).toBe("1 of 4 in season 1, 1 episode left in all");
    expect(words([ep(1, 1, false, FUTURE), ep(1, 2, false, FUTURE)])).toBe("0 of 2 in season 1");
  });

  it("counts an episode airing today as aired", () => {
    expect(words([ep(1, 1, false, TODAY)])).toBe("0 of 1 in season 1, 1 episode left in all");
  });

  it("says one episode for one, and writes a long show's numbers in full", () => {
    expect(words([ep(1, 1, true), ep(1, 2, false)])).toBe(
      "1 of 2 in season 1, 1 episode left in all",
    );
    expect(progressWords({ seasonNo: 21, watched: 1099, total: 1100, leftInAll: 1201 })).toBe(
      "1099 of 1100 in season 21, 1201 episodes left in all",
    );
  });
});
