import { describe, expect, it } from "vitest";

import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { createWatchMarks, inTurn, type WatchMarks, type WatchWriter } from "@/app/(signed-in)/library/watch-marks";
import {
  endHolds,
  filmSubject,
  heldMarks,
  showsOf,
  tonightScreen,
  type TonightData,
} from "@/app/(signed-in)/up-next/tonight-screen";
import type { TonightAnswer } from "@/app/(signed-in)/up-next/tonight-pick";
import { markFromCard, readUpNextMark, undoFromCard } from "@/app/(signed-in)/up-next/up-next-mark";
import type { TonightFilm, TonightNotStartedShow } from "@/db/access";
import { createWriteFailureStore } from "@/errors/write-failure";
import * as fake from "./support/fake-watch-server";

/**
 * What Tonight draws — issue #766, spec #722 §1, §2 and §6, over the real marks store and a
 * small server of the test's own. *Nothing changes place while any mark is held* is the
 * rule most of it is about.
 *
 * `TONIGHT_SEED=<n>` runs that seed alone. A failure prints its presses.
 */

// ── A server that keeps what was watched, and reads Tonight from it ──────────────────

/** How many the fake's *Keep watching* holds, standing in for the read's twelve. */
const RECENT = 3;

interface Kept {
  readonly id: string;
  /** A film has none. */
  readonly episodes: number;
  /** Watched so far, from the first. A film's is 0 or 1. */
  watched: number;
  /** When it was last watched: higher is later. */
  at: number;
}

function library(shape: readonly [string, number, number, number][]) {
  const titles = shape.map(([id, episodes, watched, at]) => ({ id, episodes, watched, at }));
  const server = fake.createServer();
  const episodeAt = (id: string, number: number) => `${id}-e${number}`;
  for (const { id, watched, at } of titles) {
    for (let number = 1; number <= watched; number += 1) {
      const episodeId = episodeAt(id, number);
      server.rows.push({ libraryEntryId: id, episodeId, source: "import", sourceKey: episodeId, watchedAt: at });
    }
  }

  function current(title: Kept): Kept {
    const watches = server.rows.filter((row) => row.libraryEntryId === title.id);
    return {
      ...title,
      watched: Math.max(0, ...watches.map((row) =>
        row.episodeId === null ? 1 : Number(row.episodeId.split("-e")[1]))),
      /* With no watch it is the shape's own, which is when a show not started was added. */
      at: watches.length === 0 ? title.at : Math.max(...watches.map((row) => row.watchedAt ?? 0)),
    };
  }

  function show(title: Kept): TonightNotStartedShow {
    const episode = (n: number) => ({
      episodeId: `${title.id}-e${n}`,
      episodeName: `Episode ${n}`,
      seasonNo: 1,
      episodeNo: n,
      lastAiredInSeason: n === title.episodes,
      seasonAiring: false,
      lastOfShow: n === title.episodes,
      seasonReleased: title.episodes,
      stillPath: null,
      runtimeMins: 40,
    });
    const queued = Array.from({ length: title.episodes - title.watched }, (_, i) =>
      episode(title.watched + 1 + i),
    );
    return {
      kind: "show",
      tmdbId: 1,
      backdropPath: null,
      addedAt: `2026-01-01T00:00:${String(title.at % 60).padStart(2, "0")}.000Z`,
      libraryEntryId: title.id,
      titleId: title.id,
      titleName: title.id,
      releaseYear: 2024,
      posterPath: null,
      episodeId: queued[0].episodeId,
      episodeName: queued[0].episodeName,
      seasonNo: 1,
      episodeNo: queued[0].episodeNo,
      airDate: "2024-01-01",
      runtimeMins: 40,
      stillPath: null,
      inProduction: false,
      posterColour: null,
      seasonWatched: title.watched,
      seasonReleased: title.episodes,
      queue: { episodes: queued.slice(0, 4), more: queued.length > 4 },
    };
  }

  function read(): TonightData {
    const entries = titles.map(current);
    const shows = entries.filter((t) => t.episodes > 0 && t.watched < t.episodes);
    const watching = shows.filter((t) => t.watched > 0).sort((a, b) => b.at - a.at);
    const films: TonightFilm[] = entries
      .filter((t) => t.episodes === 0 && t.watched === 0)
      .map((t) => ({
        kind: "film",
        tmdbId: 1,
        backdropPath: null,
        addedAt: "2026-01-01T00:00:00.000Z",
        libraryEntryId: t.id,
        titleId: t.id,
        titleName: t.id,
        releaseYear: 2024,
        posterPath: null,
        posterColour: null,
        runtimeMins: 100,
      }));
    return {
      ongoing: watching.slice(0, RECENT).map(show),
      oldFriends: watching.slice(RECENT).map(show),
      notStarted: shows.filter((t) => t.watched === 0).map(show),
      films,
    };
  }

  return {
    read,
    record({ libraryEntryId, episodeId, sourceKey, onlyIfUnwatched }: Parameters<WatchWriter["record"]>[0]) {
      fake.recordWatch(server, libraryEntryId, episodeId, sourceKey, onlyIfUnwatched);
      return fake.episodeReading(server, libraryEntryId, episodeId);
    },
    undo({ libraryEntryId, episodeId, target }: Parameters<WatchWriter["undo"]>[0]) {
      fake.undoWatch(server, libraryEntryId, episodeId, target);
      return fake.episodeReading(server, libraryEntryId, episodeId);
    },
  };
}

