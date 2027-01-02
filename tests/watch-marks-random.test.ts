import { describe, expect, it } from "vitest";

import { coveredUpTo } from "@/app/(signed-in)/library/mark-up-to";
import { lastPaintable, paintStartsOn } from "@/app/(signed-in)/library/paint-to-mark";
import { seasonMarkTarget, withUpNext } from "@/app/(signed-in)/library/title-page";
import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import {
  createWatchMarks,
  inTurn,
  type WatchSubject,
  type WatchWriter,
} from "@/app/(signed-in)/library/watch-marks";
import type { EpisodeDetail } from "@/db/access";
import { createWriteFailureStore } from "@/errors/write-failure";

import * as fake from "./support/fake-watch-server";

/**
 * The watch store pressed at random, and compared after every step with a fake server that
 * keeps rows as `db/access.ts` does (`tests/support/fake-watch-server.ts`). The store is the
 * real one behind `inTurn`, and what the page offers is read through the page's own rules.
 *
 * What each episode should show is the fake's rows with the presses still unanswered written
 * into a copy of them, in the order they were made. Which alerts should be up is worked out from
 * the same presses and the answers they got.
 *
 * `WATCH_STORE_SEED=<n>` runs that seed alone. A failure prints its presses.
 */

const SEEDS = 500;
const STEPS = 40;
const TODAY = "2026-06-01";
const TITLES = ["entry-a", "entry-b"];
const SEASONS = [1, 2];
const EPISODES = [
  { id: "s0e1", seasonNo: 0, episodeNo: 1 },
  { id: "s1e1", seasonNo: 1, episodeNo: 1 },
  { id: "s1e2", seasonNo: 1, episodeNo: 2 },
  { id: "s1e3", seasonNo: 1, episodeNo: 3 },
  { id: "s2e1", seasonNo: 2, episodeNo: 1 },
  { id: "s2e2", seasonNo: 2, episodeNo: 2 },
];

type Draw = (count: number) => number;

/** The same numbers for the same seed on every machine. */
function drawFrom(seed: number): Draw {
  // Spread first, or neighbouring seeds would open with nearly the same draws.
  let next = Math.imul(seed, 2654435761) >>> 0;
  return (count) => {
    next = (Math.imul(next, 1664525) + 1013904223) >>> 0;
    return Math.floor((next / 2 ** 32) * count);
  };
}

/** One request on its way, as the writer was handed it. */
interface Sent {
  readonly params: { readonly libraryEntryId: string };
  answer(outcome: TitleWriteOutcome): void;
  drop(reason: string): void;
}

type Save = "record" | "remove" | "undo" | "recordUpTo" | "undoUpTo" | "setStopped";

/** One save the store has asked for and not yet heard about. */
interface Unanswered {
  readonly save: Save;
  readonly params: {
    readonly sourceKey?: string;
    readonly episodeId?: string | null;
    readonly upToEpisodeId?: string;
    readonly onlyIfUnwatched?: boolean;
    readonly target?: fake.WatchTarget;
    readonly stopped?: boolean;
  };
  readonly title: string;
  readonly covers: (server: fake.FakeServer) => readonly string[];
  write(server: fake.FakeServer): void;
  readonly allowedIncrease?: (watches: number) => number;
  undoSettled?: boolean;
  /** Which press this was: a later one has the higher number. */
  readonly number: number;
}

interface Press {
  readonly kind: string;
  readonly name: string;
  run(): void;
}

const key = (title: string, episode: string) => `${title}|${episode}`;

