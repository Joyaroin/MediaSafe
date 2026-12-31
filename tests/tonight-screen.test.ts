import { describe, expect, it } from "vitest";

import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";
import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { createWatchMarks, inTurn, type WatchMarks, type WatchWriter } from "@/app/(signed-in)/library/watch-marks";
import {
  cardHolds,
  endHolds,
  endUndrawnHolds,
  filmSubject,
  heldMarks,
  showsOf,
  tonightScreen,
  tossesPick,
  type TonightData,
} from "@/app/(signed-in)/up-next/tonight-screen";
import { changePutAway, readPutAway, writePutAway } from "@/app/(signed-in)/up-next/put-away-cookie";
import { dismissPutAwayUndo, offerPutAwayUndo } from "@/app/(signed-in)/up-next/put-away-message";
import { createPutAwayStore } from "@/app/(signed-in)/up-next/put-away-store";
import { createAsking } from "@/app/(signed-in)/up-next/where-to-watch-asking";
import { markFilmFromCard } from "@/app/(signed-in)/up-next/film-mark";
import {
  offerOf,
  showFits,
  TIME_CHOICE_NAMES,
  type TimeChoice,
  type TonightAnswer,
} from "@/app/(signed-in)/up-next/tonight-pick";
import {
  markFromCard,
  queuedEpisodeFullName,
  readUpNextMark,
} from "@/app/(signed-in)/up-next/up-next-mark";
import type { TonightFilm, TonightNotStartedShow } from "@/db/access";
import {
  keepBeenAWhile,
  keepTimeChoice,
  rememberedBeenAWhile,
  rememberedTimeChoice,
  startUpNextOver,
} from "@/app/restoration-memory";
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

function library(
  shape: readonly [string, number, number, number][],
  lengthOf: (id: string, episode: number) => number | null = () => 40,
) {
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
      runtimeMins: lengthOf(title.id, n),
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
      runtimeMins: lengthOf(title.id, title.watched + 1),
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
    /** The keys of the watches kept for an episode or a film. */
    watches: (libraryEntryId: string, episodeId: string | null) =>
      server.rows
        .filter((row) => row.libraryEntryId === libraryEntryId && row.episodeId === episodeId)
        .map((row) => row.sourceKey),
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
  const sent: { id: string; saves: string | null; answer(landed: boolean): void }[] = [];
  const request = <Params extends { libraryEntryId: string; episodeId: string | null }>(
    op: "record" | "undo",
    params: Params,
    apply: (params: Params) => ReturnType<typeof fake.episodeReading>,
  ) =>
    new Promise<TitleWriteOutcome>((resolve) => {
      sent.push({
        id: params.libraryEntryId,
        /* The watch this would save: at most one request for it is out at a time. */
        saves: op === "record" ? `${params.libraryEntryId} ${params.episodeId}` : null,
        answer(landed) {
          if (!landed) return resolve({ ok: false, reference: "lost" });
          resolve({ ok: true, state: "watching", stateReadAt: 1, episodeWatches: [apply(params)] });
        },
      });
    });
  const never = () => {
    throw new Error("Tonight makes no such write");
  };
  const failures = createWriteFailureStore();
  const marks = createWatchMarks({
    writer: inTurn({
      record: (params) => request("record", params, server.record),
      undo: (params) => request("undo", params, server.undo),
      remove: never,
      recordUpTo: never,
      undoUpTo: never,
      setStopped: never,
    }),
    failures,
  });
  return { marks, sent, failures };
}

/* A turn of the event loop, after every promise that can settle has: no clock in it. */
const tick = () => new Promise((resolve) => setImmediate(resolve));

/** The cookie holds ids of the database's shape, and the titles here are named. */
const entryIds = new Map<string, string>();
const titleNames = new Map<string, string>();
function entryIdOf(title: string): string {
  const known = entryIds.get(title);
  if (known !== undefined) return known;
  const id = `fa15b0a0-0000-4000-8000-${String(entryIds.size).padStart(12, "0")}`;
  entryIds.set(title, id);
  titleNames.set(id, title);
  return id;
}

/** What is put away, in the app's own store, over one browser's cookie. With `refuses`, that
 *  browser takes no cookie. */
function putAwayIn(titles: Iterable<string>, refuses: boolean) {
  const now = new Date("2026-12-31T02:00:00Z");
  const zone = "America/Toronto";
  const initial = [...titles].reduce(
    (entries, title) => changePutAway(entries, { add: entryIdOf(title) }, now, zone),
    readPutAway(null, now),
  );
  const cookieOf = (entries: typeof initial) => writePutAway(entries, now, false).split(";")[0]!;
  let cookie = cookieOf(initial);
  const store = createPutAwayStore({
    now: () => now,
    zone: () => zone,
    secure: () => false,
    readCookies: () => cookie,
    writeCookie: (next) => {
      if (!refuses) cookie = next.split(";")[0]!;
    },
  });
  const named = (entries: typeof initial) => new Set(entries.map(({ id }) => titleNames.get(id)!));
  /** Tonight is opened: the server draws from the cookie, then the page reads it. */
  const open = () => store.open(readPutAway(cookie, now));
  open();
  return {
    open,
    add: (title: string) => store.edit({ add: entryIdOf(title) }),
    remove: (gone: readonly string[]) => store.edit({ remove: gone.map(entryIdOf) }),
    get titles(): ReadonlySet<string> {
      return named([...store.get()!]);
    },
    /** What a reload would draw. */
    get saved(): ReadonlySet<string> {
      return named(readPutAway(cookie, now));
    },
  };
}

