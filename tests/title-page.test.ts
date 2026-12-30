import { describe, expect, it } from "vitest";

import {
  nextToWatch,
  seasonCounts,
  seasonCountWords,
  seasonMarkTarget,
  titlePrimaryAction,
  withUpNext,
} from "@/app/(signed-in)/library/title-page";
import type { EpisodeDetail } from "@/db/access";

/**
 * Issue #357 — the title page's rules, as the functions that decide them. Each takes what
 * the page already holds and returns what the reader is offered, so the page is one render
 * of these answers rather than a second place the rules live.
 */

const TODAY = "2026-09-23";

let counter = 0;

function episode(over: Partial<EpisodeDetail> = {}): EpisodeDetail {
  counter += 1;
  return {
    id: `episode-${counter}`,
    seasonNo: 1,
    episodeNo: 1,
    name: `Episode ${counter}`,
    stillPath: null,
    airDate: "2026-01-01",
    runtimeMins: 50,
    overview: null,
    watched: false,
    watches: 0,
    upNext: false,
    ...over,
  } as EpisodeDetail;
}

/** A season of `count` episodes, all aired, the first `watched` of them watched. */
function season(seasonNo: number, count: number, watched = 0): EpisodeDetail[] {
  return Array.from({ length: count }, (_, index) =>
    episode({
      seasonNo,
      episodeNo: index + 1,
      watched: index < watched,
      watches: index < watched ? 1 : 0,
    }),
  );
}

describe("the main button", () => {
  it("offers Add for a title that is not in the library", () => {
    expect(
      titlePrimaryAction({ owned: false, kind: "show", state: null, nextEpisode: null }),
    ).toEqual({ kind: "add", label: "Add" });
    expect(
      titlePrimaryAction({ owned: false, kind: "film", state: null, nextEpisode: null }),
    ).toEqual({ kind: "add", label: "Add" });
  });

  it("offers the next episode for a show being watched", () => {
    const next = episode({ seasonNo: 4, episodeNo: 1 });

    expect(
      titlePrimaryAction({ owned: true, kind: "show", state: "watching", nextEpisode: next }),
    ).toEqual({ kind: "mark-episode", label: "Mark S4 E1 watched", episode: next });
  });

  it("still offers the next episode for a show that was given up on", () => {
    const next = episode({ seasonNo: 2, episodeNo: 3 });

    expect(
      titlePrimaryAction({ owned: true, kind: "show", state: "abandoned", nextEpisode: next }),
    ).toEqual({ kind: "mark-episode", label: "Mark S2 E3 watched", episode: next });
  });

  it("names a special by its word on the button", () => {
    const next = episode({ seasonNo: 0, episodeNo: 3 });

    expect(
      titlePrimaryAction({ owned: true, kind: "show", state: "watching", nextEpisode: next }),
    ).toMatchObject({ label: "Mark Specials E3 watched" });
  });

  it("offers nothing for a show with no episode left to watch", () => {
    expect(
      titlePrimaryAction({ owned: true, kind: "show", state: "caught_up", nextEpisode: null }),
    ).toEqual({ kind: "none" });
    expect(
      titlePrimaryAction({ owned: true, kind: "show", state: "finished", nextEpisode: null }),
    ).toEqual({ kind: "none" });
  });

  it("offers Mark watched for a film not yet seen, and Watch again for one that has been", () => {
    expect(
      titlePrimaryAction({ owned: true, kind: "film", state: "watchlist", nextEpisode: null }),
    ).toEqual({ kind: "mark-film", label: "Mark watched" });
    expect(
      titlePrimaryAction({ owned: true, kind: "film", state: "finished", nextEpisode: null }),
    ).toEqual({ kind: "rewatch-film", label: "Watch again" });
  });
});

describe("the next episode to watch", () => {
  it("is the first aired, unwatched regular episode after the furthest one watched", () => {
    const episodes = [...season(1, 3, 3), ...season(2, 3, 1)];

    expect(nextToWatch(episodes, TODAY)).toBe(episodes[4]);
  });

  it("skips a gap behind the furthest watched episode rather than going back to it", () => {
    const episodes = season(1, 4);
    const withGap = episodes.map((one, index) =>
      index === 2 ? { ...one, watched: true, watches: 1 } : one,
    );

    expect(nextToWatch(withGap, TODAY)).toBe(withGap[3]);
  });

  it("is the first episode when nothing has been watched", () => {
    const episodes = season(1, 3);

    expect(nextToWatch(episodes, TODAY)).toBe(episodes[0]);
  });

  it("is nothing when the next episode has not aired yet", () => {
    const episodes = [...season(1, 2, 2), episode({ seasonNo: 1, episodeNo: 3, airDate: "2026-10-01" })];

    expect(nextToWatch(episodes, TODAY)).toBeNull();
  });

  it("is nothing when the next episode has no air date", () => {
    const episodes = [...season(1, 1, 1), episode({ seasonNo: 1, episodeNo: 2, airDate: null })];

    expect(nextToWatch(episodes, TODAY)).toBeNull();
  });

  it("never offers a special", () => {
    const episodes = [episode({ seasonNo: 0, episodeNo: 1 }), ...season(1, 1, 1)];

    expect(nextToWatch(episodes, TODAY)).toBeNull();
  });
});

