import { describe, expect, it } from "vitest";

import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { createWatchMarks } from "@/app/(signed-in)/library/watch-marks";
import {
  offerOf,
  pickTonight,
  TIME_CHOICE_NAMES,
  type PickFilm,
  type PickInput,
  type PickNotStartedShow,
  type PickShow,
  type ShowOffer,
  type TimeChoice,
  type TonightAnswer,
} from "@/app/(signed-in)/up-next/tonight-pick";
import { markFromCard, readUpNextMark, undoFromCard } from "@/app/(signed-in)/up-next/up-next-mark";
import type { TonightEpisode, TonightShow } from "@/db/access";
import { createWriteFailureStore } from "@/errors/write-failure";

/**
 * Tonight's one rule — issue #765, spec #722 §2, §4 and §5. What it is told comes in as
 * arguments, so no test here needs a DOM, a database or a clock.
 */

const CHOICES = Object.keys(TIME_CHOICE_NAMES) as TimeChoice[];

const lasting = (runtimeMins: number | null): ShowOffer => ({ runtimeMins });

function show(id: string, offer: ShowOffer = lasting(30)): PickShow {
  return { libraryEntryId: id, offer };
}

const day = (n: number) => `2026-03-${String(n).padStart(2, "0")}T12:00:00.000Z`;

function newShow(id: string, over: Partial<PickNotStartedShow> = {}): PickNotStartedShow {
  return {
    libraryEntryId: id,
    titleName: id,
    addedAt: day(1),
    offer: lasting(30),
    started: false,
    ...over,
  };
}

function film(id: string, over: Partial<PickFilm> = {}): PickFilm {
  return { libraryEntryId: id, titleName: id, addedAt: day(1), standing: true, ...over };
}

function input(over: Partial<PickInput> = {}): PickInput {
  return {
    keepWatching: [],
    beenAWhile: [],
    notStarted: [],
    films: [],
    time: "any",
    putAway: new Set(),
    held: false,
    ...over,
  };
}

const ask = (over: Partial<PickInput> = {}, last: TonightAnswer | null = null) =>
  pickTonight(input(over), last);

/** Every id the answer shows, the pick first. */
function shown(answer: TonightAnswer): string[] {
  return [
    ...(answer.pick === null ? [] : [answer.pick.libraryEntryId]),
    ...answer.keepWatching,
    ...answer.beenAWhile,
    ...answer.startSomethingNew,
  ];
}

/**
 * The sweep's titles, and the choices each fits written out by hand, so that the expected
 * answer is not the rule written a second time.
 */
const FITS: Record<string, readonly TimeChoice[]> = {
  keep40: ["any", "hour"],
  keep20: ["any", "half-hour", "hour"],
  old90: ["any"],
  old50: ["any", "hour"],
  new25: ["any", "half-hour", "hour"],
  film100: ["any", "film"],
};