/** Lets every promise a press or an answer set off run. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

function world(draw: Draw, firstEpisodeWatched = false) {
  const server = fake.createServer();
  /** Saves not yet answered, in the order they were pressed. */
  let out: Unanswered[] = [];
  let sent: Sent[] = [];
  const confirmed = new Map<string, readonly fake.FakeWatch[]>();
  const lostAnswers = new Set<string>();
  let pressedMark: "tick" | "rewatch" | undefined;
  const markIntents = new Map<string, "tick" | "rewatch">();
  /** Episodes a press has touched: from then on the store ignores a server read of them. */
  const written = new Set<string>();
  /** Episodes a newer read changed before any press on them. */
  const reread = new Set<string>();
  const seen = new Set<string>();

  /* The alerts, as #789 has them. */
  /** The keys of each episode's watches, as the last answer for it listed them. */
  const listed = new Map<string, readonly (string | null)[]>();
  /** Each key a mark has asked under. It has an alert once lost, until it is known to be saved. */
  const asks = new Map<string, {
    readonly at: string;
    readonly tick: boolean;
    lost: boolean;
    saved: boolean;
  }>();
  /** Each bulk alert's episodes still without their watch, and the keys that would have been it. */
  const bulkLost = new Map<string, Map<string, Set<string>>>();
  /** For each bulk press's name, the number of the newest press under it. */
  const bulkAsked = new Map<string, number>();
  let pressNumber = 0;
  /** Lost *Unwatch*es, one alert per episode, and lost *Undo*s, one per watch. */
  const removalLost = new Set<string>();
  const undoLost = new Map<string, Set<fake.WatchTarget>>();
  const undoAlerts = new Map<string, fake.WatchTarget>();
  /** The watches an episode's last read showed without naming them. An *Undo* of one is lost at
   *  the press: its alert stays until an answer shows fewer watches than there were then. */
  const unnamed = new Map<string, ReadonlySet<fake.WatchTarget>>();
  const unnamedUndoLost = new Map<string, number>();
  let retryingUndo: fake.WatchTarget | undefined;
  let justLostUndo: { at: string; target: fake.WatchTarget } | undefined;
  /** A stroke's lost *Undo* is an alert of its own, for good. */
  const strokeUndoLost: string[] = [];
  /** Keys a bulk save has landed under. */
  const bulkLanded = new Set<string>();
  /** Lost *Stop watching*s and *Start again*s, by the name each message is given. */
  const stopLost = new Set<string>();

  /* An import's watches, some of them undated. */
  let imported = 0;
  function importWatch(title: string, episode: string) {
    imported += 1;
    server.rows.push({
      libraryEntryId: title,
      episodeId: episode,
      source: "import",
      sourceKey: `import-${imported}`,
      watchedAt: draw(3) === 0 ? null : imported,
    });
  }
  for (const title of TITLES) {
    for (const { id } of EPISODES) {
      for (let count = [0, 0, 0, 0, 1, 2][draw(6)]; count > 0; count -= 1) importWatch(title, id);
    }
  }
  if (firstEpisodeWatched) importWatch("entry-a", "s1e1");
  for (const title of TITLES) if (draw(3) === 1) server.stopped.add(title);

  function hold(params: Sent["params"]): Promise<TitleWriteOutcome> {
    return new Promise((resolve, reject) => {
      sent.push({
        params,
        answer: resolve,
        drop: (reason) => reject(new Error(reason)),
      });
    });
  }
  const turns = inTurn({
    record: hold,
    remove: hold,
    undo: hold,
    recordUpTo: hold,
    undoUpTo: hold,
    setStopped: hold,
  });

  /** Notes each save as the store asks for it, ahead of `inTurn`'s queue. */
  function noted<Params extends { readonly libraryEntryId: string } & Unanswered["params"]>(
    save: Save,
    send: (params: Params) => Promise<TitleWriteOutcome>,
    write: (server: fake.FakeServer, params: Params) => void,
    covered: (params: Params, server: fake.FakeServer) => readonly string[],
    allowedIncrease?: (params: Params) => (before: number) => number,
  ) {
    return (params: Params) => {
      const title = params.libraryEntryId;
      const number = (pressNumber += 1);
      if (save === "recordUpTo") bulkAsked.set(key(title, params.upToEpisodeId!), number);
      out.push({
        save, params, title, number,
        covers: (at) => covered(params, at),
        write: (to) => write(to, params),
        allowedIncrease: allowedIncrease?.(params),
      });
      return send(params);
    };
  }
  const writer: WatchWriter = {
    record: noted(
      "record",
      turns.record,
      (to, p) => fake.recordWatch(to, p.libraryEntryId, p.episodeId!, p.sourceKey, p.onlyIfUnwatched),
      (p) => [p.episodeId!],
      (p) => {
        const at = key(p.libraryEntryId, p.episodeId!);
        if (!asks.has(p.sourceKey)) {
          asks.set(p.sourceKey, { at, tick: p.onlyIfUnwatched === true, lost: false, saved: false });
        }
        const intent = markIntents.get(p.sourceKey) ?? pressedMark;
        expect(intent, "a retry uses the key of a press").toBeDefined();
        if (intent) markIntents.set(p.sourceKey, intent);
        return (before) => intent === "rewatch" || before === 0 ? 1 : 0;
      },
    ),
    remove: noted("remove", turns.remove, (to, p) => fake.unwatch(to, p.libraryEntryId, p.episodeId!), (p) => [p.episodeId!]),
    undo(params) {
      const { libraryEntryId: title, episodeId } = params;
      const target = retryingUndo ?? fake.episodeReading(soon(), title, episodeId!).watchTargets.at(-1);
      if (params.target !== target) {
        dropped ??= `Undo sent ${params.target}, expected ${target}`;
      }
      return noted("undo", turns.undo,
        (to) => fake.undoWatch(to, title, episodeId!, target),
        () => [episodeId!],
      )(params);
    },
    recordUpTo: noted(
      "recordUpTo",
      turns.recordUpTo,
      (to, p) =>
        fake.markWatchedUpTo(to, EPISODES, p.libraryEntryId, p.upToEpisodeId, p.sourceKey),
      (p) => fake.episodesThrough(EPISODES, p.upToEpisodeId),
      () => (before) => before === 0 ? 1 : 0,
    ),
    undoUpTo: noted(
      "undoUpTo",
      turns.undoUpTo,
      (to, p) => fake.undoMarkWatchedUpTo(to, p.libraryEntryId, p.sourceKey),
      (p, at) => p.upToEpisodeId === undefined
        ? at.rows.filter((row) => row.libraryEntryId === p.libraryEntryId &&
          row.source === "app" && row.sourceKey.startsWith(`${p.sourceKey}:`))
          .flatMap((row) => row.episodeId === null ? [] : [row.episodeId])
        : fake.episodesThrough(EPISODES, p.upToEpisodeId),
    ),
    setStopped: noted(
      "setStopped",
      turns.setStopped,
      (to, p) => fake.setStopped(to, p.libraryEntryId, p.stopped),
      () => [],
    ),
  };

  let minted = 0;
  const failures = createWriteFailureStore();

  /* A press the store drops changes neither the screen nor what it should show. So each press
     that must save is checked as it is made: it asks for its own save, and no other. One rightly
     asks for nothing yet: a stroke's *Undo* while the stroke is unanswered. It reaches the store,
     and this check, once that answer hands it what to take back, which is checked too. */
  let dropped: string | null = null;
  let asked: { save: string; outcome: Promise<TitleWriteOutcome> }[] = [];
  const heard = Object.fromEntries(
    Object.entries(writer).map(([save, send]) => [
      save,
      (params: Record<string, string>) => {
        const of = save === "setStopped"
          ? String(params.stopped)
          : save === "undoUpTo"
          ? params.sourceKey
          : params.episodeId ?? params.upToEpisodeId ?? params.sourceKey;
        const outcome = send(params as never);
        asked.push({
          save: `${save} ${key(params.libraryEntryId, of)}`,
          outcome,
        });
        return outcome;
      },
    ]),
  ) as unknown as WatchWriter;
  const store = createWatchMarks({
    writer: heard,
    failures,
    mintKey: () => `key-${(minted += 1)}`,
  });

  function saves<Answer>(press: () => Answer, ...oneOf: string[]): Answer {
    asked = [];
    const answer = press();
    const got = asked.map((one) => one.save);
    if (oneOf.length === 0 ? got.length !== 0 : got.length !== 1 || !oneOf.includes(got[0])) {
      dropped ??= `a press that must save "${oneOf.join('" or "')}" saved ${JSON.stringify(got)}`;
    }
    return answer;
  }

  const idOf = (one: WatchSubject) => key(one.libraryEntryId, one.episodeId!);
  const marks: typeof store = {
    ...store,
    mark: (on, ...rest) => saves(() => store.mark(on, ...rest), `record ${idOf(on)}`),
    rewatch: (on, names) => saves(() => store.rewatch(on, names), `record ${idOf(on)}`),
    unwatch: (on, names) => saves(() => store.unwatch(on, names), `remove ${idOf(on)}`),
    undo: (on, names) => {
      const { watches, watchTargets } = fake.episodeReading(soon(), on.libraryEntryId, on.episodeId!);
      const target = watchTargets.at(-1);
      if (target && unnamed.get(idOf(on))?.has(target)) {
        seen.add("undo without a name");
        if (!unnamedUndoLost.has(idOf(on))) unnamedUndoLost.set(idOf(on), watches);
        return saves(() => store.undo(on, names));
      }
      if (target) touch(on.libraryEntryId, on.episodeId!);
      return saves(() => store.undo(on, names), ...(target ? [`undo ${idOf(on)}`] : []));
    },
    undoUpTo: (one, names) =>
      saves(() => store.undoUpTo(one, names), `undoUpTo ${key(one.libraryEntryId, one.sourceKey)}`),
    markUpTo: (on, ...rest) => saves(() => store.markUpTo(on, ...rest), `recordUpTo ${idOf(on)}`),
  };

  /** The store sends nothing while one is on its way for the title. */
  function setStopped(title: string, stopped: boolean): void {
    const sends = !out.some((one) => one.save === "setStopped" && one.title === title);
    const named = { title: `${title}|${stopped ? "stop" : "start"}` };
    void saves(
      () => store.setStopped(title, named, stopped),
      ...(sends ? [`setStopped ${key(title, String(stopped))}`] : []),
    );
  }

  const subject = (title: string, episode: string): WatchSubject => ({
    libraryEntryId: title,
    episodeId: episode,
  });
  const naming = (title: string, episode: string) => ({ title, episode });
  /* Each kind of press is named apart, so an alert says which kind of save was lost. */
  const unwatchNaming = (title: string, episode: string) => naming(title, `unwatch ${episode}`);
  const undoNaming = (title: string, episode: string) => naming(title, `undo ${episode}`);
  const bulkNaming = (title: string, through: string) => naming(title, `through ${through}`);
  const strokeUndoNaming = (title: string, through: string) => naming(title, `stroke undo ${through}`);
  const rowsFor = (title: string, episode: string, at = server) =>
    at.rows.filter((row) => row.libraryEntryId === title && row.episodeId === episode);

  /** A surface showing this episode, rendered from a read of the server as it is now. A title
   *  page's read names the watches, and Tonight's doesn't. */
  function read(title: string, episode: string, named = true) {
    const { watches, watchTargets } = fake.episodeReading(server, title, episode);
    const at = key(title, episode);
    if (!written.has(at)) {
      const before = confirmed.get(at)?.length;
      confirmed.set(at, rowsFor(title, episode));
      if (named) unnamed.delete(at);
      else if (watches !== before) {
        unnamed.set(at, new Set(watchTargets));
        seen.add(watches < before! ? "fewer, unnamed" : "more, unnamed");
      } else if (watches > 0) seen.add("as many, unnamed");
    }
    marks.subscribe(
      subject(title, episode),
      { watched: watches > 0, watches, phase: watches > 0 ? "settled" : "unwatched", pending: false,
        ...(named ? { watchTargets } : {}) },
      () => {},
    );
  }
  for (const title of TITLES) for (const { id } of EPISODES) read(title, id);

  /** The title's list as its page draws it. */
  function page(title: string): readonly EpisodeDetail[] {
    return withUpNext(
      EPISODES.map((one) => {
        const view = marks.read(subject(title, one.id))!;
        return {
          ...one,
          name: null,
          stillPath: null,
          airDate: "2026-01-01",
          runtimeMins: null,
          watched: view.watched,
          watches: view.watches,
          upNext: false,
        };
      }),
    );
  }

  /** Which episode each stroke's key went up to, for its *Undo*'s name. */
  const strokes = new Map<string, string>();

  /* The Undo bar: one slot, and the newest tick or stroke owns it. */
  let latest = 0;
  let bar: {
    undo: () => void;
    also?: { title: string; through: string };
  } | null = null;
  function beginBar() {
    const press = (latest += 1);
    bar = null;
    return {
      show(offer: NonNullable<typeof bar>) {
        if (press === latest) bar = offer;
      },
      dismiss() {
        if (press === latest) bar = null;
      },
    };
  }

  function touch(title: string, episode: string) {
    written.add(key(title, episode));
    if (reread.has(key(title, episode))) seen.add("press after a newer read");
  }

  /** The fake's rows with every unanswered save written into them, in the order pressed. */
  function soon(): fake.FakeServer {
    const after = fake.copyOf(server);
    after.rows = after.rows.filter((row) => !lostAnswers.has(key(row.libraryEntryId, row.episodeId!)));
    for (const at of lostAnswers) after.rows.push(...confirmed.get(at)!);
    for (const one of out) one.write(after);
    return after;
  }

  function markUpTo(title: string, through: string) {
    if (marks.saving(title)) seen.add("bulk mark while saving");
    const scope = fake.episodesThrough(EPISODES, through);
    for (const episode of scope) touch(title, episode);
    return marks.markUpTo(
      subject(title, through),
      scope.map((episode) => subject(title, episode)),
      bulkNaming(title, through),
    );
  }

  /** `use-watch-mark.ts`'s `attempt`. *Also mark* covers what was unwatched as it was pressed. */
  function tick(title: string, episode: EpisodeDetail) {
    touch(title, episode.id);
    pressedMark = "tick";
    void marks.mark(subject(title, episode.id), naming(title, episode.id), () => {
      const press = beginBar();
      return () =>
        press.show({
          undo: () => void marks.undo(subject(title, episode.id), undoNaming(title, episode.id)),
          also: { title, through: episode.id },
        });
    });
    pressedMark = undefined;
  }

  /** A painted stroke and its Undo bar. */
  function stroke(title: string, through: string) {
    const offer = beginBar();
    const pressing = markUpTo(title, through);
    const landed = asked[0]?.outcome.then(({ ok }) => ok, () => false);
    offer.show({
      undo: () =>
        void pressing.then((press) => {
          if (press === null) return undefined;
          seen.add("stroke undo");
          strokes.set(press.sourceKey, through);
          return marks.undoUpTo(press, strokeUndoNaming(title, through));
        }),
    });
    void pressing.then(async (press) => {
      if (press !== null) return;
      offer.dismiss();
      if (await landed) dropped ??= `no Undo for ${key(title, through)}`;
    });
  }

  function presses(): Press[] {
    const list: Press[] = [];
    const add = (kind: string, name: string, run: () => void) => list.push({ kind, name, run });

    for (const title of TITLES) {
      // The title page's menu, and You's *Start again*: one store press.
      add("stop", `stop watching ${title}`, () => setStopped(title, true));
      add("start again", `start ${title} again`, () => setStopped(title, false));

      const live = page(title);
      for (const episode of live) {
        const at = `${title} ${episode.id}`;
        const view = marks.read(subject(title, episode.id))!;
        const on = subject(title, episode.id);
        const names = naming(title, episode.id);
        if (!view.watched && !view.pending) add("tick", `tick ${at}`, () => tick(title, episode));
        if (view.watched) {
          add("rewatch", `rewatch ${at}`, () => {
            touch(title, episode.id);
            pressedMark = "rewatch";
            void marks.rewatch(on, names);
            pressedMark = undefined;
          });
          add("unwatch", `unwatch ${at}`, () => {
            touch(title, episode.id);
            void marks.unwatch(on, unwatchNaming(title, episode.id));
          });
          add("menu undo", `menu undo ${at}`, () => {
            void marks.undo(on, undoNaming(title, episode.id));
          });
        }
        const newerRead = (named: boolean) => {
          // Not with a save of the title out: one on its way could then save what it left out.
          const quiet = !out.some((one) => one.title === title);
          if (quiet && !written.has(key(title, episode.id))) {
            // Changed elsewhere since the page was drawn: an import, or another device.
            if (fake.countOf(server, title, episode.id) > 0 && draw(2) === 0) {
              fake.undoWatch(server, title, episode.id);
            } else {
              importWatch(title, episode.id);
            }
            reread.add(key(title, episode.id));
          }
          read(title, episode.id, named);
        };
        add("read", `newer read of ${at}`, () => newerRead(true));
        add("read without names", `newer read of ${at} without names`, () => newerRead(false));
        add("read without names", `same read of ${at} without names`, () => read(title, episode.id, false));
      }

      for (const season of SEASONS) {
        const target = seasonMarkTarget(live, season, TODAY);
        if (target !== null) {
          add("mark season", `mark season ${season} of ${title}`, () => {
            void markUpTo(title, target.through.id);
          });
        }

        const rows = live.filter((one) => one.seasonNo === season);
        const start = rows.findIndex((one) => paintStartsOn(one, marks.saving(title)));
        if (start < 0) continue;
        for (let to = start; to <= lastPaintable(rows, start, TODAY); to += 1) {
          const through = rows[to];
          add("stroke", `paint ${title} ${rows[start].id} to ${through.id}`, () =>
            stroke(title, through.id),
          );
        }
      }
    }

    if (bar !== null) {
      const { undo, also } = bar;
      add("bar undo", "bar undo", () => {
        bar = null;
        undo();
      });
      if (also) {
        const live = page(also.title);
        const through = live.find((episode) => episode.id === also.through)!;
        const earlier = (coveredUpTo(live, through) ?? [])
          .filter((episode) => episode.id !== through.id)
          .map((episode) => episode.id);
        if (earlier.length > 0) {
          add("also mark", "also mark earlier", () => {
            bar = null;
            void markUpTo(also.title, also.through);
          });
        }
      }
    }

    for (const failure of failures.get()) {
      if (!failure.retry) continue;
      // The alert stays up while the save is tried again, so it can be pressed twice.
      const { retry } = failure;
      if (failure.episode === undefined) {
        const [title, word] = failure.title.split("|");
        const sends = !out.some((one) => one.save === "setStopped" && one.title === title);
        add("try stopped again", `try again ${failure.title}`, () =>
          void saves(retry, ...(sends ? [`setStopped ${key(title, String(word === "stop"))}`] : [])));
        continue;
      }
      const of = key(failure.title, failure.episode!);
      const through = failure.episode!.startsWith("through ");
      const target = undoAlerts.get(failure.id);
      add("try again", `try again ${failure.title} ${failure.episode}`, () => {
        retryingUndo = target;
        saves(retry, target ? `undo ${of.replace("undo ", "")}` :
          through ? `recordUpTo ${of.replace("through ", "")}` : `record ${of}`);
        retryingUndo = undefined;
        if (target) seen.add("retry undo");
      });
    }

    return list;
  }

  /** Answers one title's oldest save; two titles answer in either order. */
  function commit(save: Unanswered) {
    const scope = save.covers(server);
    const before = new Map(scope.map((id) => [id, fake.countOf(server, save.title, id)]));
    save.write(server);
    return scope.map((episodeId) => {
      const rows = rowsFor(save.title, episodeId);
      const prior = before.get(episodeId)!;
      expect(rows.length).toBeLessThanOrEqual(prior + (save.allowedIncrease?.(prior) ?? 0));
      return fake.episodeReading(server, save.title, episodeId);
    });
  }

  const isOut = (sourceKey: string) => out.some((one) => one.params.sourceKey === sourceKey);
  const removes = (one: Unanswered) => one.save !== "record" && one.save !== "recordUpTo";
  const takes = (one: Unanswered, sourceKey: string) =>
    removes(one) && (one.save !== "undo" || one.params.target === `app:${sourceKey}`);
  const lists = (at: string, sourceKey: string) => listed.get(at)?.includes(sourceKey) ?? false;

  /** A mark whose key the last answer listed is saved, once none of its attempts is still out. */
  function settleListed() {
    for (const [sourceKey, ask] of asks) {
      if (ask.lost && !isOut(sourceKey) && lists(ask.at, sourceKey)) ask.saved = true;
    }
    for (const [through, missing] of bulkLost) {
      for (const [episode, keys] of missing) {
        const at = key(through.split("|")[0], episode);
        if ([...keys].some((one) => lists(at, one))) missing.delete(episode);
      }
      if (missing.size === 0) {
        bulkLost.delete(through);
        seen.add("bulk alert taken down");
      }
    }
  }

  function saved(save: Unanswered, scope: readonly string[]) {
    const { title, params } = save;
    // Either landing is the newer word, and so is a mark that leaves the show going.
    if (save.save === "setStopped" || (save.save === "record" && !server.stopped.has(title))) {
      const taken = [`${title}|stop`, `${title}|start`].filter((one) => stopLost.delete(one));
      if (taken.length > 0 && save.save === "record") seen.add("a mark takes a stop alert down");
    }
    if (save.save === "record") asks.get(params.sourceKey!)!.saved = true;
    if (save.save === "recordUpTo") {
      bulkLanded.add(params.sourceKey!);
      // A bulk save fills gaps: it saves a lost tick, and what a lost bulk press left out.
      for (const episode of scope) {
        for (const [sourceKey, ask] of asks) {
          if (ask.at === key(title, episode) && ask.tick && ask.lost && !isOut(sourceKey)) ask.saved = true;
        }
        for (const [through, missing] of bulkLost) {
          if (through.startsWith(`${title}|`)) missing.delete(episode);
        }
      }
    }
    // An *Unwatch* asked for after a lost bulk press, of an episode it covers, takes its alert,
    // and so does an *Undo* that leaves the episode with no watch.
    if (save.save === "remove" ||
      (save.save === "undo" && fake.countOf(server, title, scope[0]) === 0)) {
      for (const through of bulkLost.keys()) {
        const [of, upTo] = through.split("|");
        if (of === title && bulkAsked.get(through)! < save.number &&
          fake.episodesThrough(EPISODES, upTo).includes(scope[0])) {
          bulkLost.delete(through);
          seen.add(`an ${save.save === "undo" ? "undo" : "unwatch"} takes a bulk alert down`);
        }
      }
    }
    for (const episode of scope) {
      const at = key(title, episode);
      const { watchTargets } = fake.episodeReading(server, title, episode);
      for (const target of undoLost.get(at) ?? []) {
        if (!watchTargets.includes(target)) {
          undoLost.get(at)!.delete(target);
          for (const pending of out) {
            if (pending.title === title && pending.params.episodeId === episode &&
              pending.params.target === target) pending.undoSettled = true;
          }
        }
      }
      if (save.save === "undo") {
        for (const pending of out) {
          if (pending.title === title && pending.params.episodeId === episode &&
            pending.params.target === params.target) pending.undoSettled = true;
        }
      }
      if (save.save === "remove" || (save.save === "undo" && watchTargets.length === 0)) {
        removalLost.delete(at);
      }
    }
    settleListed();
  }

  /** `save` is answered as lost, and is no longer in `out`. */
  function lostSave(save: Unanswered, scope: readonly string[]) {
    const { title, params } = save;
    if (save.save === "setStopped") stopLost.add(`${title}|${params.stopped ? "stop" : "start"}`);
    if (save.save === "record") {
      const ask = asks.get(params.sourceKey!)!;
      ask.lost = true;
      // Saved by an earlier attempt, then taken away: this one was its only way back. Every other
      // save of the title still out was pressed after it.
      if (
        ask.saved && !isOut(params.sourceKey!) && !lists(ask.at, params.sourceKey!) &&
        !(ask.tick && fake.countOf(soon(), title, params.episodeId!) > 0) &&
        !out.some((one) => one.title === title && takes(one, params.sourceKey!) && one.covers(server).includes(params.episodeId!))
      ) {
        ask.saved = false;
        seen.add("mark lost after its watch was taken away");
      }
    }
    if (save.save === "remove" || save.save === "undo") {
      const at = key(title, params.episodeId!);
      if (save.save === "remove") removalLost.add(at);
      else if (params.target && !save.undoSettled) {
        const targets = undoLost.get(at) ?? new Set();
        targets.add(params.target);
        undoLost.set(at, targets);
        justLostUndo = { at, target: params.target };
      }
    }
    if (save.save === "undoUpTo") {
      // Named by the store call above: the one part of the model that reads it back.
      strokeUndoLost.push(key(title, strokes.get(params.sourceKey!)!));
    }
    if (save.save === "recordUpTo") {
      if (bulkLanded.has(params.sourceKey!)) seen.add("lost second bulk press");
      const expected = soon();
      // Every other save of the title still out was pressed after this one.
      const left = scope.filter((episode) =>
        fake.countOf(expected, title, episode) === 0 &&
        !out.some((one) => one.title === title && takes(one, `${params.sourceKey}:${episode}`) &&
          one.covers(server).includes(episode)));
      if (left.length > 0) {
        const through = key(title, params.upToEpisodeId!);
        const missing = bulkLost.get(through) ?? new Map<string, Set<string>>();
        for (const episode of left) {
          missing.set(episode, (missing.get(episode) ?? new Set()).add(`${params.sourceKey}:${episode}`));
        }
        bulkLost.set(through, missing);
        seen.add("bulk alert");
      }
    }
    settleListed();
  }

  /** The alerts that should be up, by name. */
  function alertsNow(): string[] {
    return [
      ...[...asks.values()].filter((ask) => ask.lost && !ask.saved).map((ask) => ask.at),
      ...[...removalLost].map((at) => at.replace("|", "|unwatch ")),
      ...[...undoLost].flatMap(([at, targets]) => [...targets].map(() => at.replace("|", "|undo "))),
      ...[...unnamedUndoLost.keys()].map((at) => at.replace("|", "|undo ")),
      ...[...bulkLost.keys()].map((through) => through.replace("|", "|through ")),
      ...strokeUndoLost.map((one) => one.replace("|", "|stroke undo ")),
      ...stopLost,
    ].sort();
  }

  function answers(): Press[] {
    return sent.flatMap((request) => {
      const title = request.params.libraryEntryId;
      const take = () => {
        const save = out.find((one) => one.params === request.params)!;
        sent = sent.filter((one) => one !== request);
        out = out.filter((one) => one !== save);
        return save;
      };
      const lands: Press = {
        kind: "answer",
        name: `answer ${title}`,
        run() {
          const save = take();
          const episodeWatches = commit(save);
          for (const { episodeId, appKeys } of episodeWatches) {
            const at = key(title, episodeId);
            lostAnswers.delete(at);
            confirmed.set(at, rowsFor(title, episodeId));
            listed.set(at, appKeys);
            unnamed.delete(at);
            if (appKeys.length < (unnamedUndoLost.get(at) ?? 0)) unnamedUndoLost.delete(at);
          }
          saved(save, episodeWatches.map((one) => one.episodeId));
          const state = server.stopped.has(title) ? "abandoned" : "watching";
          request.answer({ ok: true, state, stateReadAt: (minted += 1), episodeWatches });
        },
      };
      const lost: Press = {
        kind: "lose",
        name: `lose ${title}'s save`,
        run() {
          const save = take();
          lostSave(save, save.covers(server));
          request.drop("never reached the server");
        },
      };
      const answerLost: Press = {
        kind: "answer lost",
        name: `commit ${title}'s save and lose its answer`,
        run() {
          const save = take();
          const scope = save.covers(server);
          for (const { episodeId } of commit(save)) lostAnswers.add(key(title, episodeId));
          lostSave(save, scope);
          request.drop("answer lost");
        },
      };
      return [lands, lands, lands, lost, answerLost];
    });
  }

  /** The first episode that shows something else than it should, in words. */
  function wrong(): string | null {
    if (dropped !== null) return dropped;
    if (justLostUndo) {
      const { at, target } = justLostUndo;
      for (const alert of failures.get()) {
        if (alert.retry && key(alert.title, alert.episode!) === at.replace("|", "|undo ") && !undoAlerts.has(alert.id)) {
          undoAlerts.set(alert.id, target);
        }
      }
      justLostUndo = undefined;
    }
    const expected = soon();
    for (const title of TITLES) {
      for (const { id } of EPISODES) {
        const view = marks.read(subject(title, id))!;
        const watches = fake.countOf(expected, title, id);
        if (view.watches !== watches || view.watched !== watches > 0) {
          return `${title} ${id} shows ${view.watches} (watched: ${view.watched}), and should show ${watches}`;
        }
      }
    }
    const up = failures.get()
      .map((one) => one.episode === undefined ? one.title : key(one.title, one.episode))
      .sort();
    const should = alertsNow();
    if (up.join() !== should.join()) {
      return `the alerts are [${up.join(", ")}], and should be [${should.join(", ")}]`;
    }
    return null;
  }

  return {
    presses,
    answers,
    wrong,
    seen,
    unanswered: () => out.length,
    alerts: () => failures.get().length,
    titlesOut: () => sent.length,
    count: (title: string, episode: string) => fake.countOf(server, title, episode),
    bulk: (through: string) => markUpTo("entry-a", through),
  };
}