/** A marks store over that server, whose writes wait until the test answers them. */
function harness(server: ReturnType<typeof library>) {
  const sent: { id: string; answer(landed: boolean): void }[] = [];
  const request = <Params extends { libraryEntryId: string }>(
    params: Params,
    apply: (params: Params) => ReturnType<typeof fake.episodeReading>,
  ) =>
    new Promise<TitleWriteOutcome>((resolve) => {
      sent.push({
        id: params.libraryEntryId,
        answer(landed) {
          if (!landed) return resolve({ ok: false, reference: "lost" });
          resolve({ ok: true, state: "watching", stateReadAt: 1, episodeWatches: [apply(params)] });
        },
      });
    });
  const never = () => {
    throw new Error("Tonight makes no such write");
  };
  const marks = createWatchMarks({
    writer: inTurn({
      record: (params) => request(params, server.record),
      undo: (params) => request(params, server.undo),
      remove: never,
      recordUpTo: never,
      undoUpTo: never,
      setStopped: never,
    }),
    failures: createWriteFailureStore(),
  });
  return { marks, sent };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** The page: the last render's data and the screen drawn from it. */
function page(server: ReturnType<typeof library>) {
  const { marks, sent } = harness(server);
  let data = server.read();
  /* Been a while, open unless a test folds it, so that every row is drawn. */
  let open = true;
  let screen = tonightScreen(data, marks, null, open);
  const draw = () => (screen = tonightScreen(data, marks, screen, open));
  const entry = (id: string) => showsOf(data).get(id);

  return {
    marks,
    sent,
    get screen() {
      return screen;
    },
    get data() {
      return data;
    },
    draw,
    get open() {
      return open;
    },
    /** The heading of *Been a while*: closing it ends its rows' holds, then folds them. */
    fold() {
      endHolds(data, marks, screen.beenAWhile);
      open = false;
      draw();
    },
    unfold() {
      open = true;
      draw();
    },
    /** The tick of a card or row. */
    async mark(id: string) {
      const show = entry(id);
      if (show === undefined) {
        void marks.mark(filmSubject(id), { title: id });
      } else {
        void markFromCard(marks, show, readUpNextMark(marks, id, show.queue).episode!);
      }
      draw();
      await tick();
      draw();
    },
    async undo(id: string) {
      const show = entry(id);
      if (show === undefined) void marks.undo(filmSubject(id), { title: id });
      else void undoFromCard(marks, show, readUpNextMark(marks, id, show.queue).marked!);
      draw();
      await tick();
      draw();
    },
    /** The hold's 1200 ms are up. */
    endHold(id: string) {
      const show = entry(id);
      if (show === undefined) marks.settle(filmSubject(id));
      else marks.settle({ libraryEntryId: id, episodeId: readUpNextMark(marks, id, show.queue).marked!.episodeId });
      draw();
    },
    async answer(at: number, landed = true) {
      sent.splice(at, 1)[0].answer(landed);
      await tick();
      await tick();
      draw();
    },
    /** The server's render is taken up, as `HoldOver` allows. */
    land() {
      data = server.read();
      draw();
    },
  };
}

type Page = ReturnType<typeof page>;

function markingOn(marks: WatchMarks, data: TonightData): string[] {
  const shows = [...showsOf(data)]
    .filter(([id, show]) => readUpNextMark(marks, id, show.queue).phase === "marking")
    .map(([id]) => id);
  const films = data.films
    .map((film) => film.libraryEntryId)
    .filter((id) => {
      const view = marks.read(filmSubject(id));
      return view?.watched && view.phase === "marking";
    });
  return [...shows, ...films];
}

/** Everything that says where something is. */
const places = (screen: TonightAnswer) => ({
  pick: screen.pick?.libraryEntryId,
  keepWatching: screen.keepWatching,
  beenAWhile: screen.beenAWhile,
  shelf: screen.startSomethingNew,
});

// ── The rules ────────────────────────────────────────────────────────────────────────

/** `done` leads, two more follow, `old` is past them; a new show and a film wait. */
const SHAPE: [string, number, number, number][] = [
  ["done", 2, 1, 40],
  ["mid", 4, 1, 30],
  ["last", 2, 1, 20],
  ["old", 4, 1, 10],
  ["new", 3, 0, 5],
  ["film", 0, 0, 0],
];

describe("what is where", () => {
  it("leads with the first of Keep watching, lists the rest, and the pick nowhere", () => {
    expect(places(page(library(SHAPE)).screen)).toEqual({
      pick: "done",
      keepWatching: ["mid", "last"],
      beenAWhile: ["old"],
      shelf: ["new", "film"],
    });
  });

  it("features a film when nothing else stands, and leaves it off the shelf", () => {
    const films = page(library([["film", 0, 0, 0], ["other", 0, 0, 0]]));

    expect(films.screen.pick).toEqual({ libraryEntryId: "film", kind: "film" });
    expect(films.screen.startSomethingNew).toEqual(["other"]);
  });

  it("raises the first show not started as soon as the last show is finished", async () => {
    const app = page(library([["done", 2, 1, 40], ["new", 3, 0, 5]]));

    await app.mark("done");
    expect(app.screen.pick?.libraryEntryId).toBe("done");
    app.endHold("done");

    expect(app.screen.pick).toEqual({ libraryEntryId: "new", kind: "show-not-started" });
    expect(app.screen.startSomethingNew).toEqual([]);
  });

  it("leads with a show marked in a row once the render is taken up", async () => {
    const app = page(library(SHAPE));

    await app.mark("old");
    await app.answer(0);
    app.endHold("old");
    expect(app.screen.pick?.libraryEntryId).toBe("done");
    app.land();

    expect(app.screen.pick?.libraryEntryId).toBe("old");
  });

  it("keeps the card of a show just finished while another mark is held", async () => {
    const app = page(library(SHAPE));

    await app.mark("done");
    await app.mark("mid");
    app.endHold("done");

    expect(app.screen.pick?.libraryEntryId).toBe("done");
    expect(heldMarks(app.data, app.marks, app.screen, true)).toBe(1);
  });

  it("is not frozen by a mark on a film on the shelf, which has no tick to end it", async () => {
    const app = page(library([["done", 2, 1, 40], ["film", 0, 0, 0]]));
    expect(app.screen.startSomethingNew).toEqual(["film"]);

    /* Marked somewhere else, its title's page say, and never settled. */
    void app.marks.mark(filmSubject("film"), { title: "film" });
    app.draw();
    expect(markingOn(app.marks, app.data)).toEqual(["film"]);

    expect(heldMarks(app.data, app.marks, app.screen, true)).toBe(0);
    await app.mark("done");
    app.endHold("done");
    expect(app.screen.pick?.libraryEntryId).toBe("film");
  });

  it("draws the show it mounts in the middle of a hold on, so the hold can end", async () => {
    const app = page(library(SHAPE));
    await app.mark("done");

    const mounted = tonightScreen(app.data, app.marks, null, false);

    expect(mounted.pick?.libraryEntryId).toBe("done");
    expect(heldMarks(app.data, app.marks, mounted, false)).toBe(1);
  });
});

/* A title page names the watches it reads. Tonight seeds every episode and film it lists as
   unwatched, with no names (`use-tonight-screen.ts`, `up-next-mark.ts`, `film-mark.ts`). */
describe("Tonight after a title page showed a watch since taken back elsewhere", () => {
  function titlePage(marks: WatchMarks, libraryEntryId: string, episodeId: string | null) {
    marks.subscribe(
      { libraryEntryId, episodeId },
      { watched: true, watches: 1, phase: "settled", pending: false, watchTargets: ["id:taken-back"] },
      () => {},
    )();
  }
  function tonight(marks: WatchMarks, libraryEntryId: string, episodeId: string | null) {
    marks.subscribe(
      { libraryEntryId, episodeId },
      { watched: false, watches: 0, phase: "unwatched", pending: false },
      () => {},
    );
  }

  it("offers that episode again, and not the one after it", () => {
    const app = page(library(SHAPE));
    const { queue } = showsOf(app.data).get("mid")!;
    titlePage(app.marks, "mid", "mid-e2");
    expect(readUpNextMark(app.marks, "mid", queue).episode?.episodeId).toBe("mid-e3");

    for (const { episodeId } of queue.episodes) tonight(app.marks, "mid", episodeId);

    expect(readUpNextMark(app.marks, "mid", queue).episode?.episodeId).toBe("mid-e2");
  });

  it("lists that film again", () => {
    const app = page(library(SHAPE));
    titlePage(app.marks, "film", null);
    app.draw();
    expect(app.screen.startSomethingNew).toEqual(["new"]);

    tonight(app.marks, "film", null);
    app.draw();

    expect(app.screen.startSomethingNew).toEqual(["new", "film"]);
  });
});

describe("a film marked from the card", () => {
  const TWO: [string, number, number, number][] = [["film", 0, 0, 0], ["other", 0, 0, 0]];

  it("stays through its hold, and leaves when the hold ends, answered or not", async () => {
    const app = page(library(TWO));
    await app.mark("film");
    expect(app.screen.pick?.libraryEntryId).toBe("film");

    app.endHold("film");
    expect(app.sent).toHaveLength(1);
    expect(app.screen.pick?.libraryEntryId).toBe("other");

    await app.answer(0);
    app.land();
    expect(app.screen.pick?.libraryEntryId).toBe("other");
  });

  for (const when of ["during its hold", "after its hold"]) {
    it(`is the pick again when the save is lost ${when}`, async () => {
      const app = page(library(TWO));
      await app.mark("film");
      if (when === "after its hold") app.endHold("film");

      await app.answer(0, false);

      expect(app.screen.pick?.libraryEntryId).toBe("film");
      expect(app.screen.startSomethingNew).toEqual(["other"]);
      expect(heldMarks(app.data, app.marks, app.screen, true)).toBe(0);
    });
  }

  it("is drawn by a screen that mounts in the middle of its hold", async () => {
    const app = page(library(TWO));
    await app.mark("film");

    const mounted = tonightScreen(app.data, app.marks, null, true);

    expect(mounted.pick?.libraryEntryId).toBe("film");
    expect(heldMarks(app.data, app.marks, mounted, true)).toBe(1);
  });
});

describe("two holds that overlap", () => {
  const BEFORE = places(page(library(SHAPE)).screen);
  /** `done` finished and `last` finished, both on the card and a row. */
  const AFTER = {
    pick: "mid",
    keepWatching: [],
    beenAWhile: ["old"],
    shelf: ["new", "film"],
  };

  for (const [first, second] of [
    ["done", "last"],
    ["last", "done"],
  ]) {
    it(`move nothing until the last ends: ${first}'s, then ${second}'s`, async () => {
      const app = page(library(SHAPE));
      await app.mark("done");
      await app.mark("last");
      expect(places(app.screen)).toEqual(BEFORE);

      app.endHold(first);
      expect(places(app.screen)).toEqual(BEFORE);
      app.endHold(second);

      expect(places(app.screen)).toEqual(AFTER);
    });

    it(`move nothing when ${first}'s is lost and ${second}'s still on`, async () => {
      const app = page(library(SHAPE));
      await app.mark("done");
      await app.mark("last");

      await app.answer(app.sent.findIndex((one) => one.id === first), false);
      expect(places(app.screen)).toEqual(BEFORE);
      app.endHold(second);

      // The lost one stands where it was; the other has gone.
      const shown = [app.screen.pick?.libraryEntryId, ...app.screen.keepWatching];
      expect(shown).toContain(first);
      expect(shown).not.toContain(second);
    });
  }
});

/* A row of a closed *Been a while* isn't drawn, so nothing would end its hold (#778). */
describe("a closed Been a while", () => {
  /** `old` has one episode left, so a mark finishes it. */
  const LAST: [string, number, number, number][] = [
    ["done", 4, 1, 40],
    ["mid", 4, 1, 30],
    ["last", 2, 1, 20],
    ["old", 2, 1, 10],
  ];
  const watchedEpisodes = (app: Page, id: string) =>
    showsOf(app.data)
      .get(id)!
      .queue.episodes.filter(({ episodeId }) => app.marks.read({ libraryEntryId: id, episodeId })?.watched)
      .map(({ episodeId }) => episodeId);

  it("never counts a folded row as held, whatever the store says", async () => {
    const app = page(library(SHAPE));
    await app.mark("old");

    expect(markingOn(app.marks, app.data)).toEqual(["old"]);
    expect(heldMarks(app.data, app.marks, app.screen, true)).toBe(1);
    expect(heldMarks(app.data, app.marks, app.screen, false)).toBe(0);
  });

  it("ends the holds of the rows it folds, and loses no mark", async () => {
    const app = page(library(SHAPE));
    await app.mark("old");
    expect(markingOn(app.marks, app.data)).toEqual(["old"]);

    app.fold();

    expect(markingOn(app.marks, app.data)).toEqual([]);
    expect(watchedEpisodes(app, "old")).toEqual(["old-e2"]);
    expect(app.sent).toHaveLength(1);
    await app.answer(0);
    app.land();
    expect(app.screen.pick?.libraryEntryId).toBe("old");
  });

  it("leaves a hold on the card alone", async () => {
    const app = page(library(SHAPE));
    await app.mark("done");

    app.fold();

    expect(markingOn(app.marks, app.data)).toEqual(["done"]);
    expect(app.screen.pick?.libraryEntryId).toBe("done");
  });

  it("moves at once when only a folded row was holding", async () => {
    const app = page(library(SHAPE));
    await app.mark("done");
    await app.mark("old");
    app.endHold("done");
    expect(app.screen.pick?.libraryEntryId).toBe("done");

    app.fold();

    expect(app.screen.pick?.libraryEntryId).toBe("mid");
  });

  it("puts a show back when its save is lost, and freezes nothing on a retry", async () => {
    const app = page(library(LAST));
    await app.mark("old");
    app.fold();
    expect(app.screen.beenAWhile).toEqual([]);

    await app.answer(0, false);

    expect(app.screen.beenAWhile).toEqual(["old"]);
    expect(watchedEpisodes(app, "old")).toEqual([]);

    /* The alert's *Try again*: the same mark, with the row still folded. */
    await app.mark("old");
    expect(markingOn(app.marks, app.data)).toEqual(["old"]);
    expect(heldMarks(app.data, app.marks, app.screen, false)).toBe(0);
    await app.mark("done");
    app.endHold("done");
    expect(places(app.screen).pick).toBe("done");
    endHolds(app.data, app.marks, ["old"]);
    app.draw();
    expect(app.screen.beenAWhile).toEqual([]);
  });

  it("is rid of its last row once that row is finished and folded", async () => {
    const app = page(library(LAST));
    await app.mark("old");
    expect(app.screen.beenAWhile).toEqual(["old"]);

    app.fold();

    expect(app.screen.beenAWhile).toEqual([]);
  });

  it("keeps an unmarked row as it was when it is folded and unfolded", async () => {
    const app = page(library(SHAPE));
    const before = places(app.screen);

    app.fold();
    app.unfold();

    expect(places(app.screen)).toEqual(before);
    expect(app.sent).toEqual([]);
  });
});

// ── Pressed at random ────────────────────────────────────────────────────────────────

const SEEDS = 300;
const STEPS = 60;

/** The same numbers for the same seed on every machine. */
function drawFrom(seed: number) {
  let next = Math.imul(seed, 2654435761) >>> 0;
  return (count: number) => {
    next = (Math.imul(next, 1664525) + 1013904223) >>> 0;
    return Math.floor((next / 2 ** 32) * count);
  };
}

const RANDOM: [string, number, number, number][] = [
  ...SHAPE,
  ["long", 7, 1, 50],
  ["older", 2, 1, 2],
  ["newer", 1, 0, 3],
  ["other", 0, 0, 0],
];

async function run(seed: number, seen: Set<string>): Promise<void> {
  const draw = drawFrom(seed);
  const server = library(RANDOM);
  const app = page(server);
  const log: string[] = [];
  const note = (step: string) => log.push(step);
  const why = () => `seed ${seed}: ${log.join(", ")}`;

  /** The card and the rows, which have ticks. A closed *Been a while* draws none. */
  const ticked = (screen: TonightAnswer) =>
    [screen.pick?.libraryEntryId, ...screen.keepWatching, ...(app.open ? screen.beenAWhile : [])].filter(
      (id): id is string => id !== undefined,
    );
  const drawn = (screen: TonightAnswer) => [
    screen.pick?.libraryEntryId,
    ...screen.keepWatching,
    ...screen.beenAWhile,
    ...screen.startSomethingNew,
  ].filter((id) => id !== undefined);
  const holding = () => markingOn(app.marks, app.data);
  /** A title whose tick is there to press: drawn, not held, not spent, not saving. */
  const pressable = (current: Page) =>
    ticked(current.screen).filter((id) => {
      const show = showsOf(current.data).get(id);
      if (show === undefined) {
        if (!current.data.films.some((film) => film.libraryEntryId === id)) return false;
        const view = current.marks.read(filmSubject(id));
        return view === null || (!view.watched && !view.pending);
      }
      const reading = readUpNextMark(current.marks, id, show.queue);
      return reading.phase !== "marking" && reading.episode !== null && !reading.pending;
    });

  const step = async (kind: number) => {
    const before = app.screen;
    const held = holding();
    if (kind === 0) {
      const ids = pressable(app);
      if (ids.length === 0) return;
      const id = ids[draw(ids.length)];
      note(`mark ${id}`);
      if (held.length > 0) seen.add("overlap");
      await app.mark(id);
    } else if (kind === 1) {
      if (held.length === 0) return;
      const id = held[draw(held.length)];
      note(`undo ${id}`);
      await app.undo(id);
    } else if (kind === 2) {
      if (held.length === 0) return;
      const id = held[draw(held.length)];
      note(`end ${id}`);
      app.endHold(id);
    } else if (kind === 3) {
      if (app.sent.length === 0) return;
      const at = draw(app.sent.length);
      const landed = draw(4) > 0;
      note(`${landed ? "answer" : "lose"} ${app.sent[at].id}`);
      if (!landed && held.length > 1) seen.add("lost under two holds");
      await app.answer(at, landed);
    } else if (kind === 4) {
      note(app.open ? "fold" : "unfold");
      if (app.open && held.some((id) => app.screen.beenAWhile.includes(id))) seen.add("folded a hold");
      if (app.open) app.fold();
      else app.unfold();
    } else if (holding().length === 0 && app.sent.length === 0) {
      note("land");
      app.land();
    }

    /* While a hold is on, everything stays where it was. A lost save can put back an older
       mark still in its hold while nothing was held: that one starts here. */
    if (holding().length > 0 && (held.length > 0 || kind === 0)) {
      expect(places(app.screen), why()).toEqual(places(before));
    }
    /* Nothing is held that nothing draws, or the screen would never move again. */
    expect(heldMarks(app.data, app.marks, app.screen, app.open), why()).toBe(holding().length);
    expect(new Set(drawn(app.screen)).size, why()).toBe(drawn(app.screen).length);
  };

  for (let at = 0; at < STEPS; at += 1) await step(draw(6));

  while (holding().length > 0 || app.sent.length > 0) {
    await step(app.sent.length > 0 ? 3 : 2);
  }
  app.land();

  expect(places(app.screen), why()).toEqual(places(page(server).screen));
}

describe("Tonight pressed at random", () => {
  const only = process.env.TONIGHT_SEED;
  const seeds =
    only === undefined ? Array.from({ length: SEEDS }, (_, i) => i + 1) : [Number(only)];

  it("moves nothing under a hold, and ends as a reload shows", async () => {
    const seen = new Set<string>();
    for (const seed of seeds) await run(seed, seen);

    if (only === undefined) {
      expect([...seen].sort()).toEqual(["folded a hold", "lost under two holds", "overlap"]);
    }
  }, 120_000); // A limit that only stops a hang.
});