describe("section 2: the pick is the first of the three groups, and is listed once", () => {
  const groups = [true, false];
  const cases = groups.flatMap((keep) =>
    groups.flatMap((old) =>
      groups.flatMap((start) =>
        CHOICES.flatMap((time) =>
          groups.map((put) => ({ keep, old, start, time, put })),
        ),
      ),
    ),
  );

  it("sweeps every combination", () => {
    expect(cases).toHaveLength(2 * 2 * 2 * 4 * 2);
  });

  it.each(cases)(
    "keep $keep, old $old, start $start, $time, put away $put",
    ({ keep, old, start, time, put }) => {
      const keepWatching = keep ? [show("keep40", lasting(40)), show("keep20", lasting(20))] : [];
      const beenAWhile = old ? [show("old90", lasting(90)), show("old50", lasting(50))] : [];
      const notStarted = start ? [newShow("new25", { offer: lasting(25), addedAt: day(2) })] : [];
      const films = start ? [film("film100")] : [];
      /* The first of each group, when anything is put away. */
      const putAway = new Set(put ? ["keep40", "old90", "new25"] : []);

      const answer = ask({ keepWatching, beenAWhile, notStarted, films, time, putAway });

      const here = (id: string) => !putAway.has(id) && FITS[id].includes(time);
      const expected = {
        keep: keep ? ["keep40", "keep20"].filter(here) : [],
        old: old ? ["old90", "old50"].filter(here) : [],
        start: start ? ["new25", "film100"].filter(here) : [],
      };
      const [first] = [...expected.keep, ...expected.old, ...expected.start];

      expect(answer.pick?.libraryEntryId).toBe(first);
      expect(answer.keepWatching).toEqual(expected.keep.filter((id) => id !== first));
      expect(answer.beenAWhile).toEqual(expected.old.filter((id) => id !== first));
      expect(answer.startSomethingNew).toEqual(expected.start.filter((id) => id !== first));
      expect(new Set(shown(answer)).size).toBe(shown(answer).length);
      expect(answer.message === null || answer.pick === null).toBe(true);
    },
  );

  it("says what kind of title the pick is", () => {
    expect(ask({ keepWatching: [show("a")] }).pick?.kind).toBe("show");
    expect(ask({ beenAWhile: [show("a")] }).pick?.kind).toBe("show");
    expect(ask({ notStarted: [newShow("a")] }).pick?.kind).toBe("show-not-started");
    expect(ask({ films: [film("a")] }).pick?.kind).toBe("film");
  });

  it("lists a title once when two reads both hold it", () => {
    const answer = ask({
      keepWatching: [show("a"), show("b")],
      beenAWhile: [show("b")],
      notStarted: [newShow("a"), newShow("b")],
      putAway: new Set(["z"]),
    });
    expect(shown(answer)).toEqual(["a", "b"]);
  });

  it("leaves out a finished show and a film no longer standing", () => {
    const answer = ask({
      keepWatching: [show("done", "finished"), show("a")],
      beenAWhile: [show("gone", "finished")],
      notStarted: [newShow("over", { offer: "finished" })],
      films: [film("seen", { standing: false })],
    });
    expect(shown(answer)).toEqual(["a"]);
  });
});

describe("section 4: what fits a time choice is the length of what is on offer", () => {
  const LENGTHS: readonly [number | null, readonly TimeChoice[]][] = [
    [null, ["any"]],
    [0, ["any"]],
    [1, ["any", "half-hour", "hour"]],
    [35, ["any", "half-hour", "hour"]],
    [36, ["any", "hour"]],
    [65, ["any", "hour"]],
    [66, ["any"]],
  ];

  it.each(LENGTHS)("an episode of %s minutes is under %j alone", (mins, choices) => {
    for (const time of CHOICES) {
      for (const group of ["keepWatching", "beenAWhile"] as const) {
        const answer = ask({ [group]: [show("a", lasting(mins))], time });
        expect(shown(answer), `${group}, ${time}`).toEqual(choices.includes(time) ? ["a"] : []);
      }
      const started = ask({ notStarted: [newShow("a", { offer: lasting(mins) })], time });
      expect(shown(started), `not started, ${time}`).toEqual(choices.includes(time) ? ["a"] : []);
    }
  });

  it("never puts a film under An hour, however long it is", () => {
    const sixty = { ...film("f"), offer: lasting(60) };
    expect(shown(ask({ films: [sixty], time: "hour" }))).toEqual([]);
    expect(shown(ask({ films: [sixty], time: "half-hour" }))).toEqual([]);
    expect(shown(ask({ films: [sixty], time: "film" }))).toEqual(["f"]);
  });

  it("shows films alone under A film", () => {
    const answer = ask({
      keepWatching: [show("k")],
      beenAWhile: [show("o")],
      notStarted: [newShow("n")],
      films: [film("f"), film("g")],
      time: "film",
    });
    expect(answer.pick).toEqual({ libraryEntryId: "f", kind: "film" });
    expect(shown(answer)).toEqual(["f", "g"]);
  });
});