async function makePress(game: ReturnType<typeof world>, name: string, answer = false) {
  const press = (answer ? game.answers() : game.presses()).find((one) => one.name === name);
  expect(press, name).toBeDefined();
  press!.run();
  await flush();
  expect(game.wrong(), name).toBeNull();
}

/** One seed: the presses it made, and what was wrong after the last of them. */
async function play(seed: number) {
  const draw = drawFrom(seed);
  const game = world(draw);
  const made: string[] = [];

  async function make(press: Press) {
    made.push(press.name);
    game.seen.add(press.kind);
    press.run();
    await flush();
    if (game.titlesOut() > 1) game.seen.add("two titles saving");
    return game.wrong();
  }

  let wrong: string | null = null;
  for (let step = 0; step < STEPS && wrong === null; step += 1) {
    const answers = game.answers();
    if (answers.length > 0 && draw(3) === 0) {
      wrong = await make(answers[draw(answers.length)]);
      continue;
    }
    const all = game.presses();
    // By kind first: otherwise the many ticks crowd out the one bar.
    const kinds = [...new Set(all.map((press) => press.kind))];
    const kind = kinds[draw(kinds.length)];
    const ofKind = all.filter((press) => press.kind === kind);
    wrong = await make(ofKind[draw(ofKind.length)]);
  }
  while (wrong === null && game.answers().length > 0) {
    const answers = game.answers();
    wrong = await make(answers[draw(answers.length)]);
  }
  if (wrong === null && game.unanswered() > 0) wrong = "a save was never sent";

  return { seed, made, wrong, seen: game.seen };
}