/** The page: the last render's data and the screen drawn from it. */
function page(
  server: ReturnType<typeof library>,
  initialPutAway: Iterable<string> = [],
  refusesCookies = false,
) {
  const { marks, sent, failures } = harness(server);
  /* A load, so nothing is remembered from the page before. */
  startUpNextOver();
  let data = server.read();
  /* Been a while, open unless a test folds it, so that every row is drawn. */
  let open = true;
  let time: TimeChoice = "any";
  const away = putAwayIn(initialPutAway, refusesCookies);
  let screen = tonightScreen(data, marks, null, open, time, away.titles);
  /* What `use-tonight-screen.ts` keeps: how many holds were on, whether the card had one, and
     whether the last hold's end tossed it. */
  let held = 0;
  let cardHeld = false;
  let tossed: string | null = null;
  const look = () => {
    const now = heldMarks(data, marks, screen, open);
    const pick = screen.pick?.libraryEntryId;
    if (now > 0 && pick !== undefined && cardHolds(data, marks, pick)) cardHeld = true;
    if (held > 0 && now === 0 && pick !== undefined && tossesPick(data, marks, pick, cardHeld, time)) {
      tossed = pick;
    }
    if (now === 0) cardHeld = false;
    held = now;
  };
  const effect = () => {
    endUndrawnHolds(data, marks, screen, open);
    screen = tonightScreen(data, marks, screen, open, time, away.titles);
    held = heldMarks(data, marks, screen, open);
  };
  const draw = () => {
    look();
    screen = tonightScreen(data, marks, screen, open, time, away.titles);
    /* The hook's effect. Under *Any length* a test calls `effect` itself where it needs it. */
    if (screen.time !== "any") effect();
    held = heldMarks(data, marks, screen, open);
    return screen;
  };
  const entry = (id: string) => showsOf(data).get(id);

  return {
    marks,
    sent,
    failures,
    get putAway() {
      return away.titles;
    },
    get savedPutAway() {
      return away.saved;
    },
    notTonight(id: string) {
      away.add(id);
      offerPutAwayUndo(id, () => away.remove([id]));
      draw();
    },
    bringBack() {
      const here = new Set([...data.ongoing, ...data.oldFriends, ...data.notStarted, ...data.films]
        .map(({ libraryEntryId }) => libraryEntryId));
      dismissPutAwayUndo();
      away.remove([...away.titles].filter((id) => here.has(id)));
      draw();
    },
    get screen() {
      return screen;
    },
    get data() {
      return data;
    },
    draw,
    effect,
    get open() {
      return open;
    },
    get time() {
      return time;
    },
    /** A press of one of *How long have you got?*'s four. */
    choose(next: TimeChoice) {
      time = next;
      keepTimeChoice(next);
      draw();
    },
    /** The title whose card was tossed since this was last asked, or `null`. */
    takeTossed() {
      const was = tossed;
      tossed = null;
      return was;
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
        void markFilmFromCard(marks, data.films.find((film) => film.libraryEntryId === id)!);
      } else {
        void markFromCard(marks, show, readUpNextMark(marks, id, show.queue).episode!);
      }
      draw();
      await tick();
      draw();
    },
    /** The message's *Undo*, as `action-toast-toasts.tsx` presses it. */
    async pressUndo() {
      const { offer } = actionToasts.get();
      expect(offer).not.toBeNull();
      expect(offer?.canRun?.() ?? true).toBe(true);
      expect(actionToasts.dismiss(offer!.id)).toBe(true);
      offer!.undo();
      draw();
      await tick();
      draw();
    },
    /** Away to another screen and back: a new render, and a screen with nothing before it. All
     *  it knows of the last one is what the app keeps outside the screen. */
    comeBack() {
      keepBeenAWhile(open);
      data = server.read();
      held = 0;
      cardHeld = false;
      open = rememberedBeenAWhile();
      time = rememberedTimeChoice();
      away.open();
      screen = tonightScreen(data, marks, null, open, time, away.titles);
      endUndrawnHolds(data, marks, screen, open);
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

/** The card and the rows, which have ticks. A closed *Been a while* draws none. */
const ticked = (app: Page) =>
  [
    app.screen.pick?.libraryEntryId,
    ...app.screen.keepWatching,
    ...(app.open ? app.screen.beenAWhile : []),
  ].filter((id): id is string => id !== undefined);

/** A title whose tick is there to press: drawn, not held, not spent, not saving. */
const pressable = (app: Page) =>
  ticked(app).filter((id) => {
    const show = showsOf(app.data).get(id);
    if (show === undefined) {
      if (!app.data.films.some((film) => film.libraryEntryId === id)) return false;
      const view = app.marks.read(filmSubject(id));
      return view === null || (!view.watched && !view.pending);
    }
    const reading = readUpNextMark(app.marks, id, show.queue);
    return reading.phase !== "marking" && reading.episode !== null && !reading.pending;
  });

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

  it("ends the hold of a mark on a film on the shelf, under Any length too", () => {
    const app = page(library([["done", 2, 1, 40], ["film", 0, 0, 0]]));
    void app.marks.mark(filmSubject("film"), { title: "film" });
    app.draw();
    expect(markingOn(app.marks, app.data)).toEqual(["film"]);

    app.effect();

    expect(markingOn(app.marks, app.data)).toEqual([]);
    expect(app.marks.read(filmSubject("film"))?.watched).toBe(true);
    expect(app.sent).toHaveLength(1);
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

/* #770: a mark on Tonight offers *Undo* in the app's shared message. */
describe("the message a mark on Tonight raises", () => {
  const TITLES: [string, number, number, number][] = [["show", 4, 1, 10], ["film", 0, 0, 0]];

  function start() {
    const earlier = actionToasts.get().offer;
    if (earlier !== null) actionToasts.dismiss(earlier.id);
    const server = library(TITLES);
    return { server, app: page(server) };
  }

  for (const [id, episode] of [
    ["show", "Season 1, Episode 2 — Episode 2"],
    ["film", undefined],
  ] as const) {
    describe(`from ${id === "show" ? "an episode" : "a film"}`, () => {
      const named = episode ?? id;

      it("comes once the save lands, and not before", async () => {
        const { app } = start();
        await app.mark(id);
        expect(app.sent).toHaveLength(1);
        expect(actionToasts.get().offer).toBeNull();

        await app.answer(0);

        expect(actionToasts.get().offer).toMatchObject({
          title: id,
          undoLabel: `Undo marking ${named} watched`,
        });
        expect(actionToasts.get().offer?.episode).toBe(episode);
      });

      it("never comes for a lost save", async () => {
        const { app } = start();
        await app.mark(id);

        await app.answer(0, false);

        expect(actionToasts.get().offer).toBeNull();
      });

      /* A row can go with its save still out, its list closed or the screen left: the message
         is the save's, not the row's. */
      it("comes from the save when nothing draws the title any more", async () => {
        const { app } = start();
        const show = showsOf(app.data).get(id);
        const subject =
          show === undefined
            ? filmSubject(id)
            : { libraryEntryId: id, episodeId: show.queue.episodes[0].episodeId };
        const gone = app.marks.subscribe(
          subject,
          { watched: false, watches: 0, phase: "unwatched", pending: false },
          () => {},
        );
        await app.mark(id);
        gone();

        await app.answer(0);

        expect(actionToasts.get().offer?.undoLabel).toBe(`Undo marking ${named} watched`);
      });

      it("takes back that press only, and leaves a watch saved elsewhere since", async () => {
        const { server, app } = start();
        await app.mark(id);
        await app.answer(0);
        const episodeId = id === "show" ? "show-e2" : null;
        const watches = () => server.watches(id, episodeId);
        server.record({ libraryEntryId: id, episodeId, sourceKey: "another-device" });
        expect(watches()).toHaveLength(2);

        await app.pressUndo();
        await app.answer(0);

        expect(watches()).toEqual(["another-device"]);
      });

      it("comes when a lost save is tried again from its alert, and lands", async () => {
        const { app } = start();
        await app.mark(id);
        await app.answer(0, false);

        app.failures.get()[0].retry!();
        await tick();
        expect(actionToasts.get().offer).toBeNull();
        await app.answer(0);

        expect(actionToasts.get().offer?.undoLabel).toBe(`Undo marking ${named} watched`);
      });

      for (const when of ["during the hold", "after the hold"]) {
        it(`takes that watch back ${when}`, async () => {
          const { server, app } = start();
          await app.mark(id);
          await app.answer(0);
          if (when === "after the hold") app.endHold(id);

          await app.pressUndo();
          await app.answer(0);
          app.land();

          expect(places(app.screen)).toEqual(places(page(library(TITLES)).screen));
          expect(server.read()).toEqual(library(TITLES).read());
        });
      }
    });
  }
});

/* The message is the save's, so it comes though the row that was marked is folded away (#770
   with #778). */
describe("a row of Been a while folded before its save lands", () => {
  for (const [what, episodes] of [
    ["stays listed", 4],
    ["is finished by the mark", 2],
  ] as const) {
    describe(`when the show ${what}`, () => {
      const TITLES = SHAPE.map(([id, count, watched, at]): [string, number, number, number] =>
        [id, id === "old" ? episodes : count, watched, at]);

      async function markAndFold() {
        const earlier = actionToasts.get().offer;
        if (earlier !== null) actionToasts.dismiss(earlier.id);
        const server = library(TITLES);
        const app = page(server);
        const before = places(app.screen);
        await app.mark("old");
        app.fold();
        expect(app.sent).toHaveLength(1);
        expect(actionToasts.get().offer).toBeNull();
        return { server, app, before };
      }

      it("offers Undo once it lands, which takes back that watch", async () => {
        const { server, app, before } = await markAndFold();

        await app.answer(0);
        expect(actionToasts.get().offer).toMatchObject({
          title: "old",
          episode: "Season 1, Episode 2 — Episode 2",
        });
        expect(server.watches("old", "old-e2")).toHaveLength(1);

        await app.pressUndo();
        await app.answer(0);
        app.land();

        expect(server.watches("old", "old-e2")).toEqual([]);
        expect(server.read()).toEqual(library(TITLES).read());
        expect(app.open).toBe(false);
        expect(places(app.screen)).toEqual(before);
        expect(app.failures.get()).toEqual([]);
      });

      it("raises its alert when the save is lost, and offers no Undo", async () => {
        const { server, app, before } = await markAndFold();

        await app.answer(0, false);

        expect(app.failures.get()).toMatchObject([
          { title: "old", episode: "Season 1, Episode 2 — Episode 2" },
        ]);
        expect(actionToasts.get().offer).toBeNull();
        expect(server.watches("old", "old-e2")).toEqual([]);
        expect(places(app.screen)).toEqual(before);
      });
    });
  }
});

/* #771: *How long have you got?*. `done`'s next episode after this one is too long for an
   hour, `mid` has one under half an hour, and the film is for *A film* alone. */
describe("how long have you got", () => {
  const LENGTHS: Record<string, readonly (number | null)[]> = {
    done: [40, 40, 90],
    mid: [20, 20, 20, 20],
    last: [90, 90],
    old: [50, 50, 50, 50],
    new: [30, 30, 30],
  };
  const TITLES: [string, number, number, number][] = [
    ["done", 3, 1, 40],
    ["mid", 4, 1, 30],
    ["last", 2, 1, 20],
    ["old", 4, 1, 10],
    ["new", 3, 0, 5],
    ["film", 0, 0, 0],
  ];
  const timed = () => library(TITLES, (id, n) => LENGTHS[id][n - 1]);

  it("shows what the choice takes, and which choice that was", () => {
    const app = page(timed());

    app.choose("hour");

    expect(places(app.screen)).toEqual({ pick: "done", keepWatching: ["mid"], beenAWhile: ["old"], shelf: ["new"] });
    expect(app.screen.time).toBe("hour");
  });

  it("waits for the last hold, and shows the last of two choices made during it", async () => {
    const app = page(timed());
    await app.mark("done");
    await app.mark("mid");
    const before = places(app.screen);

    app.choose("film");
    app.choose("half-hour");
    expect([places(app.screen), app.screen.time]).toEqual([before, "any"]);
    app.endHold("done");
    expect([places(app.screen), app.screen.time]).toEqual([before, "any"]);
    app.endHold("mid");

    expect(app.screen.time).toBe("half-hour");
    expect(app.screen.pick?.libraryEntryId).toBe("mid");
  });

  it("never takes a held card away", async () => {
    const app = page(timed());
    await app.mark("done");

    app.choose("film");

    expect(app.screen.pick?.libraryEntryId).toBe("done");
    expect(app.takeTossed()).toBeNull();
  });

  for (const [when, answered] of [["answered", true], ["still saving", false]] as const) {
    it(`tosses the card after its hold when the next episode is too long, ${when}`, async () => {
      const app = page(timed());
      app.choose("hour");
      await app.mark("done");
      if (answered) await app.answer(0);
      expect(app.screen.pick?.libraryEntryId).toBe("done");
      expect(app.takeTossed()).toBeNull();

      app.endHold("done");

      expect(app.takeTossed()).toBe("done");
      expect(app.screen.pick?.libraryEntryId).toBe("mid");
      expect(app.screen.keepWatching).not.toContain("done");
    });
  }

  it("tosses nothing when the choice alone takes the card", () => {
    const app = page(timed());

    app.choose("film");

    expect(app.screen.pick?.libraryEntryId).toBe("film");
    expect(app.takeTossed()).toBeNull();
  });

  it("tosses nothing when a choice made during a row's hold takes the card", async () => {
    const app = page(timed());
    await app.mark("mid");

    app.choose("half-hour");
    app.endHold("mid");

    expect(app.screen.pick?.libraryEntryId).toBe("mid");
    expect(app.takeTossed()).toBeNull();
  });

  it("closes a row whose next episode is too long", async () => {
    const app = page(timed());
    app.choose("hour");
    await app.mark("old");
    await app.answer(0);
    app.choose("half-hour");
    expect(app.screen.beenAWhile).toContain("old");

    app.endHold("old");

    expect(app.screen.beenAWhile).toEqual([]);
    expect(app.takeTossed()).toBeNull();
  });

  it("says why nothing fits", async () => {
    const app = page(library([["done", 3, 1, 40]], (_, n) => (n < 3 ? 40 : 90)));

    app.choose("half-hour");
    expect(app.screen).toMatchObject({ pick: null, message: "nothing-short" });
    app.choose("film");
    expect(app.screen).toMatchObject({ pick: null, message: "no-films" });
  });

  for (const [what, choice, back] of [
    ["comes back where it still fits", "any", true],
    ["stays away where the episode taken back is still too long", "half-hour", false],
  ] as const) {
    it(`after an Undo, ${what}, as a reload shows`, async () => {
      const earlier = actionToasts.get().offer;
      if (earlier !== null) actionToasts.dismiss(earlier.id);
      const server = timed();
      const app = page(server);
      app.choose("hour");
      await app.mark("done");
      await app.answer(0);
      app.endHold("done");
      app.land();
      app.choose(choice);

      await app.pressUndo();
      await app.answer(0);
      app.land();

      const reloaded = page(server);
      reloaded.choose(choice);
      expect(places(app.screen)).toEqual(places(reloaded.screen));
      expect(app.screen.pick?.libraryEntryId === "done").toBe(back);
    });
  }

  /* The alert's *Try again* on a title the choice has taken off the screen. */
  for (const id of ["last", "film"]) {
    it(`ends the hold of a mark made again on ${id}, which nothing draws`, async () => {
      const app = page(library(TITLES.filter(([title]) => title === id || title === "mid"), (title, n) => LENGTHS[title][n - 1]));
      await app.mark(id);
      await app.answer(0, false);
      app.choose("half-hour");

      app.failures.get()[0].retry!();
      await tick();
      app.draw();

      expect(markingOn(app.marks, app.data)).toEqual([]);
      expect(app.sent).toHaveLength(1);
    });
  }
});

describe("Not tonight", () => {
  it("leaves the pick and count in place until the last of two row holds ends", async () => {
    const app = page(library(SHAPE), ["old"]);
    await app.mark("mid");
    await app.mark("last");
    expect(heldMarks(app.data, app.marks, app.screen, true)).toBe(2);
    const before = app.screen;

    app.notTonight("done");
    expect(actionToasts.get().offer).toMatchObject({ title: "done", message: "Put away until tomorrow." });
    expect(app.screen).toBe(before);
    app.endHold("mid");
    expect(heldMarks(app.data, app.marks, app.screen, true)).toBe(1);
    expect(app.screen).toBe(before);
    app.endHold("last");
    expect(app.screen.pick?.libraryEntryId).toBe("mid");
    expect(app.screen.putAwayCount).toBe(2);

    await app.answer(0, true);
    await app.answer(0, false);
    expect(app.screen.putAwayCount).toBe(2);
    expect(actionToasts.get().offer?.title).toBe("done");
  });

  it("puts away a card whose earlier save is still pending and leaves it away after the failure", async () => {
    const app = page(library([["mid", 4, 1, 40], ["other", 4, 1, 20]]));
    await app.mark("mid");
    app.endHold("mid");
    expect(app.sent.map(({ saves }) => saves)).toEqual(["mid mid-e2"]);
    expect(app.screen.pick?.libraryEntryId).toBe("mid");
    expect(readUpNextMark(app.marks, "mid", showsOf(app.data).get("mid")!.queue).episode?.episodeId)
      .toBe("mid-e3");

    app.notTonight("mid");
    expect(app.screen.pick?.libraryEntryId).toBe("other");
    await app.answer(0, false);
    expect(app.screen.pick?.libraryEntryId).toBe("other");
    expect(app.screen.keepWatching).not.toContain("mid");
    expect(app.screen.putAwayCount).toBe(1);
    expect(app.failures.get()).toEqual(expect.arrayContaining([expect.objectContaining({ title: "mid" })]));
  });

  it("counts 14 films put away when each could return alone and shows 13 after Bring back", () => {
    const films = Array.from({ length: 14 }, (_, i): [string, number, number, number] =>
      [`film-${i}`, 0, 0, i],
    );
    const app = page(library(films), [...films.map(([id]) => id), "someone-elses-title"]);
    expect(app.screen).toMatchObject({ pick: null, putAwayCount: 14, message: "all-put-away" });
    app.choose("film");
    expect(app.screen.message).toBe("films-put-away");
    app.bringBack();
    expect(app.screen.putAwayCount).toBe(0);
    expect(app.screen.pick).not.toBeNull();
    expect(app.screen.startSomethingNew).toHaveLength(12);
  });
});

/**
 * #773's queue under #771's and #772's presses. The requests are the test's to answer, and the
 * places are the screen's: the pick's card, and a row for each of *Keep watching*.
 */
describe("where to watch, as the pick changes", () => {
  /** `a` to `e` have long episodes and `f` to `i` short ones, all in *Keep watching*. */
  const IDS = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

  function asked(initialPutAway: string[] = []) {
    const server = library(
      IDS.map((id, at) => [id, 4, 1, 90 - at]),
      (id) => (id < "f" ? 50 : 20),
    );
    const read = () => {
      const { ongoing, oldFriends, ...rest } = server.read();
      return { ...rest, ongoing: [...ongoing, ...oldFriends], oldFriends: [] };
    };
    const app = page({ ...server, read }, initialPutAway);

    const sent: string[] = [];
    const answers = new Map<string, () => void>();
    const asking = createAsking({
      fetch: (path) =>
        new Promise((resolve) => {
          const id = IDS[Number(path.split("/").at(-1))]!;
          sent.push(id);
          answers.set(id, () =>
            resolve({ status: 200, json: async () => ({ services: [], rentOrBuy: false }) }));
        }),
      clock: { now: () => 0, after: () => () => {} },
    });

    const drawn = new Map<string, () => void>();
    /** What React does with the places once the screen is drawn: those gone go first. */
    async function drawPlaces() {
      const { pick, keepWatching } = app.screen;
      const now = new Map<string, () => () => void>();
      const at = (id: string) => IDS.indexOf(id);
      if (pick !== null) {
        const id = pick.libraryEntryId;
        now.set(`pick ${id}`, () => asking.want("show", at(id), "pick"));
      }
      for (const id of keepWatching) now.set(`row ${id}`, () => asking.want("show", at(id), "row"));
      for (const [place, leave] of drawn) {
        if (now.has(place)) continue;
        leave();
        drawn.delete(place);
      }
      for (const [place, want] of now) if (!drawn.has(place)) drawn.set(place, want());
      await tick();
    }

    return {
      app,
      sent,
      drawPlaces,
      async press(run: () => unknown) {
        await run();
        await drawPlaces();
      },
      async answer(id: string) {
        answers.get(id)!();
        await tick();
      },
    };
  }

  it("asks about a time choice's pick next, and never about the rows it took away", async () => {
    const w = asked();
    await w.drawPlaces();
    expect(w.sent).toEqual(["a", "b", "c", "d"]);

    await w.press(() => w.app.choose("half-hour"));
    expect(w.app.screen.pick?.libraryEntryId).toBe("f");
    expect(w.sent).toHaveLength(4);

    for (const id of ["a", "b", "c", "d"]) await w.answer(id);
    expect(w.sent).toEqual(["a", "b", "c", "d", "f", "g", "h", "i"]);
  });

  it("asks about the pick after Not tonight next, and never about the one put away", async () => {
    const w = asked();
    await w.drawPlaces();
    await w.press(() => w.app.choose("half-hour"));
    await w.press(() => w.app.notTonight("f"));
    expect(w.app.screen.pick?.libraryEntryId).toBe("g");

    for (const id of ["a", "b", "c", "d"]) await w.answer(id);
    expect(w.sent).toEqual(["a", "b", "c", "d", "g", "h", "i"]);
  });

  it("asks about the pick that Undo brings back next", async () => {
    const w = asked();
    await w.drawPlaces();
    await w.press(() => w.app.choose("half-hour"));
    await w.press(() => w.app.notTonight("f"));
    await w.press(() => w.app.pressUndo());
    expect(w.app.screen.pick?.libraryEntryId).toBe("f");

    await w.answer("a");
    expect(w.sent.slice(4)).toEqual(["f"]);
  });

  it("asks about the pick that Bring back brings back next", async () => {
    const w = asked(["a"]);
    await w.drawPlaces();
    expect(w.sent).toEqual(["b", "c", "d", "e"]);

    await w.press(() => w.app.bringBack());
    expect(w.app.screen.pick?.libraryEntryId).toBe("a");

    await w.answer("b");
    expect(w.sent.slice(4)).toEqual(["a"]);
  });
});

// ── Pressed in every order ───────────────────────────────────────────────────────────

/** `lead` is the pick and `mid` a row, whose fourth episode is too long for half an hour. */
const ORDER_SHAPE: [string, number, number, number][] = [["lead", 4, 1, 20], ["mid", 4, 1, 10]];
const orderLength = (id: string, episode: number) => (id === "mid" && episode === 4 ? 90 : 20);
/** Under *A film* there is nothing here, so no card and no row is drawn. */
const ORDER_CHOICES: TimeChoice[] = ["any", "half-hour", "film"];
/** The shortest order known to end wrong takes ten. */
const ORDER_STEPS = 11;

/**
 * One order of presses on a page of its own, checked after every step. `next` is what can be
 * pressed or answered after it, and `state` all that says how it can go on: two orders with one
 * state go on alike.
 */
async function playOrder(order: readonly string[], seen: Set<string> = new Set()) {
  const server = library(ORDER_SHAPE, orderLength);
  const app = page(server);
  const ids = ORDER_SHAPE.map(([id]) => id);
  const episodesOf = (id: string) => showsOf(app.data).get(id)!.queue.episodes;
  const viewsOf = (id: string) =>
    episodesOf(id).map(({ episodeId }) => app.marks.read({ libraryEntryId: id, episodeId }));
  /** A mark in its hold under a later episode's, which no card or row shows. */
  const hidden = (id: string) => {
    const views = viewsOf(id);
    return views.some((view, at) => view?.phase === "marking" && views[at + 1]?.watched);
  };
  /* Each title's saves with no answer yet, oldest first: only the oldest has been sent. */
  const unanswered = new Map(ids.map((id) => [id, [] as string[]]));
  let wrong: string | null = null;

  for (const step of order) {
    const [kind, what] = step.split(" ") as [string, string];
    const held = markingOn(app.marks, app.data);
    const before = app.screen;
    if (kind === "mark") {
      const { queue } = showsOf(app.data).get(what)!;
      unanswered.get(what)!.push(readUpNextMark(app.marks, what, queue).episode!.episodeId);
      await app.mark(what);
    } else if (kind === "end") {
      app.endHold(what);
    } else if (kind === "choose") {
      app.choose(what as TimeChoice);
    } else {
      if (kind === "lose" && hidden(what) && !ticked(app).includes(what)) {
        seen.add("lost over a hidden hold of a title not drawn");
      }
      unanswered.get(what)!.shift();
      await app.answer(app.sent.findIndex((one) => one.id === what), kind === "save");
    }
    app.effect();

    const holding = markingOn(app.marks, app.data);
    if (ids.some(hidden)) seen.add("a hidden hold");
    if (holding.length !== heldMarks(app.data, app.marks, app.screen, app.open)) {
      wrong ??= `after ${step}, a title that isn't drawn has a mark in its hold`;
    }
    if (kind === "end" && held.length === 1) {
      seen.add("the last hold ended");
      const changed = app.screen;
      app.draw();
      if (holding.length > 0 || app.screen !== changed) {
        wrong ??= `after ${step}, the last hold's end, something is held or the screen moves again`;
      }
    }
    if (holding.length > 0 && (held.length > 0 || kind === "mark")) {
      const same = JSON.stringify([places(app.screen), app.screen.time])
        === JSON.stringify([places(before), before.time]);
      if (!same) wrong ??= `after ${step}, the screen moved under a hold`;
    }
  }

  const next = [
    ...pressable(app).map((id) => `mark ${id}`),
    ...markingOn(app.marks, app.data).map((id) => `end ${id}`),
    ...app.sent.flatMap(({ id }) => [`save ${id}`, `lose ${id}`]),
    ...ORDER_CHOICES.filter((choice) => choice !== app.time).map((choice) => `choose ${choice}`),
  ];
  const state = JSON.stringify([
    app.time,
    app.screen,
    ids.map((id) => [
      viewsOf(id),
      unanswered.get(id),
      episodesOf(id).map(({ episodeId }) => server.watches(id, episodeId).length),
    ]),
    app.failures.get().map(({ title, episode }) => `${title} ${episode}`).sort(),
  ]);
  return { app, next, state, wrong };
}

describe("Tonight pressed in every order", () => {
  /* `mid`'s second episode is left in its hold under its third's, until the third's save is
     lost while `lead`'s card holds the screen. */
  it("ends the hold a lost save uncovers on a row that has closed", async () => {
    const seen = new Set<string>();
    const { app, wrong } = await playOrder(
      ["choose half-hour", "mark mid", "end mid", "mark mid", "lose mid", "mark mid", "end mid",
        "mark lead", "lose mid", "end lead"],
      seen,
    );

    expect(seen).toContain("lost over a hidden hold of a title not drawn");
    expect(wrong).toBeNull();
    expect(app.screen.keepWatching).toEqual(["mid"]);
    expect(markingOn(app.marks, app.data)).toEqual([]);
  });

  /* Every order is played, but that one which reaches a state already played goes no further. */
  it("never holds a title that isn't drawn", async () => {
    const seen = new Set<string>();
    const played = new Set<string>();
    const failed: string[] = [];
    let orders = [{ order: [] as string[], next: (await playOrder([])).next }];
    for (let steps = 1; steps <= ORDER_STEPS; steps += 1) {
      const longer: typeof orders = [];
      for (const { order, next } of orders) {
        for (const step of next) {
          const game = await playOrder([...order, step], seen);
          if (game.wrong !== null) failed.push(`${[...order, step].join(", ")}: ${game.wrong}`);
          else if (!played.has(game.state)) {
            played.add(game.state);
            longer.push({ order: [...order, step], next: game.next });
          }
        }
      }
      orders = longer;
    }

    expect(failed.slice(0, 3), `${failed.length} orders end wrong`).toEqual([]);
    expect([...seen].sort()).toEqual([
      "a hidden hold",
      "lost over a hidden hold of a title not drawn",
      "the last hold ended",
    ]);
    console.log(`Tonight orders of up to ${ORDER_STEPS} steps: ${played.size} states`);
  }, 120_000); // A limit that only stops a hang.
});

// ── Pressed at random ────────────────────────────────────────────────────────────────

const SEEDS = 300;
/** Later seeds that once ended wrong: at 7588 a lost save uncovered a hold nothing drew. */
const ALSO_SEEDS = [7588];
const STEPS = 60;

const CHOICES = Object.keys(TIME_CHOICE_NAMES) as TimeChoice[];
/** Either side of both timed choices, and unknown both ways. */
const RANDOM_LENGTHS = [20, 35, 36, 50, 65, 66, 90, 0, null] as const;
const randomLength = (id: string, episode: number) =>
  RANDOM_LENGTHS[(episode * 4 + id.charCodeAt(0)) % RANDOM_LENGTHS.length];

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
  const server = library(RANDOM, randomLength);
  /* Every third browser refuses the cookie: what is put away there lasts until a reload. */
  const refuses = seed % 3 === 0;
  const app = page(server, [], refuses);
  /* The app has one message, so each seed starts with none. */
  const earlier = actionToasts.get().offer;
  if (earlier !== null) actionToasts.dismiss(earlier.id);
  /** The newest mark or Not tonight pressed: the only one the message may speak of. */
  let newest: { id: string; episode: string | undefined; saves: string | null } | null = null;
  const log: string[] = [];
  const note = (step: string) => log.push(step);
  const why = () => `seed ${seed}: ${log.join(", ")}`;

  const drawn = (screen: TonightAnswer) => [
    screen.pick?.libraryEntryId,
    ...screen.keepWatching,
    ...screen.beenAWhile,
    ...screen.startSomethingNew,
  ].filter((id) => id !== undefined);
  const holding = () => markingOn(app.marks, app.data);
  const step = async (kind: number) => {
    const before = app.screen;
    const held = holding();
    if (kind === 0) {
      const ids = pressable(app);
      if (ids.length === 0) return;
      const id = ids[draw(ids.length)];
      note(`mark ${id}`);
      if (held.length > 0) seen.add("overlap");
      const show = showsOf(app.data).get(id);
      const next = show && readUpNextMark(app.marks, id, show.queue).episode!;
      await app.mark(id);
      newest = {
        id,
        episode: next && queuedEpisodeFullName(next),
        saves: `${id} ${next?.episodeId ?? null}`,
      };
      expect(actionToasts.get().offer, `a press takes the message down, ${why()}`).toBeNull();
    } else if (kind === 1) {
      const { offer } = actionToasts.get();
      if (offer === null) return;
      const { id } = newest!;
      note(`undo ${id}`);
      if (!held.includes(id)) seen.add("undo after the hold");
      const wasPutAway = offer.message === "Put away until tomorrow.";
      if (wasPutAway) seen.add("undo of put away");
      if (!drawn(app.screen).includes(id)) seen.add("undo of a title gone");
      /* Pressed again, as by a double click: the message is no longer there to press. */
      await app.pressUndo();
      expect(actionToasts.dismiss(offer.id), why()).toBe(false);
      if (wasPutAway) expect(app.putAway.has(id), why()).toBe(false);
    } else if (kind === 2) {
      if (held.length === 0) return;
      const id = held[draw(held.length)];
      note(`end ${id}`);
      app.endHold(id);
    } else if (kind === 3) {
      if (app.sent.length === 0) return;
      const at = draw(app.sent.length);
      const landed = draw(4) > 0;
      const request = app.sent[at];
      note(`${landed ? "answer" : "lose"} ${request.id}`);
      if (!landed && held.length > 1) seen.add("lost under two holds");
      const offered = actionToasts.get().offer;
      await app.answer(at, landed);
      if (request.saves !== null && request.saves === newest?.saves) {
        seen.add(landed ? "newest saved" : "newest lost");
        /* A lost save shows no *Undo*; a saved one offers it. */
        expect(actionToasts.get().offer === null, why()).toBe(!landed);
      } else {
        /* An older press's answer says nothing: the newest press wins. */
        expect(actionToasts.get().offer?.id, why()).toBe(offered?.id);
      }
    } else if (kind === 4) {
      note(app.open ? "fold" : "unfold");
      if (app.open && held.some((id) => app.screen.beenAWhile.includes(id))) seen.add("folded a hold");
      if (app.open) app.fold();
      else app.unfold();
    } else if (kind === 5) {
      if (holding().length > 0 || app.sent.length > 0) return;
      note("land");
      app.land();
    } else if (kind === 6) {
      const choice = CHOICES[draw(CHOICES.length)];
      note(`choose ${choice}`);
      if (held.length > 0) seen.add("chose under a hold");
      app.choose(choice);
      if (held.length === 0 && holding().length === 0) expect(app.screen.time, why()).toBe(choice);
      if (app.screen.pick === null && app.screen.time !== "any") seen.add("nothing fits");
    } else if (kind === 7) {
      const id = app.screen.pick?.libraryEntryId;
      if (id === undefined || held.includes(id) || app.putAway.has(id)) return;
      note(`not tonight ${id}`);
      if (held.length > 0) seen.add("put away under a hold");
      app.notTonight(id);
      newest = { id, episode: undefined, saves: null };
      expect(actionToasts.get().offer?.message, why()).toBe("Put away until tomorrow.");
    } else if (kind === 8) {
      if (app.screen.putAwayCount === 0) return;
      note("bring back");
      const { offer } = actionToasts.get();
      if (held.length > 0) seen.add("brought back under a hold");
      app.bringBack();
      expect(actionToasts.get().offer, why()).toBe(
        offer?.message === "Put away until tomorrow." ? null : offer,
      );
    } else {
      /* Away and back once everything is answered and no hold is on, with *Undo* perhaps still
         up. A lost save after leaving sooner can hide a later episode's hold for good, which
         is the store's and not this test's to say. */
      if (holding().length > 0 || app.sent.length > 0) return;
      note("come back");
      const away = [...app.putAway];
      const choice = app.time;
      if (actionToasts.get().offer?.message === "Put away until tomorrow.") {
        seen.add(refuses ? "came back under Undo, cookies refused" : "came back under Undo");
      }
      app.comeBack();
      expect([...app.putAway], why()).toEqual(away);
      expect(app.time, why()).toBe(choice);
    }

    app.effect();

    /* While a hold is on, everything stays where it was: through every step taken under one,
       and through the press that starts one. It leaves out the other steps that begin with
       nothing held and end with a hold on. One does in seeds 1 to 3000 (335): a lost save puts
       back an older mark still in its hold. The screen was free to move until then, and the
       show comes back to its row. */
    if (holding().length > 0 && (held.length > 0 || kind === 0)) {
      expect(places(app.screen), why()).toEqual(places(before));
      expect(app.screen.time, why()).toBe(before.time);
    }
    /* A tossed card has gone. One that goes because its title finished is tossed; one tossed
       for its length had nothing wrong with it but that. */
    const tossed = app.takeTossed();
    if (tossed !== null) {
      expect(app.screen.pick?.libraryEntryId, why()).not.toBe(tossed);
      const show = showsOf(app.data).get(tossed);
      if (show && !readUpNextMark(app.marks, tossed, show.queue).finished) {
        seen.add("tossed for its length");
      }
    }
    /* Everything listed with a tick fits the choice the screen shows, unless a hold keeps it. */
    if (holding().length === 0) {
      for (const id of drawn(app.screen)) expect(app.putAway.has(id), why()).toBe(false);
      for (const id of ticked(app)) {
        const show = showsOf(app.data).get(id);
        if (show === undefined) continue;
        const { episode, finished } = readUpNextMark(app.marks, id, show.queue);
        expect(finished, why()).toBe(false);
        const offer = offerOf(show, { episode, finished });
        expect(showFits({ libraryEntryId: id, offer }, app.screen.time), why()).toBe(true);
      }
    }
    /* Nothing is held that nothing draws, or the screen would never move again. */
    expect(heldMarks(app.data, app.marks, app.screen, app.open), why()).toBe(holding().length);
    expect(new Set(drawn(app.screen)).size, why()).toBe(drawn(app.screen).length);
    /* There is one message, and it names the newest press. */
    const { offer } = actionToasts.get();
    if (offer !== null) {
      expect([offer.title, offer.episode], why()).toEqual([newest!.id, newest!.episode]);
    }
  };

  for (let at = 0; at < STEPS; at += 1) await step(draw(10));

  while (holding().length > 0 || app.sent.length > 0) {
    await step(app.sent.length > 0 ? 3 : 2);
  }
  app.land();

  expect(app.savedPutAway, why()).toEqual(refuses ? new Set() : app.putAway);
  const reloaded = page(server, app.putAway);
  reloaded.choose(app.time);
  expect(places(app.screen), why()).toEqual(places(reloaded.screen));
  /* And each card and row offers the episode a reload offers, a closed list's rows too. */
  if (!app.open) app.unfold();
  const onOffer = (current: Page) =>
    ticked(reloaded).map(
      (id) =>
        showsOf(current.data).has(id) &&
        readUpNextMark(current.marks, id, showsOf(current.data).get(id)!.queue).episode?.episodeId,
    );
  expect(onOffer(app), why()).toEqual(onOffer(reloaded));
}

describe("Tonight pressed at random", () => {
  const only = process.env.TONIGHT_SEED;
  const seeds =
    only === undefined
      ? [...Array.from({ length: SEEDS }, (_, i) => i + 1), ...ALSO_SEEDS]
      : [Number(only)];

  it("moves nothing under a hold, offers the newest press's Undo, and ends as a reload shows", async () => {
    const seen = new Set<string>();
    for (const seed of seeds) await run(seed, seen);

    if (only === undefined) {
      expect([...seen].sort()).toEqual([
        "brought back under a hold",
        "came back under Undo",
        "came back under Undo, cookies refused",
        "chose under a hold",
        "folded a hold",
        "lost under two holds",
        "newest lost",
        "newest saved",
        "nothing fits",
        "overlap",
        "put away under a hold",
        "tossed for its length",
        "undo after the hold",
        "undo of a title gone",
        "undo of put away",
      ]);
    }
  }, 120_000); // A limit that only stops a hang.
});