describe("Keep watching and Been a while split where the read splits", () => {
  const twelve = Array.from({ length: 12 }, (_, n) => show(`k${n + 1}`));

  it("never pulls a thirteenth in when one is put away or too long", () => {
    for (const over of [
      { putAway: new Set(["k5"]) },
      { keepWatching: [...twelve.slice(0, 4), show("k5", lasting(90)), ...twelve.slice(5)], time: "hour" as const },
    ]) {
      const answer = ask({ keepWatching: twelve, beenAWhile: [show("thirteenth")], ...over });
      expect(answer.keepWatching).toHaveLength(10);
      expect(answer.beenAWhile).toEqual(["thirteenth"]);
    }
  });
});

describe("a title whose episodes are still arriving", () => {
  const arriving = show("new", "arriving");

  it("is first in Keep watching under Any length, and never the pick", () => {
    const answer = ask({ keepWatching: [arriving, show("a"), show("b")] });
    expect(answer.pick?.libraryEntryId).toBe("a");
    expect(answer.keepWatching).toEqual(["new", "b"]);
  });

  it.each(["half-hour", "hour", "film"] as const)("is nowhere under %s", (time) => {
    expect(shown(ask({ keepWatching: [arriving], time }))).toEqual([]);
  });

  it("leaves no pick and no message when it is all there is", () => {
    const answer = ask({ keepWatching: [arriving] });
    expect(answer).toMatchObject({ pick: null, message: null, keepWatching: ["new"] });
  });
});

describe("Start something new", () => {
  const films = (count: number) =>
    Array.from({ length: count }, (_, n) => film(`f${n + 1}`, { addedAt: day(28 - n) }));

  /* With a show to be the pick, the shelf is its own list. */
  it.each([
    [12, 12],
    [13, 12],
  ])("holds %i films as %i", (count, held) => {
    const answer = ask({ keepWatching: [show("k")], films: films(count) });
    expect(answer.startSomethingNew).toEqual(films(held).map((one) => one.libraryEntryId));
  });

  it("holds twelve besides a pick taken from it", () => {
    const answer = ask({ films: films(14) });
    expect(answer.pick?.libraryEntryId).toBe("f1");
    expect(answer.startSomethingNew).toEqual(
      films(13).slice(1).map((one) => one.libraryEntryId),
    );
  });

  it("applies the time choice and what is put away before it takes the twelve", () => {
    const long = Array.from({ length: 12 }, (_, n) =>
      newShow(`long${n}`, { offer: lasting(90), addedAt: day(20) }),
    );
    const short = newShow("short", { offer: lasting(20), addedAt: day(1) });
    const answer = ask({ keepWatching: [show("k")], notStarted: [...long, short], time: "hour" });
    expect(answer.startSomethingNew).toEqual(["short"]);

    const put = ask({
      keepWatching: [show("k")],
      films: films(13),
      putAway: new Set(["f1"]),
    });
    expect(put.startSomethingNew).toHaveLength(12);
    expect(put.startSomethingNew).toContain("f13");
  });

  it("puts films and shows in one order, newest added first", () => {
    const answer = ask({
      keepWatching: [show("k")],
      notStarted: [newShow("s9", { addedAt: day(9) }), newShow("s3", { addedAt: day(3) })],
      films: [film("f2", { addedAt: day(2) }), film("f5", { addedAt: day(5) })],
    });
    expect(answer.startSomethingNew).toEqual(["s9", "f5", "s3", "f2"]);
  });

  it("goes by name, then by id, when all were added at one moment", () => {
    const answer = ask({
      keepWatching: [show("k")],
      notStarted: [newShow("2", { titleName: "beta" }), newShow("4", { titleName: "Delta" })],
      films: [
        film("3", { titleName: "Charlie" }),
        film("1", { titleName: "alpha" }),
        film("0", { titleName: "beta" }),
      ],
    });
    expect(answer.startSomethingNew).toEqual(["1", "0", "2", "3", "4"]);
  });
});

/**
 * Each message of §4 and §5, under each choice, with what there is instead of a pick. `put`
 * marks the one title put away.
 */