describe("the watch store, pressed at random", () => {
  it("counts once a tick lost after Mark season was pressed over it", async () => {
    const game = world(() => 0);
    await makePress(game, "tick entry-a s1e2");
    await makePress(game, "mark season 1 of entry-a");
    await makePress(game, "lose entry-a's save", true);
    expect(game.count("entry-a", "s1e2")).toBe(0);
    expect(game.unanswered()).toBe(1);
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e2")).toBe(1);
    expect(game.alerts()).toBe(0);
  });

  it("keeps a bulk mark's episode ticked when the Undo pressed before it answers", async () => {
    const game = world(() => 0, true);
    await makePress(game, "menu undo entry-a s1e1");
    await makePress(game, "mark season 1 of entry-a");
    expect(game.unanswered()).toBe(2);
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(0);
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(1);
  });

  it("a shared bulk key fills the episode an Unwatch removed between the two saves", async () => {
    const game = world(() => 0);
    await makePress(game, "mark season 1 of entry-a");
    await makePress(game, "unwatch entry-a s1e1");
    await makePress(game, "mark season 1 of entry-a");
    expect(game.unanswered()).toBe(3);
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(1);
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(0);
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(1);
  });

  it("a bulk answer fills a gap after a lost Rewatch and an Undo", async () => {
    const game = world(() => 0, true);
    await makePress(game, "rewatch entry-a s1e1");
    await makePress(game, "lose entry-a's save", true);
    await makePress(game, "menu undo entry-a s1e1");
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(0);
    const bulk = game.bulk("s1e2");
    await flush();
    expect(game.wrong()).toBeNull();
    await makePress(game, "answer entry-a", true);
    await bulk;
    expect(game.count("entry-a", "s1e1")).toBe(1);
    expect(game.count("entry-a", "s1e2")).toBe(1);
  });

  it("a fresh bulk attempt covers the Unwatch after the first bulk save was lost", async () => {
    const game = world(() => 0, true);
    await makePress(game, "mark season 1 of entry-a");
    await makePress(game, "lose entry-a's save", true);
    expect(game.count("entry-a", "s1e2")).toBe(0);
    await makePress(game, "unwatch entry-a s1e1");
    await makePress(game, "mark season 1 of entry-a");
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(0);
    await makePress(game, "answer entry-a", true);
    expect(game.count("entry-a", "s1e1")).toBe(1);
    expect(game.count("entry-a", "s1e2")).toBe(1);
  });

  it.each(["first", "second"] as const)(
    "ticks once after two lost stroke replies when only the %s stroke committed",
    async (committed) => {
      const game = world(() => 0, true);
      const act = (name: string, answer = false) => makePress(game, name, answer);

      await act("paint entry-a s1e2 to s1e2");
      await act(committed === "first" ? "commit entry-a's save and lose its answer" : "lose entry-a's save", true);
      await act("paint entry-a s1e2 to s1e3");
      await act(committed === "second" ? "commit entry-a's save and lose its answer" : "lose entry-a's save", true);
      expect(game.count("entry-a", "s1e2")).toBe(1);
      expect(game.count("entry-a", "s1e3")).toBe(committed === "first" ? 0 : 1);

      await act("tick entry-a s1e2");
      await act("answer entry-a", true);
      expect(game.count("entry-a", "s1e2")).toBe(1);
      await act("bar undo");
      await act("answer entry-a", true);
      expect(game.count("entry-a", "s1e2")).toBe(0);
      expect(game.count("entry-a", "s1e3")).toBe(committed === "first" ? 0 : 1);
    },
  );

  it("shows what the server has, with the unanswered presses written into it", async () => {
    const only = process.env.WATCH_STORE_SEED;
    // A mistyped seed would otherwise run some other one, and pass.
    if (only) expect(only).toMatch(/^\d+$/);
    const seeds = only ? [Number(only)] : Array.from({ length: SEEDS }, (_, index) => index + 1);
    console.log(`Watch store seeds: ${seeds[0]} to ${seeds.at(-1)}`);

    const failed = [];
    const seen = new Set<string>();
    for (const seed of seeds) {
      const game = await play(seed);
      for (const one of game.seen) seen.add(one);
      if (game.wrong !== null) failed.push(game);
    }

    const shortest = failed.toSorted((a, b) => a.made.length - b.made.length)[0];
    expect(
      failed.map((game) => game.seed),
      shortest &&
        `${failed.length} seeds fail. Seed ${shortest.seed}: ${shortest.wrong}, after\n  ${shortest.made.join("\n  ")}\n`,
    ).toEqual([]);

    // The seeds made every kind of press, or passing would say little.
    if (only) return;
    const kinds = [
      "tick",
      "rewatch",
      "unwatch",
      "menu undo",
      "bar undo",
      "also mark",
      "mark season",
      "stroke",
      "stroke undo",
      "read",
      "answer",
      "press after a newer read",
      "read without names",
      "fewer, unnamed",
      "as many, unnamed",
      "more, unnamed",
      "undo without a name",
      "bulk mark while saving",
      "two titles saving",
      "lose",
      "answer lost",
      "try again",
      "retry undo",
      "lost second bulk press",
      "bulk alert",
      "bulk alert taken down",
      "mark lost after its watch was taken away",
      "stop",
      "start again",
      "try stopped again",
      "a mark takes a stop alert down",
      "an unwatch takes a bulk alert down",
      "an undo takes a bulk alert down",
    ];
    expect(kinds.filter((kind) => !seen.has(kind))).toEqual([]);
  }, 60_000);
});

