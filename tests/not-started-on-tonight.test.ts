import { describe, expect, it } from "vitest";

import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { createWatchMarks } from "@/app/(signed-in)/library/watch-marks";
import { startWithInWords } from "@/app/(signed-in)/up-next/episode-card-line";
import { NOT_STARTED_ON_TONIGHT } from "@/app/(signed-in)/up-next/not-started";
import { tonightScreen, type TonightData } from "@/app/(signed-in)/up-next/tonight-screen";
import { markFromCard, undoFromCard } from "@/app/(signed-in)/up-next/up-next-mark";
import type { TonightEpisode, TonightNotStartedShow } from "@/db/access";
import { createWriteFailureStore } from "@/errors/write-failure";

/**
 * Tonight's Not started group — the surface's rules (issue #551), with no DOM, as
 * `up-next-card-mark.test.ts` does for the cards: where the shows go (the pick or the
 * group), when a row leaves, and the line it reads. The rendered behaviour is
 * `tests/e2e/tonight-not-started.spec.ts`.
 *
 * #766 replaced one rule: a show not started is the pick **as soon as** nothing else is
 * being watched, where it used to wait for the next load.
 */

function episodeAt(seasonNo: number, episodeNo: number, name: string): TonightEpisode {
  return {
    episodeId: `episode-${seasonNo}-${episodeNo}`,
    episodeName: name,
    seasonNo,
    episodeNo,
    lastAiredInSeason: false,
    seasonAiring: false,
    lastOfShow: false,
    seasonReleased: 8,
    stillPath: null,
    runtimeMins: 40,
  };
}

function show(id: string, episodes: readonly TonightEpisode[], age = 1): TonightNotStartedShow {
  return {
    kind: "show",
    tmdbId: 1,
    backdropPath: null,
    addedAt: `2026-01-0${10 - age}T00:00:00.000Z`,
    libraryEntryId: id,
    titleId: `title-${id}`,
    titleName: `Show ${id}`,
    releaseYear: 2024,
    posterPath: null,
    episodeId: episodes[0]?.episodeId ?? "none",
    episodeName: episodes[0]?.episodeName ?? null,
    seasonNo: 1,
    episodeNo: 1,
    airDate: "2024-01-01",
    runtimeMins: 40,
    stillPath: null,
    inProduction: true,
    posterColour: null,
    seasonWatched: 0,
    seasonReleased: 8,
    queue: { episodes, more: false },
  };
}

const PILOT = episodeAt(1, 1, "Pilot");
const SECOND = episodeAt(1, 2, "Second");

function harness() {
  const answerRecord: Array<(outcome: TitleWriteOutcome) => void> = [];
  const marks = createWatchMarks({
    writer: {
      record() {
        return new Promise((resolve) => answerRecord.push(resolve));
      },
      remove() {
        return new Promise<TitleWriteOutcome>(() => {});
      },
      undo() {
        return new Promise<TitleWriteOutcome>(() => {});
      },
      recordUpTo(): Promise<TitleWriteOutcome> {
        throw new Error("never");
      },
      undoUpTo(): Promise<TitleWriteOutcome> {
        throw new Error("never");
      },
      async setStopped() {
        throw new Error("Unexpected Stop or Pick up press");
      },
    },
    failures: createWriteFailureStore(),
    mintKey: () => "key",
  });
  return { marks, answerRecord };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const data = (over: Partial<TonightData>): TonightData => ({
  ongoing: [],
  oldFriends: [],
  notStarted: [],
  films: [],
  ...over,
});

describe("where the Not started shows go", () => {
  const five = ["a", "b", "c", "d", "e"].map((id, at) => show(id, [PILOT, SECOND], at + 1));
  const watching = show("w", [SECOND]);

  it("keeps the newest three in the group while Continue watching has an entry", () => {
    const screen = tonightScreen(data({ ongoing: [watching], notStarted: five }), harness().marks, null);

    expect(screen.pick).toEqual({ libraryEntryId: "w", kind: "show" });
    expect(screen.notStartedRows).toEqual(["a", "b", "c"]);
    expect(screen.notStartedRows).toHaveLength(NOT_STARTED_ON_TONIGHT);
  });

  it("picks the newest, and leaves it out of the group, when nothing is being watched", () => {
    const screen = tonightScreen(data({ notStarted: five }), harness().marks, null);

    expect(screen.pick).toEqual({ libraryEntryId: "a", kind: "show-not-started" });
    expect(screen.notStartedRows).toEqual(["b", "c", "d"]);
  });

  it("picks one as soon as the last show is finished, without waiting for a load", async () => {
    const { marks, answerRecord } = harness();
    const last = show("w", [SECOND]);
    const held = data({ ongoing: [last], notStarted: five });
    let screen = tonightScreen(held, marks, null);

    void markFromCard(marks, last, SECOND);
    await settle();
    answerRecord[0]({ ok: true, state: "caught_up", stateReadAt: 1 });
    await settle();
    screen = tonightScreen(held, marks, screen);
    expect(screen.pick?.libraryEntryId).toBe("w");

    marks.settle({ libraryEntryId: "w", episodeId: SECOND.episodeId });
    screen = tonightScreen(held, marks, screen);
    expect(screen.pick?.libraryEntryId).toBe("a");
  });
});

describe("a Not started row's life", () => {
  const busy = () => {
    const entry = show("a", [PILOT, SECOND]);
    return { entry, held: data({ ongoing: [show("w", [SECOND])], notStarted: [entry] }) };
  };

  it("stays through the press and its hold, and the show leads when the hold ends", async () => {
    const { marks, answerRecord } = harness();
    const { entry, held } = busy();
    let screen = tonightScreen(held, marks, null);
    expect(screen.notStartedRows).toEqual(["a"]);

    void markFromCard(marks, entry, PILOT);
    await settle();
    screen = tonightScreen(held, marks, screen);
    expect(screen.notStartedRows).toEqual(["a"]);

    answerRecord[0]({ ok: true, state: "watching", stateReadAt: 1 });
    await settle();
    marks.settle({ libraryEntryId: "a", episodeId: PILOT.episodeId });
    screen = tonightScreen(held, marks, screen);

    expect(screen.notStartedRows).toEqual([]);
    expect(screen.pick).toEqual({ libraryEntryId: "a", kind: "show" });
    expect(screen.keepWatching).toEqual(["w"]);
  });

  it("stays when the mark is taken back", async () => {
    const { marks, answerRecord } = harness();
    const { entry, held } = busy();
    let screen = tonightScreen(held, marks, null);

    void markFromCard(marks, entry, PILOT);
    await settle();
    answerRecord[0]({ ok: true, state: "watching", stateReadAt: 1 });
    await settle();
    void undoFromCard(marks, entry, PILOT);
    await settle();
    screen = tonightScreen(held, marks, screen);

    expect(screen.notStartedRows).toEqual(["a"]);
  });

  it("stays when its run arrived empty", () => {
    const screen = tonightScreen(
      data({ ongoing: [show("w", [SECOND])], notStarted: [show("a", [])] }),
      harness().marks,
      null,
    );

    expect(screen.notStartedRows).toEqual(["a"]);
  });
});

describe("the line", () => {
  it("reads Start with the code and the episode's name, and no season count", () => {
    expect(startWithInWords(1, 1, "Pilot")).toBe("Start with S1 E1 · Pilot");
    expect(startWithInWords(1, 1, "Pilot")).not.toMatch(/this season|remaining/);
  });

  it("reads without a name when TMDB has none", () => {
    expect(startWithInWords(2, 1, null)).toBe("Start with S2 E1");
  });
});