describe("what stands in the pick's place", () => {
  const WHAT = {
    "a longer one": { keepWatching: [show("a", lasting(90))] },
    "one of unknown length": { keepWatching: [show("a", lasting(null))] },
    "one still arriving": { keepWatching: [show("a", "arriving")] },
    "one put away": { keepWatching: [show("a")], putAway: new Set(["a"]) },
    "a film put away": { films: [film("f")], putAway: new Set(["f"]) },
    "a finished one, put away": { keepWatching: [show("a", "finished")], putAway: new Set(["a"]) },
    none: {},
  } as const satisfies Record<string, Partial<PickInput>>;

  type What = keyof typeof WHAT;

  /* "pick" where there is one, so no message. */
  const EXPECTED: Record<TimeChoice, Record<What, string | null>> = {
    any: {
      "a longer one": "pick",
      "one of unknown length": "pick",
      "one still arriving": null,
      "one put away": "all-put-away",
      "a film put away": "all-put-away",
      "a finished one, put away": null,
      none: null,
    },
    "half-hour": {
      "a longer one": "nothing-short",
      "one of unknown length": "nothing-short",
      "one still arriving": "nothing-short",
      "one put away": "nothing-short",
      "a film put away": "nothing-short",
      "a finished one, put away": "nothing-short",
      none: "nothing-short",
    },
    hour: {
      "a longer one": "nothing-short",
      "one of unknown length": "nothing-short",
      "one still arriving": "nothing-short",
      "one put away": "nothing-short",
      "a film put away": "nothing-short",
      "a finished one, put away": "nothing-short",
      none: "nothing-short",
    },
    film: {
      "a longer one": "no-films",
      "one of unknown length": "no-films",
      "one still arriving": "no-films",
      "one put away": "no-films",
      "a film put away": "films-put-away",
      "a finished one, put away": "no-films",
      none: "no-films",
    },
  };

  it.each(
    CHOICES.flatMap((time) => (Object.keys(WHAT) as What[]).map((what) => ({ time, what }))),
  )("$time, with $what", ({ time, what }) => {
    const answer = ask({ ...WHAT[what], time });
    if (EXPECTED[time][what] === "pick") {
      expect(answer.pick).not.toBeNull();
      expect(answer.message).toBeNull();
    } else {
      expect(answer.pick).toBeNull();
      expect(answer.message).toBe(EXPECTED[time][what]);
    }
  });

  it("counts what is put away whatever the time choice, and only what still stands", () => {
    const over = {
      keepWatching: [show("a", lasting(90)), show("done", "finished"), show("x", "arriving")],
      beenAWhile: [show("b")],
      notStarted: [newShow("c")],
      films: [film("f"), film("seen", { standing: false })],
      putAway: new Set(["a", "done", "x", "b", "c", "f", "seen", "removed-since"]),
    };
    for (const time of CHOICES) expect(ask({ ...over, time }).putAwayCount, time).toBe(5);
    expect(ask({ ...over, putAway: new Set() }).putAwayCount).toBe(0);
  });
});

/**
 * Spec §5: the count holds only titles that would otherwise be on Tonight now, so one the
 * shelf has no room for is not in it. Each is judged as if it alone were brought back.
 */