/**
 * Every order of *Rewatch*, *Undo*, *Unwatch*, *Mark season* and *Try again* on one episode, not a
 * sample.
 *
 * Covered: 0 to 3 watches to start with; a *Rewatch*, or a *Mark season* from none, then more steps
 * up to `ORDER_STEPS`, at most `ORDER_PRESSES` of them presses. A step is a press the page offers,
 * or the answer to the oldest save, as `inTurn` sends them. An answer is saved, lost after saving,
 * or never sent; one that comes after a later press is late. *Try again* is tried on each alert that
 * has one. What is still out at the end is saved.
 * With no watch on screen the *Rewatch* is the row's tick, which the store tells by the count.
 * *Mark season* is offered only then, over this episode alone.
 *
 * Not covered: strokes, a second episode, a double press of a tick (the seeds above and
 * `tests/watch-marks.test.ts` have those), and longer orders but for the ones in the second test.
 *
 * The watches are compared with its presses done one at a time on a server of their own, where a
 * press is the same watch as the last one like it that isn't known to be saved, unless an *Undo* or
 * *Unwatch* not known to be lost was pressed between. The alerts are compared after each answer.
 */
const ORDER_STEPS = 7;
const ORDER_PRESSES = 4;
const UNDONE_STEPS = 10;
const UNDONE_PRESSES = 5;
const ANSWERS = ["saved", "answer lost", "never sent"];
const ONE_EPISODE = [{ id: "episode", seasonNo: 1, episodeNo: 1 }];

