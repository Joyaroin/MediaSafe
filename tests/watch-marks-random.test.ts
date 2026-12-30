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
 * into a copy of them, in the order they were made.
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

/** One save the store has asked for and not yet heard about. */
interface Unanswered {
  readonly params: object;
  readonly title: string;
  write(server: fake.FakeServer): void;
}

interface Press {
  readonly kind: string;
  readonly name: string;
  run(): void;
}

const key = (title: string, episode: string) => `${title}|${episode}`;

/** Lets every promise a press or an answer set off run. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

function world(draw: Draw) {
  const server = fake.createServer();
  /** Saves not yet answered, in the order they were pressed. */
  let out: Unanswered[] = [];
  let sent: Sent[] = [];
  /** Episodes a press has touched: from then on the store ignores a server read of them. */
  const written = new Set<string>();
  /** Episodes a newer read changed before any press on them. */
  const reread = new Set<string>();
  const seen = new Set<string>();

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
  function noted<Params extends { readonly libraryEntryId: string }>(
    send: (params: Params) => Promise<TitleWriteOutcome>,
    write: (server: fake.FakeServer, params: Params) => void,
  ) {
    return (params: Params) => {
      const title = params.libraryEntryId;
      out.push({ params, title, write: (to) => write(to, params) });
      return send(params);
    };
  }
  const writer: WatchWriter = {
    record: noted(
      turns.record,
      (to, p) => fake.recordWatch(to, p.libraryEntryId, p.episodeId!, p.sourceKey),
    ),
    remove: noted(turns.remove, (to, p) => fake.unwatch(to, p.libraryEntryId, p.episodeId!)),
    undo: noted(turns.undo, (to, p) => fake.undoWatch(to, p.libraryEntryId, p.episodeId!)),
    recordUpTo: noted(
      turns.recordUpTo,
      (to, p) =>
        fake.markWatchedUpTo(to, EPISODES, p.libraryEntryId, p.upToEpisodeId, p.sourceKey),
    ),
    undoUpTo: noted(turns.undoUpTo, (to, p) =>
      fake.undoMarkWatchedUpTo(to, p.libraryEntryId, p.sourceKey),
    ),
    setStopped: turns.setStopped,
  };

  let minted = 0;
  const failures = createWriteFailureStore();
  const marks = createWatchMarks({ writer, failures, mintKey: () => `key-${(minted += 1)}` });

  const subject = (title: string, episode: string): WatchSubject => ({
    libraryEntryId: title,
    episodeId: episode,
  });
  const naming = (title: string, episode: string) => ({ title, episode });

  /** A surface showing this episode, rendered from a read of the server as it is now. */
  function read(title: string, episode: string) {
    const watches = fake.countOf(server, title, episode);
    marks.subscribe(
      subject(title, episode),
      { watched: watches > 0, watches, phase: watches > 0 ? "settled" : "unwatched", pending: false },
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
    for (const one of out) one.write(after);
    return after;
  }

  function markUpTo(title: string, through: string, covered: readonly string[]) {
    if (marks.saving(title)) seen.add("bulk mark while saving");
    const throughEpisode = EPISODES.find((episode) => episode.id === through)!;
    for (const episode of EPISODES) {
      if (episode.seasonNo <= 0) continue;
      const atOrBefore =
        episode.seasonNo < throughEpisode.seasonNo ||
        (episode.seasonNo === throughEpisode.seasonNo && episode.episodeNo <= throughEpisode.episodeNo);
      if (atOrBefore) touch(title, episode.id);
    }
    return marks.markUpTo(
      subject(title, through),
      covered.map((episode) => subject(title, episode)),
      naming(title, through),
    );
  }

  /** `use-watch-mark.ts`'s `attempt`. *Also mark* covers what was unwatched as it was pressed. */
  function tick(title: string, episode: EpisodeDetail) {
    touch(title, episode.id);
    void marks.mark(subject(title, episode.id), naming(title, episode.id), () => {
      const press = beginBar();
      return () =>
        press.show({
          undo: () => void marks.undo(subject(title, episode.id), naming(title, episode.id)),
          also: { title, through: episode.id },
        });
    });
  }

  /** A painted stroke and its Undo bar. */
  function stroke(title: string, through: string, covered: readonly string[]) {
    const offer = beginBar();
    const pressing = markUpTo(title, through, covered);
    offer.show({
      undo: () =>
        void pressing.then((press) => {
          if (press === null) return undefined;
          seen.add("stroke undo");
          return marks.undoUpTo(press, naming(title, through));
        }),
    });
    void pressing.then((press) => {
      if (press === null) offer.dismiss();
    });
  }

  function presses(): Press[] {
    const list: Press[] = [];
    const add = (kind: string, name: string, run: () => void) => list.push({ kind, name, run });

    for (const title of TITLES) {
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
            void marks.mark(on, names);
          });
          add("unwatch", `unwatch ${at}`, () => {
            touch(title, episode.id);
            void marks.unwatch(on, names);
          });
          add("menu undo", `menu undo ${at}`, () => {
            touch(title, episode.id);
            void marks.undo(on, names);
          });
        }
        add("read", `newer read of ${at}`, () => {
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
          read(title, episode.id);
        });
      }

      for (const season of SEASONS) {
        const target = seasonMarkTarget(live, season, TODAY);
        if (target !== null) {
          const covered = target.covered.map((one) => one.id);
          add("mark season", `mark season ${season} of ${title}`, () => {
            void markUpTo(title, target.through.id, covered);
          });
        }

        const rows = live.filter((one) => one.seasonNo === season);
        const start = rows.findIndex((one) => paintStartsOn(one, marks.saving(title)));
        if (start < 0) continue;
        for (let to = start; to <= lastPaintable(rows, start, TODAY); to += 1) {
          const through = rows[to];
          const covered = (coveredUpTo(live, through) ?? [through]).map((one) => one.id);
          add("stroke", `paint ${title} ${rows[start].id} to ${through.id}`, () =>
            stroke(title, through.id, covered),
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
            void markUpTo(also.title, also.through, earlier);
          });
        }
      }
    }

    for (const failure of failures.get()) {
      if (!failure.retry) continue;
      // The alert stays up while the save is tried again, so it can be pressed twice.
      add("try again", `try again ${failure.title} ${failure.episode}`, failure.retry);
    }

    return list;
  }

  /** Answers one title's oldest save; two titles answer in either order. */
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
          save.write(server);
          request.answer({ ok: true, state: "watching", stateReadAt: (minted += 1) });
        },
      };
      const lost: Press = {
        kind: "lose",
        name: `lose ${title}'s save`,
        run() {
          take();
          request.drop("never reached the server");
        },
      };
      const answerLost: Press = {
        kind: "answer lost",
        name: `commit ${title}'s save and lose its answer`,
        run() {
          take().write(server);
          request.drop("answer lost");
        },
      };
      return [lands, lands, lands, lost, answerLost];
    });
  }

  /** The first episode that shows something else than it should, in words. */
  function wrong(): string | null {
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
    return null;
  }

  return {
    presses,
    answers,
    wrong,
    seen,
    unanswered: () => out.length,
    titlesOut: () => sent.length,
  };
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
      "bulk mark while saving",
      "two titles saving",
      "lose",
      "answer lost",
      "try again",
    ];
    expect(kinds.filter((kind) => !seen.has(kind))).toEqual([]);
  }, 60_000);
});