describe("how many are put away", () => {
  /* f1 is the newest. */
  const films = Array.from({ length: 14 }, (_, n) => film(`f${n + 1}`, { addedAt: day(28 - n) }));
  const count = (over: Partial<PickInput>) => {
    const counts = CHOICES.map((time) => ask({ ...over, time }).putAwayCount);
    expect(new Set(counts).size, "the same under every time choice").toBe(1);
    return counts[0];
  };

  it("leaves out a film past the pick and the shelf's twelve", () => {
    expect(shown(ask({ films }))).not.toContain("f14");
    expect(count({ films, putAway: new Set(["f14"]) })).toBe(0);
  });

  it("counts the thirteenth newest only while the pick comes from the shelf", () => {
    const putAway = new Set(["f13"]);
    expect(count({ films, putAway })).toBe(1);
    expect(count({ films, putAway, keepWatching: [show("k")] })).toBe(0);
    expect(count({ films, putAway, beenAWhile: [show("o")] })).toBe(0);
    /* One still arriving is never the pick, so the shelf still gives it. */
    expect(count({ films, putAway, keepWatching: [show("new", "arriving")] })).toBe(1);
  });

  it("counts all fourteen when all are put away, with That's everything for tonight", () => {
    const putAway = new Set(films.map((one) => one.libraryEntryId));
    expect(count({ films, putAway })).toBe(14);
    expect(ask({ films, putAway })).toMatchObject({ pick: null, message: "all-put-away" });
  });

  it("counts every show in Keep watching and Been a while, which have no limit", () => {
    const keepWatching = [show("new", "arriving"), ...Array.from({ length: 13 }, (_, n) => show(`k${n}`))];
    const beenAWhile = Array.from({ length: 13 }, (_, n) => show(`o${n}`));
    const ids = [...keepWatching, ...beenAWhile].map((one) => one.libraryEntryId);
    for (const id of ids) {
      expect(count({ keepWatching, beenAWhile, films, putAway: new Set([id]) }), id).toBe(1);
    }
    expect(count({ keepWatching, beenAWhile, films, putAway: new Set(ids) })).toBe(27);
  });

  const LIBRARIES: Record<string, Partial<PickInput>> = {
    "a pick from the shelf": {},
    "one arriving": { keepWatching: [show("new", "arriving")] },
    "a pick from Keep watching": { keepWatching: [show("new", "arriving"), show("k1"), show("k2")] },
    "a pick from Been a while": { beenAWhile: [show("o1"), show("o2", lasting(90))] },
    "a show just started": { notStarted: [newShow("s0", { started: true })] },
  };

  it.each(Object.keys(LIBRARIES))(
    "counts a title if and only if bringing it back alone shows it: %s",
    (name) => {
      const library = {
        ...LIBRARIES[name],
        films: films.slice(0, 9),
        notStarted: [
          ...(LIBRARIES[name].notStarted ?? []),
          /* Among the films and after them, so that either kind is what falls off the end. */
          ...[27, 24, 21, 19, 18, 17].map((n) => newShow(`s${n}`, { addedAt: day(n), offer: lasting(n + 15) })),
        ],
      };
      const ids = [
        ...(library.keepWatching ?? []),
        ...(library.beenAWhile ?? []),
        ...library.notStarted,
        ...library.films,
      ].map((one) => one.libraryEntryId);

      const sets = [
        ids,
        ...ids.map((id) => [id]),
        ...ids.map((id) => ids.filter((other) => other !== id)),
        ...ids.flatMap((id, at) => ids.slice(at + 1).map((other) => [id, other])),
      ];
      const seen = { counted: 0, left: 0 };
      for (const set of sets) {
        const back = set.filter((id) =>
          shown(ask({ ...library, putAway: new Set(set.filter((other) => other !== id)) })).includes(id),
        );
        expect(count({ ...library, putAway: new Set(set) }), set.join()).toBe(back.length);
        seen.counted += back.length;
        seen.left += set.length - back.length;
      }
      /* Both happened, or the sweep has shown nothing. */
      expect(seen.counted).toBeGreaterThan(0);
      expect(seen.left).toBeGreaterThan(0);
    },
  );
});

/**
 * The caller keeps the last answer and hands it back. `held` is true while any hold is
 * open, as the screen will say it.
 */