async function playOrder(start: number, order: readonly string[], most = ORDER_PRESSES) {
  const server = fake.createServer();
  const oneAtATime = fake.createServer();
  for (let count = 0; count < start; count += 1) {
    fake.recordWatch(server, "entry", "episode", `older-${count}`);
    fake.recordWatch(oneAtATime, "entry", "episode", `older-${count}`);
  }
  const on: WatchSubject = { libraryEntryId: "entry", episodeId: "episode" };
  const names = { title: "entry", episode: "episode" };

  interface Watch {
    readonly name: string;
    readonly tick: boolean;
    /** The keys the store has asked for it under. */
    readonly keys: Set<string>;
    saved: boolean;
  }
  interface Made {
    /** The watch a press of this episode asked for. */
    readonly watch?: Watch;
    readonly removal?: "Undo" | "Unwatch";
    readonly target?: fake.WatchTarget;
    /** For a *Mark season*: the key its watch would be stored under. */
    bulkKey?: string;
    undoSettled?: boolean;
    readonly apply: (to: fake.FakeServer) => void;
    fate: "out" | "saved" | "lost";
  }
  const made: Made[] = [];
  let out: { made: Made; write(): void; answer(outcome: TitleWriteOutcome): void }[] = [];
  let pressed: Made;
  const hold = (write: () => void) =>
    new Promise<TitleWriteOutcome>((answer) => out.push({ made: pressed, write, answer }));
  const unused = () => Promise.reject(new Error("not pressed here"));

  let minted = 0;
  const failures = createWriteFailureStore();
  const store = createWatchMarks({
    writer: {
      record: (p) => {
        pressed.watch!.keys.add(p.sourceKey);
        return hold(() => fake.recordWatch(server, "entry", "episode", p.sourceKey, p.onlyIfUnwatched));
      },
      undo: (p) => {
        const modelTarget = pressed.target;
        const key = modelTarget?.slice(4);
        const mark = made.find((one) => one.watch?.name === key);
        const wanted = mark ? `app:${[...mark.watch!.keys][0]}` : modelTarget;
        if (p.target !== wanted) wrongTarget ??= `Undo sent ${p.target}, expected ${wanted}`;
        return hold(() => fake.undoWatch(server, "entry", "episode", p.target));
      },
      remove: () => hold(() => fake.unwatch(server, "entry", "episode")),
      recordUpTo: (p) => {
        pressed.bulkKey = `${p.sourceKey}:episode`;
        return hold(() =>
          fake.markWatchedUpTo(server, ONE_EPISODE, "entry", "episode", p.sourceKey));
      },
      undoUpTo: unused,
      setStopped: unused,
    },
    failures,
    mintKey: () => `key-${(minted += 1)}`,
  });
  store.subscribe(
    on,
    { watched: start > 0, watches: start, phase: start > 0 ? "settled" : "unwatched", pending: false,
      watchTargets: fake.episodeReading(server, "entry", "episode").watchTargets },
    () => {},
  );
  const watches = () => store.read(on)!.watches;
  const alerts = () => failures.get().filter((one) => one.retry);
  const about = new Map<string, Made>();

  /* The model: what the server had at the last answered save, and which alerts should be up. */
  let confirmed = fake.copyOf(server);
  let answered = fake.copyOf(server);
  const lost = new Set<Watch>();
  /** The keys of lost *Mark season*s, while its alert should be up. */
  const bulkLost = new Set<string>();
  const undoLost = new Set<fake.WatchTarget>();
  let unwatchLost = false;
  const listed = (sourceKey: string) => answered.rows.some((row) => row.sourceKey === sourceKey);
  let secondBulkLost = false;
  let lostAfterTaken = false;
  let wrongAlerts: string | null = null;
  let wrongTarget: string | null = null;
  let wrongView: string | null = null;

  function press(one: Omit<Made, "fate">, run: () => void) {
    pressed = { ...one, fate: "out" };
    made.push(pressed);
    run();
  }
  function pressMark(watch: Watch, run: () => void) {
    const { name, tick } = watch;
    press({ watch, apply: (to) => fake.recordWatch(to, "entry", "episode", name, tick) }, run);
  }
  function pressBulk(run: () => void) {
    const apply = (to: fake.FakeServer) => {
      const name = bulk.bulkKey!.slice(0, -":episode".length);
      fake.markWatchedUpTo(to, ONE_EPISODE, "entry", "episode", name);
    };
    press({ apply }, run);
    const bulk = pressed;
  }
  function pressUndo(target: fake.WatchTarget, run: () => void) {
    press({ target, removal: "Undo", apply: (to) => fake.undoWatch(to, "entry", "episode", target) }, run);
  }
  function shown() {
    const expected = fake.copyOf(confirmed);
    for (const { made: later } of out) later.apply(expected);
    return fake.episodeReading(expected, "entry", "episode");
  }
  function checkView() {
    const expected = shown().watches;
    if (watches() !== expected) wrongView ??= `the screen shows ${watches()}, expected ${expected}`;
  }

  function model(save: Made, saved: boolean) {
    const takes = (later: Made, target: fake.WatchTarget) =>
      later.removal === "Unwatch" || later.target === target;
    if (saved) {
      if (save.watch) save.watch.saved = true;
      if (save.bulkKey) {
        bulkLost.clear();
        for (const one of lost) if (one.tick && !out.some((o) => o.made.watch === one)) one.saved = true;
      }
      if (save.removal === "Unwatch" || (save.removal === "Undo" && server.rows.length === 0)) {
        unwatchLost = false;
        // Asked for after the newest *Mark season*, it takes that one's alert too.
        if (made.indexOf(save) > made.findLastIndex((one) => one.bulkKey)) bulkLost.clear();
      }
      const targets = new Set(confirmed.rows.map(fake.targetOf));
      for (const target of undoLost) {
        if (!targets.has(target)) {
          undoLost.delete(target);
          for (const { made: later } of out) if (later.target === target) later.undoSettled = true;
        }
      }
      if (save.target) {
        for (const { made: later } of out) if (later.target === save.target) later.undoSettled = true;
      }
    } else {
      if (save.watch) {
        lost.add(save.watch);
        // Saved by an earlier attempt, then taken away: this one was its only way back.
        const expected = fake.copyOf(confirmed);
        for (const { made: later } of out) later.apply(expected);
        if (
          save.watch.saved && ![...save.watch.keys].some(listed) &&
          !(save.watch.tick && expected.rows.length > 0) &&
          !out.some(({ made: later }) => later.watch === save.watch || takes(later, `app:${save.watch!.name}`))
        ) {
          save.watch.saved = false;
          lostAfterTaken = true;
        }
      }
      if (save.removal === "Unwatch") unwatchLost = true;
      if (save.target && !save.undoSettled) undoLost.add(save.target);
      if (save.bulkKey) {
        if (made.some((one) => one !== save && one.bulkKey && made.indexOf(one) < made.indexOf(save))) {
          secondBulkLost = true;
        }
        const expected = fake.copyOf(confirmed);
        for (const { made: later } of out) later.apply(expected);
        if (expected.rows.length === 0 && !out.some((one) => takes(one.made, `app:${save.bulkKey}`))) {
          bulkLost.add(save.bulkKey);
        }
      }
    }
    for (const one of lost) {
      if (!out.some((o) => o.made.watch === one) && [...one.keys].some(listed)) one.saved = true;
    }
    if ([...bulkLost].some(listed)) bulkLost.clear();
  }

  async function answer(how: string) {
    const [save, ...rest] = out;
    out = rest;
    if (how !== "never sent") {
      save.write();
      save.made.apply(oneAtATime);
    }
    save.made.fate = how === "saved" ? "saved" : "lost";
    if (how === "saved") {
      confirmed = fake.copyOf(oneAtATime);
      answered = fake.copyOf(server);
    }
    model(save.made, how === "saved");
    const before = new Set(alerts().map((one) => one.id));
    save.answer(how === "saved"
      ? { ok: true, state: "watching", stateReadAt: 1, episodeWatches: [fake.episodeReading(server, "entry", "episode")] }
      : { ok: false, reference: null });
    await flush();
    for (const { id } of alerts()) if (!before.has(id)) about.set(id, save.made);

    const up = failures.get().map((one) => one.episode!).sort().join();
    const should = [
      ...[...lost].filter((one) => !one.saved).map(() => "episode"),
      ...(bulkLost.size > 0 ? ["bulk"] : []),
      ...[...undoLost].map(() => "Undo"),
      ...(unwatchLost ? ["Unwatch"] : []),
    ].sort().join();
    if (up !== should) wrongAlerts ??= `the alerts are [${up}], not [${should}]`;
    checkView();
    return how === "saved";
  }

  for (const step of order) {
    if (step === "Rewatch") {
      const tick = watches() === 0;
      const since = made.slice(made.findLastIndex((one) => one.removal && one.fate !== "lost") + 1);
      const same = since.findLast(({ watch }) => watch && !watch.saved && watch.tick === tick);
      pressMark(same?.watch ?? { name: `watch-${made.length}`, tick, keys: new Set(), saved: false }, () =>
        void store.rewatch(on, names));
    } else if (step === "Mark season") {
      pressBulk(() => void store.markUpTo(on, [on], { title: "entry", episode: "bulk" }));
    } else if (step === "Undo") {
      const target = shown().watchTargets.at(-1)!;
      pressUndo(target, () =>
        void store.undo(on, { title: "entry", episode: "Undo" }));
    } else if (step === "Unwatch") {
      press({ removal: "Unwatch", apply: (to) => fake.unwatch(to, "entry", "episode") }, () =>
        void store.unwatch(on, { title: "entry", episode: "Unwatch" }));
    } else if (step.startsWith("Try again")) {
      const alert = alerts()[Number(step.at(-1)) - 1];
      const { watch, target } = about.get(alert.id)!;
      if (target) pressUndo(target, alert.retry!);
      else if (watch) pressMark(watch, alert.retry!);
      else pressBulk(alert.retry!);
    } else {
      await answer(step);
    }
    checkView();
  }

  const next = [
    "Rewatch",
    ...(watches() > 0 ? ["Undo", "Unwatch"] : ["Mark season"]),
    ...alerts().map((_, index) => `Try again ${index + 1}`),
  ].filter(() => made.length < most);
  if (out.length > 0) next.push(...ANSWERS);

  let lastSaved = order.at(-1) === "saved";
  while (out.length > 0) lastSaved = await answer("saved");
  const wrong = server.rows.length !== oneAtATime.rows.length
    ? `${server.rows.length} watches, not ${oneAtATime.rows.length}`
    : wrongTarget ?? wrongAlerts ?? wrongView ??
      // After a lost answer the page can't know what the server has.
      (lastSaved && watches() !== server.rows.length
        ? `the screen shows ${watches()}, not ${server.rows.length}`
        : null);
  return { next, wrong, secondBulkLost, lostAfterTaken };
}

