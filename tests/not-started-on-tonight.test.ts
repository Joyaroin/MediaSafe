import { describe, expect, it } from "vitest";

import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { createWatchMarks } from "@/app/(signed-in)/library/watch-marks";
import { startsOver } from "@/app/(signed-in)/up-next/remembered-rail";
import { tonightScreen, type TonightData } from "@/app/(signed-in)/up-next/tonight-screen";
import { markFromCard, undoFromCard } from "@/app/(signed-in)/up-next/up-next-mark";
import type { TonightEpisode, TonightNotStartedShow } from "@/db/access";
import { createWriteFailureStore } from "@/errors/write-failure";

/**
 * Tonight's shows not started — issue #551's rules as issue #767 left them, with no DOM: they
 * stand on *Start something new* (`tests/tonight-pick.test.ts` holds its order and its 12),
 * and when one leaves it. The rendered behaviour is `tests/e2e/tonight-not-started.spec.ts`.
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

describe("where the shows not started go", () => {
  const five = ["a", "b", "c", "d", "e"].map((id, at) => show(id, [PILOT, SECOND], at + 1));
  const watching = show("w", [SECOND]);

  it("puts them all on the shelf while a show is being watched", () => {
    const screen = tonightScreen(data({ ongoing: [watching], notStarted: five }), harness().marks, null, true);

    expect(screen.pick).toEqual({ libraryEntryId: "w", kind: "show" });
    expect(screen.startSomethingNew).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("picks the newest, and leaves it off the shelf, when nothing is being watched", () => {
    const screen = tonightScreen(data({ notStarted: five }), harness().marks, null, true);

    expect(screen.pick).toEqual({ libraryEntryId: "a", kind: "show-not-started" });
    expect(screen.startSomethingNew).toEqual(["b", "c", "d", "e"]);
  });

  it("picks one as soon as the last show is finished, without waiting for a load", async () => {
    const { marks, answerRecord } = harness();
    const last = show("w", [SECOND]);
    const held = data({ ongoing: [last], notStarted: five });
    let screen = tonightScreen(held, marks, null, true);

    void markFromCard(marks, last, SECOND);
    await settle();
    answerRecord[0]({ ok: true, state: "caught_up", stateReadAt: 1 });
    await settle();
    screen = tonightScreen(held, marks, screen, true);
    expect(screen.pick?.libraryEntryId).toBe("w");

    marks.settle({ libraryEntryId: "w", episodeId: SECOND.episodeId });
    screen = tonightScreen(held, marks, screen, true);
    expect(screen.pick?.libraryEntryId).toBe("a");
  });
});

/** Started from its title's page: the shelf has no tick. */
describe("a show on the shelf that is started somewhere else", () => {
  const busy = () => {
    const entry = show("a", [PILOT, SECOND]);
    return { entry, held: data({ ongoing: [show("w", [SECOND])], notStarted: [entry] }) };
  };

  it("leaves the shelf for the front of Keep watching", async () => {
    const { marks, answerRecord } = harness();
    const { entry, held } = busy();
    let screen = tonightScreen(held, marks, null, true);
    expect(screen.startSomethingNew).toEqual(["a"]);

    void markFromCard(marks, entry, PILOT);
    await settle();
    answerRecord[0]({ ok: true, state: "watching", stateReadAt: 1 });
    await settle();
    marks.settle({ libraryEntryId: "a", episodeId: PILOT.episodeId });
    screen = tonightScreen(held, marks, screen, true);

    expect(screen.startSomethingNew).toEqual([]);
    expect(screen.pick).toEqual({ libraryEntryId: "a", kind: "show" });
    expect(screen.keepWatching).toEqual(["w"]);
  });

  it("is back on it when the mark is taken back", async () => {
    const { marks, answerRecord } = harness();
    const { entry, held } = busy();
    let screen = tonightScreen(held, marks, null, true);

    void markFromCard(marks, entry, PILOT);
    await settle();
    answerRecord[0]({ ok: true, state: "watching", stateReadAt: 1 });
    await settle();
    void undoFromCard(marks, entry, PILOT);
    await settle();
    screen = tonightScreen(held, marks, screen, true);

    expect(screen.startSomethingNew).toEqual(["a"]);
  });

  it("stands on it when its run arrived empty", () => {
    const screen = tonightScreen(
      data({ ongoing: [show("w", [SECOND])], notStarted: [show("a", [])] }),
      harness().marks,
      null,
      true,
    );

    expect(screen.startSomethingNew).toEqual(["a"]);
  });
});

/** Spec §7. Nothing on screen changes the choice until #771. */
describe("the shelf's place and the time choice", () => {
  const any = { choice: "any", contents: "a,b,c" };

  it("starts from the left only when the choice changes what is in it", () => {
    expect(startsOver(any, { choice: "film", contents: "c" })).toBe(true);
    expect(startsOver(any, { choice: "hour", contents: "a,b,c" })).toBe(false);
    expect(startsOver(any, { choice: "any", contents: "a,b" })).toBe(false);
    expect(startsOver(undefined, any)).toBe(false);
  });
});