describe("while anything is held, the last answer stands", () => {
  const before = {
    keepWatching: [show("card"), show("row", lasting(20)), show("third", lasting(20))],
    beenAWhile: [show("old")],
    films: [film("f")],
  };

  function screen(over: Partial<PickInput> = {}) {
    let data: PickInput = input({ ...before, ...over });
    const holds = new Set<string>();
    let answer = pickTonight(data, null);
    const apply = () => {
      answer = pickTonight({ ...data, held: holds.size > 0 }, answer);
      return answer;
    };
    return {
      first: answer,
      change(next: Partial<PickInput>) {
        data = { ...data, ...next };
        return apply();
      },
      hold(id: string) {
        holds.add(id);
        return apply();
      },
      end(id: string) {
        holds.delete(id);
        return apply();
      },
    };
  }

  /* The card's show finishes and the row's next episode is long. */
  const marked = {
    card: [show("card", "finished"), show("row", lasting(20)), show("third", lasting(20))],
    both: [show("card", "finished"), show("row", lasting(50)), show("third", lasting(20))],
  };

  it("holds one mark, then applies the rule", () => {
    const at = screen();
    expect(at.first.pick?.libraryEntryId).toBe("card");
    expect(at.hold("card")).toEqual(at.first);
    expect(at.change({ keepWatching: marked.card })).toEqual(at.first);
    expect(at.change({ time: "half-hour" })).toEqual(at.first);
    expect(at.change({ putAway: new Set(["third"]) })).toEqual(at.first);

    const after = at.end("card");
    expect(after.pick?.libraryEntryId).toBe("row");
    expect(after.keepWatching).toEqual([]);
    expect(after.putAwayCount).toBe(1);
    /* The setup happened: the rule would have answered differently while it was held. */
    expect(after).not.toEqual(at.first);
  });

  it.each([
    ["card", "row"],
    ["row", "card"],
  ])("holds two marks until both end, %s ending first", (early, late) => {
    const at = screen();
    expect(at.hold("card")).toEqual(at.first);
    expect(at.change({ keepWatching: marked.card })).toEqual(at.first);
    expect(at.change({ time: "hour" })).toEqual(at.first);
    expect(at.change({ putAway: new Set(["old"]) })).toEqual(at.first);
    /* The second mark, on the row. */
    expect(at.hold("row")).toEqual(at.first);
    expect(at.change({ keepWatching: marked.both })).toEqual(at.first);
    expect(at.change({ putAway: new Set() })).toEqual(at.first);
    expect(at.change({ time: "half-hour" })).toEqual(at.first);
    expect(at.end(early)).toEqual(at.first);

    const after = at.end(late);
    expect(after.pick?.libraryEntryId).toBe("third");
    expect(after).toEqual(pickTonight(input({ ...before, keepWatching: marked.both, time: "half-hour" }), null));
    expect(after).not.toEqual(at.first);
  });

  it("applies the rule when there is no last answer yet", () => {
    expect(ask({ ...before, held: true }).pick?.libraryEntryId).toBe("card");
  });
});

/* Real queues, marked through the real store: the length on offer moves with the mark. */

function episodeOf(n: number, runtimeMins: number | null): TonightEpisode {
  return {
    episodeId: `e${n}`,
    episodeName: `Episode ${n}`,
    seasonNo: 1,
    episodeNo: n,
    lastAiredInSeason: false,
    seasonAiring: false,
    lastOfShow: false,
    seasonReleased: 9,
    stillPath: null,
    runtimeMins,
  };
}

function entryWith(
  lengths: readonly (number | null)[],
  { own = lengths[0] ?? null, more = false }: { own?: number | null; more?: boolean } = {},
): TonightShow {
  const episodes = lengths.map((mins, index) => episodeOf(index + 1, mins));
  return {
    libraryEntryId: "a",
    titleId: "title-a",
    titleName: "A show",
    releaseYear: 2024,
    posterPath: null,
    episodeId: "e1",
    episodeName: "Episode 1",
    seasonNo: 1,
    episodeNo: 1,
    airDate: "2024-01-01",
    runtimeMins: own,
    stillPath: null,
    inProduction: true,
    posterColour: null,
    seasonWatched: 0,
    seasonReleased: 9,
    kind: "show",
    tmdbId: 1,
    backdropPath: null,
    queue: { episodes, more },
  };
}

function store() {
  const landed = async (): Promise<TitleWriteOutcome> => ({
    ok: true,
    state: "watching",
    stateReadAt: 1,
  });
  return createWatchMarks({
    writer: {
      record: landed,
      remove: landed,
      undo: landed,
      recordUpTo: landed,
      undoUpTo: landed,
      async setStopped() {
        throw new Error("Unexpected Stop or Pick up press");
      },
    },
    failures: createWriteFailureStore(),
    mintKey: () => "key",
  });
}