describe("the watch store, pressed in every order", () => {
  it.each([
    [2, ["Rewatch", "never sent", "Undo", "answer lost", "Undo", "saved"]],
    [2, ["Undo", "answer lost", "Try again 1", "saved"]],
    [2, ["Undo", "Undo", "saved", "saved"]],
    [2, ["Undo", "saved", "Undo", "saved"]],
    [2, ["Rewatch", "Undo", "never sent", "saved"]],
    [0, ["Mark season", "Rewatch", "Undo", "never sent", "saved", "saved"]],
  ] as const)("keeps the other watches from %i when the presses are %j", async (start, order) => {
    expect((await playOrder(start, order)).wrong).toBeNull();
  });

  it.each([0, 1, 2, 3])("ends as the presses done one at a time do, from %i watches", async (start) => {
    const failed: string[] = [];
    let orders = start === 0 ? [["Rewatch"], ["Mark season"]] : [["Rewatch"]];
    let played = 0;
    let secondBulkLost = 0;
    for (let steps = 1; steps <= ORDER_STEPS; steps += 1) {
      const longer: string[][] = [];
      for (const order of orders) {
        const game = await playOrder(start, order);
        played += 1;
        if (game.secondBulkLost) secondBulkLost += 1;
        if (game.wrong) failed.push(`${order.join(", ")}: ${game.wrong}`);
        if (steps < ORDER_STEPS) for (const step of game.next) longer.push([...order, step]);
      }
      orders = longer;
    }
    console.log(
      `Watch store orders from ${start}: ${played}, ${secondBulkLost} with a second Mark season lost, ${failed.length} wrong`,
    );
    // The search reached the case it is here for: it takes four presses from none.
    if (start === 0) expect(secondBulkLost).toBeGreaterThan(0);
    expect(failed.slice(0, 5), `${failed.length} of ${played} orders end wrong`).toEqual([]);
  }, 60_000);

  /* A mark that is saved, taken away by an *Undo*, and then lost when it is tried again takes eight
     steps, and ten with a *Mark season* among them. So these orders all open with its first four. */
  it.each([0, 1])("ends right when a lost mark is pressed again and undone, from %i watches", async (start) => {
    const failed: string[] = [];
    let orders = [["Rewatch", "never sent", "Rewatch", "Undo"]];
    let played = 0;
    let lostAfterTaken = 0;
    const lateSeason = ["Mark season", "Try again 1", "saved", "saved", "never sent", "never sent"];
    let sawLateSeason = false;
    for (let steps = 4; steps <= UNDONE_STEPS; steps += 1) {
      const longer: string[][] = [];
      for (const order of orders) {
        const game = await playOrder(start, order, UNDONE_PRESSES);
        played += 1;
        if (game.lostAfterTaken) lostAfterTaken += 1;
        if (order.slice(4).join() === lateSeason.join()) sawLateSeason = true;
        if (game.wrong) failed.push(`${order.join(", ")}: ${game.wrong}`);
        if (steps < UNDONE_STEPS) for (const step of game.next) longer.push([...order, step]);
      }
      orders = longer;
    }
    console.log(
      `Watch store orders after an Undo from ${start}: ${played}, ${lostAfterTaken} with a mark lost after it was taken away, ${failed.length} wrong`,
    );
    expect(lostAfterTaken).toBeGreaterThan(0);
    // *Mark season* is offered only while the episode shows unwatched.
    expect(sawLateSeason).toBe(start === 0);
    expect(failed.slice(0, 5), `${failed.length} of ${played} orders end wrong`).toEqual([]);
  }, 60_000);
});