describe("Mark season", () => {
  it("covers every aired, unwatched episode up to the season's last aired one", () => {
    const episodes = season(4, 8, 2);
    const target = seasonMarkTarget(episodes, 4, TODAY);

    expect(target?.through).toBe(episodes[7]);
    expect(target?.covered).toEqual(episodes.slice(2));
  });

  it("stops at the last episode that has aired", () => {
    const episodes = [...season(1, 2), episode({ seasonNo: 1, episodeNo: 3, airDate: "2026-12-01" })];
    const target = seasonMarkTarget(episodes, 1, TODAY);

    expect(target?.through).toBe(episodes[1]);
    expect(target?.covered).toEqual(episodes.slice(0, 2));
  });

  it("includes earlier seasons' gaps, the way marking up to an episode does", () => {
    const episodes = [...season(1, 2, 1), ...season(2, 2)];
    const target = seasonMarkTarget(episodes, 2, TODAY);

    expect(target?.covered).toEqual([episodes[1], episodes[2], episodes[3]]);
  });

  it("is offered for no season that is already watched", () => {
    expect(seasonMarkTarget(season(1, 3, 3), 1, TODAY)).toBeNull();
  });

  it("is offered for no season that has not aired", () => {
    const episodes = [episode({ seasonNo: 1, episodeNo: 1, airDate: "2027-01-01" })];

    expect(seasonMarkTarget(episodes, 1, TODAY)).toBeNull();
  });

  it("is offered for no specials", () => {
    expect(seasonMarkTarget([episode({ seasonNo: 0, episodeNo: 1 })], 0, TODAY)).toBeNull();
  });
});

describe("how far you are in every season", () => {
  const words = (episodes: readonly EpisodeDetail[]) =>
    [...seasonCounts(episodes)].map(([seasonNo, count]) => [seasonNo, seasonCountWords(count)]);

  it("says nothing for none watched, the fraction for some, and done for all", () => {
    expect(words([...season(1, 10), ...season(2, 10, 3), ...season(3, 2, 2)])).toEqual([
      [1, null],
      [2, { shown: "3/10", spoken: "3 of 10 watched" }],
      [3, { shown: "done", spoken: "watched" }],
    ]);
  });

  it("counts every listed episode, aired or not, as the bar does", () => {
    const listed = [...season(1, 2, 2), episode({ seasonNo: 1, episodeNo: 3, airDate: "2030-01-01" })];
    expect(seasonCounts(listed).get(1)).toEqual({ watched: 2, total: 3 });
  });

  it("counts Specials too", () => {
    expect(
      seasonCounts([
        episode({ seasonNo: 0, watched: true, watches: 1 }),
        episode({ seasonNo: 0, episodeNo: 2 }),
      ]).get(0),
    ).toEqual({ watched: 1, total: 2 });
  });

  it("says done for a watched Specials, and nothing for no episodes at all", () => {
    expect(words([episode({ seasonNo: 0, watched: true, watches: 2 })])).toEqual([
      [0, { shown: "done", spoken: "watched" }],
    ]);
    expect(words([])).toEqual([]);
  });

  it("writes a long season's numbers in full", () => {
    expect(seasonCountWords({ watched: 1099, total: 1100 })?.shown).toBe("1099/1100");
  });
});

describe("where Up next is", () => {
  const upNext = (episodes: readonly EpisodeDetail[]) =>
    withUpNext(episodes)
      .filter((one) => one.upNext)
      .map((one) => `S${one.seasonNo} E${one.episodeNo}`);

  it("follows the furthest episode watched, over a gap and across a season", () => {
    expect(upNext(season(1, 4, 2))).toEqual(["S1 E3"]);
    expect(upNext([...season(1, 2, 2), ...season(2, 2)])).toEqual(["S2 E1"]);
    const gap = season(1, 5, 1).map((one) => (one.episodeNo === 4 ? { ...one, watched: true } : one));
    expect(upNext(gap)).toEqual(["S1 E5"]);
  });

  it("moves off the episode the server named once the ticks have moved, and back again", () => {
    const read = season(1, 5, 4).map((one) => ({ ...one, upNext: one.episodeNo === 5 }));
    expect(upNext(read)).toEqual(["S1 E5"]);
    const undone = read.map((one) => ({ ...one, watched: one.episodeNo === 1 }));
    expect(upNext(undone)).toEqual(["S1 E2"]);
  });

  it("is nowhere when nothing is watched, or nothing follows, or only a special is watched", () => {
    expect(upNext(season(1, 3))).toEqual([]);
    expect(upNext(season(1, 3, 3))).toEqual([]);
    expect(upNext([episode({ seasonNo: 0, watched: true }), ...season(1, 2)])).toEqual([]);
  });

  it("names an episode that has not aired, as the server does", () => {
    const next = episode({ episodeNo: 2, airDate: "2027-01-01" });
    expect(upNext([episode({ watched: true }), next])).toEqual(["S1 E2"]);
  });
});