describe("the length on offer", () => {
  const read = (marks: ReturnType<typeof store>, entry: TonightShow) =>
    offerOf(entry, readUpNextMark(marks, entry.libraryEntryId, entry.queue));

  it("is the next episode's after a mark, so a longer one leaves Half an hour", async () => {
    const marks = store();
    const entry = entryWith([30, 50]);
    const offered = () => ({ keepWatching: [show("a", read(marks, entry))], time: "half-hour" as const });
    const first = ask(offered());
    expect(first.pick?.libraryEntryId).toBe("a");

    const write = markFromCard(marks, entry, entry.queue.episodes[0]);
    /* The hold: the store has moved on, and the screen has not. */
    expect(read(marks, entry)).toEqual({ runtimeMins: 50 });
    expect(ask({ ...offered(), held: true }, first)).toEqual(first);

    await write;
    marks.settle({ libraryEntryId: "a", episodeId: "e1" });
    expect(ask(offered(), first)).toMatchObject({ pick: null, message: "nothing-short" });

    await undoFromCard(marks, entry, entry.queue.episodes[0]);
    expect(ask(offered()).pick?.libraryEntryId).toBe("a");
  });

  it("is finished once the last episode is marked", async () => {
    const marks = store();
    const entry = entryWith([30]);
    expect(read(marks, entry)).toEqual({ runtimeMins: 30 });
    await markFromCard(marks, entry, entry.queue.episodes[0]);
    expect(read(marks, entry)).toBe("finished");
  });

  it("is unknown once the queue is used up with more to come", async () => {
    const marks = store();
    const entry = entryWith([30], { more: true });
    await markFromCard(marks, entry, entry.queue.episodes[0]);
    expect(read(marks, entry)).toEqual({ runtimeMins: null });
  });

  it("is the entry's own for a show with an empty queue, which keeps its place", () => {
    const entry = entryWith([], { own: 30 });
    const offer = read(store(), entry);
    expect(offer).toEqual({ runtimeMins: 30 });
    expect(ask({ keepWatching: [show("a", offer), show("b")], time: "half-hour" })).toMatchObject({
      pick: { libraryEntryId: "a", kind: "show" },
      keepWatching: ["b"],
    });
  });

  it("is null where the episode's own length is, whatever the entry's", async () => {
    const marks = store();
    const entry = entryWith([30, null]);
    await markFromCard(marks, entry, entry.queue.episodes[0]);
    expect(read(marks, entry)).toEqual({ runtimeMins: null });
  });
});

/**
 * A show not started, marked before the server's render has moved it into *Keep watching*:
 * it is the most recently watched one, so it is already where that render will put it.
 */
describe("a show not started, once marked", () => {
  const notStarted = (started: boolean) => [
    newShow("newer", { addedAt: day(9) }),
    newShow("marked", { addedAt: day(1), started, offer: lasting(started ? 50 : 30) }),
  ];

  it("leads Keep watching, behind only what is arriving", () => {
    const before = ask({ notStarted: notStarted(false), keepWatching: [show("k")] });
    expect(shown(before)).toEqual(["k", "newer", "marked"]);

    const after = ask(
      { notStarted: notStarted(true), keepWatching: [show("new", "arriving"), show("k")] },
      before,
    );
    expect(after.pick).toEqual({ libraryEntryId: "marked", kind: "show" });
    expect(after.keepWatching).toEqual(["new", "k"]);
    expect(after.startSomethingNew).toEqual(["newer"]);
  });

  /* Coming back to the screen while the save is still on its way: no last answer. */
  it("is still on the screen with no last answer", () => {
    expect(ask({ notStarted: [notStarted(true)[1]] }).pick).toEqual({
      libraryEntryId: "marked",
      kind: "show",
    });
  });

  it("is held to the time choice and to what is put away, as any show watching is", () => {
    expect(ask({ notStarted: notStarted(true), time: "half-hour" }).pick?.libraryEntryId).toBe(
      "newer",
    );
    const put = ask({ notStarted: notStarted(true), putAway: new Set(["marked"]) });
    expect(shown(put)).toEqual(["newer"]);
    expect(put.putAwayCount).toBe(1);
  });
});
