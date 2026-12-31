import { describe, expect, it } from "vitest";

import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import {
  createWatchMarks,
  inTurn,
  type WatchMarkSeed,
  type WatchMarkView,
  type WatchSubject,
  type WatchWriter,
} from "@/app/(signed-in)/library/watch-marks";
import { settleWhenDrawn } from "@/app/(signed-in)/library/watch-mark-motion";
import { createWriteFailureStore } from "@/errors/write-failure";

import * as fake from "./support/fake-watch-server";

/**
 * One outstanding write per episode, however many surfaces are showing it — issue #103,
 * against `app/(signed-in)/library/watch-marks.ts`.
 *
 * ── Why this is where the coverage goes ──────────────────────────────────────────────
 *
 * The store is the whole of the write: the key, the rollback and the toast. `useWatchMark`
 * is a `useSyncExternalStore` binding over it and its callers are markup, so a test that
 * rendered components would spend its weight on wiring and reach none of the properties
 * #103 is about. Everything below drives the store directly, with two subscribers
 * standing in for any two surfaces that end up showing the same episode at once — the
 * desktop TONIGHT row and the programme note were the pair that motivated the fix, and
 * issue #136 deleted the row, but the property under test was never about that specific
 * pair: it is that *whichever* surfaces share an episode agree, which two bare
 * subscribers prove without needing a real second caller mounted to stand for one.
 *
 * ── What "one row" means here ────────────────────────────────────────────────────────
 *
 * This file never reaches Postgres, so it does not count rows; it counts **distinct
 * idempotency keys**, which is the thing the browser controls. That one key means one row
 * is `UNIQUE (user_id, source, source_key)` plus `onConflictDoNothing`, and it is proved
 * against real Postgres by `tests/watch-idempotency.test.ts` — *"is a no-op on a retry —
 * the same key twice is one row"* — which this leans on rather than restates.
 *
 * ── No network, no server, no clock ──────────────────────────────────────────────────
 *
 * `createWatchMarks` takes its writer, its toast store and its key mint, so every write
 * here is a promise this file resolves by hand. That is what makes *while the first is
 * still in flight* a thing a test can express at all.
 */

const SAVED = { ok: true, state: "watching", stateReadAt: 1 } as const;

const EPISODE: WatchSubject = { libraryEntryId: "entry-1", episodeId: "episode-1" };
const NAMING = { title: "Better Call Saul", episode: "Season 1, Episode 2 — Mijo" };

/** What every surface but the programme note's seeds an episode with. */
const UNWATCHED: WatchMarkView = {
  watched: false,
  watches: 0,
  phase: "unwatched",
  pending: false,
};

/** An episode the server already knows this account has watched. */
const WATCHED: WatchMarkView = {
  watched: true,
  watches: 1,
  phase: "settled",
  pending: false,
};

function harness() {
  /** Every `sourceKey` the writer was handed, in order — the file's central assertion. */
  const recorded: string[] = [];
  const answerRecord: Array<(outcome: TitleWriteOutcome) => void> = [];
  const answerRemove: Array<(outcome: TitleWriteOutcome) => void> = [];
  /** Every *watched up to here* press the writer was handed — issue #196. */
  const upTo: Array<{
    readonly libraryEntryId: string;
    readonly upToEpisodeId: string;
    readonly sourceKey: string;
  }> = [];
  const answerUpTo: Array<
    (outcome: TitleWriteOutcome) => void
  > = [];
  const undoTargets: Array<fake.WatchTarget | undefined> = [];
  const answerUndo: Array<(outcome: TitleWriteOutcome) => void> = [];
  /** Every stroke Undo the writer was handed — issue #408. */
  const undoneUpTo: Array<{ readonly libraryEntryId: string; readonly sourceKey: string }> = [];
  const answerUndoUpTo: Array<(outcome: TitleWriteOutcome) => void> = [];
  let minted = 0;

  const failures = createWriteFailureStore();
  const marks = createWatchMarks({
    writer: {
      record(params) {
        recorded.push(params.sourceKey);
        return new Promise((resolve) => answerRecord.push(resolve));
      },
      remove() {
        return new Promise((resolve) => answerRemove.push(resolve));
      },
      /* Undo is a different write (`db/access.ts`'s `undoWatch` — one row, not all of
         them), and it queues on its own answers so a test can hold one open without
         holding the other. */
      undo({ target }) {
        undoTargets.push(target);
        return new Promise((resolve) => answerUndo.push(resolve));
      },
      recordUpTo(params) {
        upTo.push(params);
        return new Promise((resolve) => answerUpTo.push(resolve));
      },
      undoUpTo(params) {
        undoneUpTo.push(params);
        return new Promise((resolve) => answerUndoUpTo.push(resolve));
      },
      async setStopped() {
        throw new Error("Unexpected Stop or Pick up press");
      },
    },
    failures,
    // A counter rather than a uuid, for the same reason the toast store uses one: a test
    // can read the sequence, and "the second press minted a second key" is then a
    // statement about a value rather than about two opaque strings differing.
    mintKey: () => `key-${(minted += 1)}`,
  });

  /** A surface showing this episode: what it renders, and how often it was told to. */
  function surface(subject: WatchSubject, initial: WatchMarkSeed = UNWATCHED) {
    let renders = 0;
    const watchTargets = initial.watchTargets ?? Array.from({ length: initial.watches },
      (_, index) => `id:seed-${index}` as const);
    const unsubscribe = marks.subscribe(subject, { ...initial, watchTargets }, () => {
      renders += 1;
    });
    return {
      unsubscribe,
      get renders() {
        return renders;
      },
      view: () => marks.read(subject),
    };
  }

  return {
    marks,
    failures,
    recorded,
    answerRecord,
    answerRemove,
    answerRemoveOne: answerUndo,
    undoTargets,
    upTo,
    answerUpTo,
    undoneUpTo,
    answerUndoUpTo,
    surface,
  };
}

/** The one lost write on screen, or `undefined` — the toast's own view of the world. */
function onlyToast(failures: ReturnType<typeof createWriteFailureStore>) {
  const raised = failures.get();
  expect(raised.length).toBeLessThanOrEqual(1);
  return raised[0];
}

describe("one outstanding write per episode", () => {
  it("gives two surfaces showing the same episode one key, not one each", async () => {
    const { marks, recorded, answerRecord, surface } = harness();
    // Two separate objects naming the same episode — the desktop's two surfaces do not
    // share a props object either, and identity by value is what makes them one mark.
    const row = surface({ libraryEntryId: "entry-1", episodeId: "episode-1" });
    const note = surface({ libraryEntryId: "entry-1", episodeId: "episode-1" });

    const fromTheRow = marks.mark(EPISODE, NAMING);
    // The press on the second surface, while the first is still on the wire.
    const fromTheNote = marks.mark(EPISODE, NAMING);

    expect(recorded).toEqual(["key-1", "key-1"]);

    answerRecord[0](SAVED);
    answerRecord[1](SAVED);
    await Promise.all([fromTheRow, fromTheNote]);

    // Two presses, two requests, one key — so one row, per `tests/watch-idempotency.test.ts`.
    expect(new Set(recorded).size).toBe(1);
    // And both surfaces are struck, without either one reloading anything.
    expect(row.view()).toMatchObject({ watched: true, pending: false });
    expect(note.view()).toBe(row.view());
    expect(row.renders).toBeGreaterThan(0);
    expect(note.renders).toBeGreaterThan(0);
  });

  it("mints a key only when nothing is outstanding, and keeps it until the write lands", async () => {
    const { marks, recorded, answerRecord, surface } = harness();
    surface(EPISODE);

    const lost = marks.mark(EPISODE, NAMING);
    answerRecord[0]({ ok: false, reference: "ref-1" });
    await lost;

    // The failure did not clear it: the write is still outstanding, whatever route comes
    // back to it next.
    const again = marks.mark(EPISODE, NAMING);
    answerRecord[1](SAVED);
    await again;

    expect(recorded).toEqual(["key-1", "key-1"]);
  });

  it("mints a new key for a deliberate rewatch made after the previous write settled", async () => {
    const { marks, recorded, answerRecord, surface } = harness();
    surface(EPISODE);

    const first = marks.mark(EPISODE, NAMING);
    answerRecord[0](SAVED);
    await first;

    // A different gesture entirely — nothing is outstanding by now, so this is a watch of
    // its own and must be a second row. 1,156 of these are already in the library.
    const rewatch = marks.mark(EPISODE, NAMING);
    answerRecord[1](SAVED);
    await rewatch;

    expect(recorded).toEqual(["key-1", "key-2"]);
  });

  it("keeps episodes and films apart, so one entry's marks never share a key", async () => {
    const { marks, recorded, answerRecord, surface } = harness();
    const otherEpisode: WatchSubject = {
      libraryEntryId: "entry-1",
      episodeId: "episode-2",
    };
    const film: WatchSubject = { libraryEntryId: "entry-1", episodeId: null };
    surface(EPISODE);
    surface(otherEpisode);
    surface(film);

    const marking = [
      marks.mark(EPISODE, NAMING),
      marks.mark(otherEpisode, NAMING),
      marks.mark(film, { title: "Heat" }),
    ];
    answerRecord.forEach((answer) => answer(SAVED));
    await Promise.all(marking);

    expect(recorded).toEqual(["key-1", "key-2", "key-3"]);
  });
});

describe("a lost write, across surfaces", () => {
  it("raises one toast however many surfaces the reader pressed", async () => {
    const { marks, failures, answerRecord, surface } = harness();
    surface(EPISODE);
    surface(EPISODE);

    const fromTheRow = marks.mark(EPISODE, NAMING);
    answerRecord[0]({ ok: false, reference: "ref-1" });
    await fromTheRow;

    const fromTheNote = marks.mark(EPISODE, NAMING);
    answerRecord[1]({ ok: false, reference: "ref-2" });
    await fromTheNote;

    // A second failed attempt has nothing new to say, and a stack of identical toasts
    // buries the title that was lost (`AGENTS.md`).
    expect(failures.get()).toHaveLength(1);
    expect(onlyToast(failures)).toMatchObject({ title: NAMING.title, reference: "ref-1" });
  });

  it("puts every surface back to what it showed before the press", async () => {
    const { marks, answerRecord, surface } = harness();
    // A rewatch of an already-watched episode: the appearance a failure has to restore is
    // not the empty one, and getting that wrong would leave a struck row unstruck.
    const row = surface(EPISODE, WATCHED);
    const note = surface(EPISODE, WATCHED);

    const lost = marks.mark(EPISODE, NAMING);
    expect(row.view()).toMatchObject({ phase: "marking", pending: true });

    answerRecord[0]({ ok: false, reference: "ref-1" });
    await lost;

    expect(row.view()).toEqual(WATCHED);
    expect(note.view()).toBe(row.view());
  });

  it("resolves the optimistic state on both surfaces when the toast's retry lands", async () => {
    const { marks, failures, recorded, answerRecord, surface } = harness();
    const row = surface(EPISODE);
    const note = surface(EPISODE);

    const lost = marks.mark(EPISODE, NAMING);
    answerRecord[0]({ ok: false, reference: "ref-1" });
    await lost;

    // Rolled back everywhere, not only on the surface that was pressed.
    expect(row.view()).toEqual(UNWATCHED);
    expect(note.view()).toEqual(UNWATCHED);

    const retry = onlyToast(failures)?.retry;
    expect(retry).toBeTypeOf("function");
    retry?.();
    answerRecord[1](SAVED);
    // The retry is fire-and-forget from the toast's side, so let its promise drain.
    await Promise.resolve();
    await Promise.resolve();

    // The third route back to the same write carried the same key.
    expect(recorded).toEqual(["key-1", "key-1"]);
    expect(failures.get()).toHaveLength(0);
    expect(row.view()).toMatchObject({ watched: true, pending: false });
    expect(note.view()).toBe(row.view());
  });

  it("ignores an attempt that answers after the write it named has landed", async () => {
    const { marks, failures, recorded, answerRecord, surface } = harness();
    const row = surface(EPISODE);

    // The state that opens this: a lost write leaves the key outstanding, the episode
    // back to unwatched, and every route back to that write live at the same time — both
    // surfaces' controls and the toast's *Try again*.
    const lost = marks.mark(EPISODE, NAMING);
    answerRecord[0]({ ok: false, reference: "ref-1" });
    await lost;

    // Two of those routes, pressed in quick succession. Both carry the one key.
    const fromTheToast = marks.mark(EPISODE, NAMING);
    const fromTheRow = marks.mark(EPISODE, NAMING);
    expect(recorded).toEqual(["key-1", "key-1", "key-1"]);

    answerRecord[1](SAVED);
    await fromTheToast;

    // The duplicate now fails, after the write it named has already landed. Reading that
    // as news would put a struck episode back to unwatched and raise a toast whose *Try
    // again* mints a fresh key — a second row against an episode that already has one.
    answerRecord[2]({ ok: false, reference: "ref-2" });
    await fromTheRow;

    expect(row.view()).toMatchObject({ watched: true, pending: false });
    expect(failures.get()).toHaveLength(0);
    expect(new Set(recorded).size).toBe(1);
  });

  it("still reports the failure when the duplicate is the one that answers first", async () => {
    const { marks, failures, answerRecord, surface } = harness();
    const row = surface(EPISODE);

    const first = marks.mark(EPISODE, NAMING);
    const second = marks.mark(EPISODE, NAMING);

    // Nothing has landed yet, so this answer is the only news there is — the guard above
    // must not swallow a genuine loss just because two requests were in flight.
    answerRecord[0]({ ok: false, reference: "ref-1" });
    await first;
    expect(failures.get()).toHaveLength(1);
    expect(row.view()).toMatchObject({ watched: true, watches: 1, pending: true });

    // And the one still on the wire settles it when it lands.
    answerRecord[1](SAVED);
    await second;
    expect(failures.get()).toHaveLength(0);
    expect(row.view()).toMatchObject({ watched: true, pending: false });
  });

  it("leaves the episode unwatched once an unwatch lands, on every surface", async () => {
    const { marks, answerRemove, surface } = harness();
    const row = surface(EPISODE, WATCHED);
    const note = surface(EPISODE, WATCHED);

    const unwatching = marks.unwatch(EPISODE, NAMING);
    // Struck off before the server has answered — the optimistic half.
    expect(row.view()).toMatchObject({ watched: false, pending: true });

    answerRemove[0](SAVED);
    await unwatching;

    // #89 read `watched` and `unwatchable` back off the wire here, because an imported
    // watch or the earlier half of a rewatch could have survived the delete and left the
    // row struck. #145 removes every watch of the episode, so the guess the press made is
    // simply right, and `ok` is all that comes back.
    expect(row.view()).toEqual({ watched: false, watches: 0, phase: "unwatched", pending: false });
    expect(note.view()).toEqual(row.view());
  });

  it("puts a lost unwatch back to struck and names it in a toast that does not expire", async () => {
    const { marks, failures, answerRemove, surface } = harness();
    const row = surface(EPISODE, WATCHED);

    const lost = marks.unwatch(EPISODE, NAMING);
    answerRemove[0]({ ok: false, reference: "ref-1" });
    await lost;

    // Back to exactly the appearance the row had at the moment of the press.
    expect(row.view()).toEqual(WATCHED);
    expect(onlyToast(failures)).toMatchObject({
      title: NAMING.title,
      episode: NAMING.episode,
      reference: "ref-1",
    });
  });

  it("does not let a landed mark take down a lost unwatch's toast", async () => {
    const { marks, failures, answerRecord, answerRemove, surface } = harness();
    surface(EPISODE, WATCHED);

    const lostUnwatch = marks.unwatch(EPISODE, NAMING);
    answerRemove[0]({ ok: false, reference: "ref-1" });
    await lostUnwatch;
    expect(failures.get()).toHaveLength(1);
    // A lost delete is not offered a retry — see `unwatch`'s docblock.
    expect(onlyToast(failures)?.retry).toBeUndefined();

    const rewatch = marks.mark(EPISODE, NAMING);
    answerRecord[0](SAVED);
    await rewatch;

    // The unwatch is still lost, and there is now one more watch than the reader asked
    // for. Resolving here would take the only notice of it off the screen.
    expect(failures.get()).toHaveLength(1);
  });
});

/**
 * *Undo* takes one watch off the count the page has, and the episode is watched only if any
 * are left: the server's own rule (`undoWatch`), so the page says what a reload would.
 */
describe("an Undo is one watch fewer", () => {
  const seen = (watches: number): WatchMarkView => ({
    watched: watches > 0,
    watches,
    phase: watches > 0 ? "settled" : "unwatched",
    pending: false,
  });
  const LOST = { ok: false, reference: "ref-1" } as const;

  it.each([1, 2, 3])("on an episode untouched since the page opened, with %i", async (watches) => {
    const { marks, answerRemoveOne, surface } = harness();
    const row = surface(EPISODE, seen(watches));
    const undoing = marks.undo(EPISODE, NAMING);
    expect(row.view()).toEqual({ ...seen(watches - 1), pending: true });
    answerRemoveOne[0](SAVED);
    await undoing;
    expect(row.view()).toEqual(seen(watches - 1));
  });

  it("goes back to what the row said when it is lost", async () => {
    const { marks, answerRemoveOne, surface } = harness();
    const row = surface(EPISODE, seen(2));
    const undoing = marks.undo(EPISODE, NAMING);
    answerRemoveOne[0](LOST);
    await undoing;
    expect(row.view()).toEqual(seen(2));
  });

  it("twice over a rewatch, from two watches to none", async () => {
    const { marks, answerRecord, answerRemoveOne, surface } = harness();
    const row = surface(EPISODE, seen(1));
    const rewatch = marks.mark(EPISODE, NAMING);
    answerRecord[0](SAVED);
    await rewatch;
    for (const left of [1, 0]) {
      const undoing = marks.undo(EPISODE, NAMING);
      answerRemoveOne.shift()!(SAVED);
      await undoing;
      expect(row.view()).toEqual(seen(left));
    }
  });

  it("keeps the menu's deliberate Rewatch separate from an unanswered tick", async () => {
    const { marks, recorded, answerRecord, surface } = harness();
    const row = surface(EPISODE);
    const tick = marks.mark(EPISODE, NAMING);
    expect(row.view()).toMatchObject({ watches: 1, pending: true });
    const rewatch = marks.rewatch(EPISODE, NAMING);
    expect(recorded).toEqual(["key-1", "key-2"]);
    expect(row.view()).toMatchObject({ watches: 2, pending: true });
    answerRecord[0](SAVED);
    await tick;
    expect(row.view()).toMatchObject({ watches: 2, pending: true });
    answerRecord[1](SAVED);
    await rewatch;
    expect(row.view()).toMatchObject({ watches: 2, pending: false });
  });

  /** The fake's rows of the episode, as an answered save hands them back. */
  function saved(server: fake.FakeServer): TitleWriteOutcome {
    const { libraryEntryId, episodeId } = EPISODE;
    return { ...SAVED, episodeWatches: [fake.episodeReading(server, libraryEntryId, episodeId)] };
  }

  it.each(["saved, its answer lost", "never sent", "still saving"])(
    "counts a Rewatch pressed again from the menu once (the first %s)",
    async (first) => {
      const h = harness();
      const row = h.surface(EPISODE, WATCHED);
      const server = fake.createServer();
      const record = (key: string) =>
        fake.recordWatch(server, EPISODE.libraryEntryId, EPISODE.episodeId!, key);
      record("already-watched");

      const presses = [h.marks.rewatch(EPISODE, NAMING)];
      if (first !== "still saving") {
        if (first !== "never sent") record(h.recorded[0]);
        h.answerRecord[0](LOST);
        await presses[0];
        expect(onlyToast(h.failures)?.retry).toBeTypeOf("function");
      }
      presses.push(h.marks.rewatch(EPISODE, NAMING));
      expect(row.view()).toMatchObject({ watches: 2, pending: true });
      for (const index of first === "still saving" ? [0, 1] : [1]) {
        record(h.recorded[index]);
        h.answerRecord[index](saved(server));
      }
      await Promise.all(presses);

      expect(h.recorded).toEqual(["key-1", "key-1"]);
      expect(fake.countOf(server, EPISODE.libraryEntryId, EPISODE.episodeId!)).toBe(2);
      expect(row.view()).toMatchObject({ watches: 2, pending: false });
      expect(h.failures.get()).toHaveLength(0);
    },
  );

  it.each([
    ["the menu's Undo, saved", "undo", true],
    ["the menu's Undo, still saving", "undo", "later"],
    ["the bar's stroke Undo, saved", "undoUpTo", true],
    ["the bar's stroke Undo, still saving", "undoUpTo", "later"],
  ] as const)("counts a Rewatch after a lost one and %s as a new press", async (_, removal, answered) => {
    const h = harness();
    const row = h.surface(EPISODE, { ...WATCHED, watches: 2 });
    const server = fake.createServer();
    const { libraryEntryId } = EPISODE;
    const episodeId = EPISODE.episodeId!;
    const count = () => fake.countOf(server, libraryEntryId, episodeId);
    fake.recordWatch(server, libraryEntryId, episodeId, "older");
    fake.recordWatch(server, libraryEntryId, episodeId, `stroke:${episodeId}`);

    // The stroke's Undo leaves this one, saved with its answer lost. The menu's takes it back.
    const lost = h.marks.rewatch(EPISODE, NAMING);
    fake.recordWatch(server, libraryEntryId, episodeId, h.recorded[0]);
    h.answerRecord[0](LOST);
    await lost;

    const removing = removal === "undo"
      ? h.marks.undo(EPISODE, NAMING)
      : h.marks.undoUpTo({ libraryEntryId, sourceKey: "stroke", covered: [EPISODE] }, NAMING);
    async function answerRemoval() {
      if (removal === "undo") fake.undoWatch(server, libraryEntryId, episodeId);
      else fake.undoMarkWatchedUpTo(server, libraryEntryId, "stroke");
      (removal === "undo" ? h.answerRemoveOne : h.answerUndoUpTo)[0](saved(server));
      await removing;
      expect(count()).toBe(2);
    }
    if (answered === true) await answerRemoval();
    const again = h.marks.rewatch(EPISODE, NAMING);
    if (answered === "later") await answerRemoval();
    fake.recordWatch(server, libraryEntryId, episodeId, h.recorded[1]);
    h.answerRecord[1](saved(server));
    await again;

    expect(h.recorded).toEqual(["key-1", "key-2"]);
    expect(count()).toBe(3);
    expect(row.view()).toMatchObject({ watches: 3, pending: false });
  });

  it.each(["undo", "unwatch", "undoUpTo"] as const)(
    "counts a lost Rewatch pressed again once when the %s between them was lost too",
    async (removal) => {
      const h = harness();
      const row = h.surface(EPISODE, WATCHED);
      const { libraryEntryId } = EPISODE;
      const lost = h.marks.rewatch(EPISODE, NAMING);
      h.answerRecord[0](LOST);
      await lost;
      const removing = removal === "undoUpTo"
        ? h.marks.undoUpTo({ libraryEntryId, sourceKey: "stroke", covered: [EPISODE] }, NAMING)
        : h.marks[removal](EPISODE, NAMING);
      ({ undo: h.answerRemoveOne, unwatch: h.answerRemove, undoUpTo: h.answerUndoUpTo })[removal][0](LOST);
      await removing;
      const again = h.marks.rewatch(EPISODE, NAMING);
      h.answerRecord[1](SAVED);
      await again;
      expect(h.recorded).toEqual(["key-1", "key-1"]);
      expect(row.view()).toMatchObject({ watches: 2, pending: false });
      expect(h.failures.get().map(({ retry }) => typeof retry)).toEqual([
        removal === "undo" ? "function" : "undefined",
      ]);
    },
  );

  it.each([
    ["Undo saved, Try again still saving", "still saving", 2],
    ["Undo saved, Try again saved with its answer lost", "answer lost", 2],
    ["Undo saved, Try again never sent", "never sent", 2],
    ["two Undos at once, both lost", null, 3],
  ] as const)("counts a lost Rewatch pressed again once after %s", async (_, retried, watches) => {
    const h = harness();
    const row = h.surface(EPISODE, { ...seen(2), watchTargets: ["app:older", "app:newer"] });
    const server = fake.createServer();
    const { libraryEntryId } = EPISODE;
    const episodeId = EPISODE.episodeId!;
    const record = (key: string) => fake.recordWatch(server, libraryEntryId, episodeId, key);
    record("older");
    record("newer");

    const lost = h.marks.rewatch(EPISODE, NAMING);
    if (retried === null) record(h.recorded[0]);
    h.answerRecord[0](LOST);
    await lost;

    if (retried === null) {
      const undoing = [h.marks.undo(EPISODE, NAMING), h.marks.undo(EPISODE, NAMING)];
      expect(h.undoTargets).toEqual(["app:newer", "app:older"]);
      for (const answer of h.answerRemoveOne) answer(LOST);
      await Promise.all(undoing);
      expect(h.failures.get().slice(1).map(({ retry }) => typeof retry)).toEqual(["function", "function"]);
    } else {
      const { retry } = onlyToast(h.failures)!;
      const undoing = h.marks.undo(EPISODE, NAMING);
      fake.undoWatch(server, libraryEntryId, episodeId, h.undoTargets[0]);
      h.answerRemoveOne[0](saved(server));
      await undoing;
      retry!();
      if (retried !== "never sent") record(h.recorded[1]);
      if (retried !== "still saving") h.answerRecord[1](LOST);
      await new Promise((resolve) => setImmediate(resolve));
    }

    const again = h.marks.rewatch(EPISODE, NAMING);
    if (retried === "still saving") h.answerRecord[1](saved(server));
    record(h.recorded.at(-1)!);
    h.answerRecord.at(-1)!(saved(server));
    await again;

    expect(new Set(h.recorded)).toEqual(new Set(["key-1"]));
    expect(fake.countOf(server, libraryEntryId, episodeId)).toBe(watches);
    expect(row.view()).toMatchObject({ watches, pending: false });
    expect(h.failures.get().map(({ retry }) => typeof retry)).toEqual(
      retried === null ? ["function", "function"] : [],
    );
  });

  it("counts a Rewatch after two Undos as a new press when only the first was lost", async () => {
    const { marks, recorded, answerRecord, answerRemoveOne, surface } = harness();
    const row = surface(EPISODE, seen(3));
    const lost = marks.rewatch(EPISODE, NAMING);
    answerRecord[0](LOST);
    await lost;
    const undoing = [marks.undo(EPISODE, NAMING), marks.undo(EPISODE, NAMING)];
    answerRemoveOne[0](LOST);
    await undoing[0];
    answerRemoveOne[1](SAVED);
    await undoing[1];
    const again = marks.rewatch(EPISODE, NAMING);
    answerRecord[1](SAVED);
    await again;
    expect(recorded).toEqual(["key-1", "key-2"]);
    expect(row.view()).toMatchObject({ watches: 3, pending: false });
  });

  it("leaves the row unwatched when a stale Undo bar is pressed after Unwatch", async () => {
    const { marks, answerRemove, undoTargets, surface } = harness();
    const row = surface(EPISODE, seen(1));
    const unwatching = marks.unwatch(EPISODE, NAMING);
    answerRemove[0](SAVED);
    await unwatching;
    await marks.undo(EPISODE, NAMING);
    expect(undoTargets).toEqual([]);
    expect(row.view()).toEqual(seen(0));
  });

  it.each([
    ["both land", [SAVED, SAVED]],
    ["the first is lost", [LOST, SAVED]],
    ["the second is lost", [SAVED, LOST]],
  ] as const)("counts one watch for two attempts at one save (%s)", async (_, answers) => {
    for (const before of [0, 1]) {
      const { marks, answerRecord, answerRemoveOne, surface } = harness();
      const row = surface(EPISODE, seen(before));
      const attempts = [marks.mark(EPISODE, NAMING), marks.mark(EPISODE, NAMING)];
      expect(row.view()).toMatchObject({ watches: before + 1 });
      for (const [index, attempt] of attempts.entries()) {
        answerRecord[index](answers[index]);
        await attempt;
      }
      expect(row.view()).toMatchObject({ watched: true, watches: before + 1 });

      const undoing = marks.undo(EPISODE, NAMING);
      answerRemoveOne[0](SAVED);
      await undoing;
      expect(row.view()).toEqual(seen(before));
    }
  });

  /* The row's menu opens while a save is out, so a press can be made before the last is
     answered. `rows` is what is saved: a landed write changes it as its answer comes. */
  const PRESSES = [
    ["undo", "mark"],
    ["mark", "undo"],
    ["undo", "mark", "undo"],
    ["unwatch", "mark"],
  ] as const;
  const overlaps = PRESSES.flatMap((presses) =>
    [1, 2, 3].flatMap((before) =>
      Array.from({ length: 2 ** presses.length }, (_, bits) => {
        const lands = presses.map((__, index) => (bits >> index) % 2 === 0);
        const said = presses.map((press, index) => `${press} ${lands[index] ? "lands" : "lost"}`);
        return { presses, before, lands, name: `${before}: ${said.join(", ")}` };
      }),
    ),
  );

  it.each(overlaps)("says what is saved, pressed before the last is answered, from $name", async (given) => {
    const { presses, before, lands } = given;
    const forwards = presses.map((_, index) => index);
    for (const order of [forwards, forwards.toReversed()]) {
      const h = harness();
      const { marks, answerRecord, answerRemove, answerRemoveOne, surface } = h;
      const answers = { mark: answerRecord, undo: answerRemoveOne, unwatch: answerRemove };
      const server = fake.createServer();
      const { libraryEntryId, episodeId } = EPISODE;
      for (let index = 0; index < before; index += 1) {
        fake.recordWatch(server, libraryEntryId, episodeId, `earlier-${index}`);
      }
      const row = surface(EPISODE, { ...seen(before), watchTargets: fake.episodeReading(server, libraryEntryId, episodeId).watchTargets });
      const out = presses.map((press) => {
        const ordinaryTick = press === "mark" && !row.view()?.watched;
        const done = marks[press](EPISODE, NAMING);
        const answer = answers[press].at(-1);
        if (press === "mark") {
          const sourceKey = h.recorded.at(-1)!;
          return { done, answer, write: () => fake.recordWatch(server, libraryEntryId, episodeId, sourceKey, ordinaryTick) };
        }
        if (press === "unwatch") return { done, answer, write: () => fake.unwatch(server, libraryEntryId, episodeId) };
        const target = h.undoTargets.at(-1)!;
        expect(target).toBeDefined();
        return { done, answer, write: () => fake.undoWatch(server, libraryEntryId, episodeId, target) };
      });
      for (const index of order) {
        const { done, answer, write } = out[index];
        if (lands[index]) write();
        answer!(lands[index] ? saved(server) : LOST);
        await done;
      }
      marks.settle(EPISODE);
      const rows = fake.countOf(server, libraryEntryId, episodeId);
      expect(row.view(), `answered ${order}`).toEqual(seen(rows));

      // The next Undo starts with the confirmed watches.
      if (rows === 0) continue;
      const undoing = marks.undo(EPISODE, NAMING);
      expect(h.undoTargets.at(-1)).toBe(fake.episodeReading(server, libraryEntryId, episodeId).watchTargets.at(-1));
      answerRemoveOne.at(-1)!(SAVED);
      await undoing;
      expect(row.view()).toEqual(seen(rows - 1));
    }
  });

  it.each([
    ["undo", fake.undoWatch],
    ["unwatch", fake.unwatch],
  ] as const)("counts a fresh mark after a pending %s, even when Rewatch is pressed twice", async (remove, deleteRows) => {
    const h = harness();
    const row = h.surface(EPISODE, WATCHED);
    const server = fake.createServer();
    const { libraryEntryId, episodeId } = EPISODE;
    fake.recordWatch(server, libraryEntryId, episodeId!, "already-watched");

    const first = h.marks.mark(EPISODE, NAMING);
    const undoing = h.marks[remove](EPISODE, NAMING);
    const again = h.marks.mark(EPISODE, NAMING);
    const duplicate = h.marks.mark(EPISODE, NAMING);
    const optimistic = row.view();
    expect(h.recorded).toHaveLength(3);
    expect(optimistic?.pending).toBe(true);

    fake.recordWatch(server, libraryEntryId, episodeId!, h.recorded[0]);
    h.answerRecord[0](SAVED);
    await first;
    deleteRows(server, libraryEntryId, episodeId!);
    (remove === "undo" ? h.answerRemoveOne : h.answerRemove)[0](SAVED);
    await undoing;
    const duringLaterMark = row.view();

    for (const index of [1, 2]) {
      fake.recordWatch(server, libraryEntryId, episodeId!, h.recorded[index]);
      h.answerRecord[index](SAVED);
    }
    await Promise.all([again, duplicate]);

    const saved = fake.countOf(server, libraryEntryId, episodeId!);
    expect(saved).toBe(remove === "undo" ? 2 : 1);
    expect(row.view()).toMatchObject({ watched: true, watches: saved, pending: false });
    expect(optimistic).toMatchObject({ watches: saved, pending: true });
    expect(duringLaterMark).toMatchObject({ watches: saved, pending: true });
    expect(h.recorded[1]).not.toBe(h.recorded[0]);
    expect(h.recorded[2]).toBe(h.recorded[1]);
    expect(h.failures.get()).toHaveLength(0);
  });

  it("keeps the row busy, and the Rewatch on it, when an Undo is answered under one", async () => {
    for (const [answer, watches] of [[SAVED, 2], [LOST, 3]] as const) {
      const { marks, answerRecord, answerRemoveOne, surface } = harness();
      const row = surface(EPISODE, seen(2));
      const undoing = marks.undo(EPISODE, NAMING);
      const rewatch = marks.mark(EPISODE, NAMING);
      answerRemoveOne[0](answer);
      await undoing;
      expect(row.view()).toEqual({ watched: true, watches, phase: "marking", pending: true });
      answerRecord[0](SAVED);
      await rewatch;
      expect(row.view()).toMatchObject({ watches, pending: false });
    }
  });

  it("hands the row back after a Rewatch, an Undo and that Rewatch again", async () => {
    const { marks, answerRecord, answerRemoveOne, surface } = harness();
    const row = surface(EPISODE, seen(1));
    const first = marks.mark(EPISODE, NAMING);
    const undoing = marks.undo(EPISODE, NAMING);
    const again = marks.mark(EPISODE, NAMING);
    answerRecord[0](SAVED);
    await first;
    answerRemoveOne[0](SAVED);
    await undoing;
    answerRecord[1](SAVED);
    await again;
    expect(row.view()).toMatchObject({ watched: true, pending: false });
  });

  it("counts a landed mark and then a Rewatch as two, and an Undo leaves one", async () => {
    const { marks, answerRecord, answerRemoveOne, surface } = harness();
    const row = surface(EPISODE, seen(0));
    for (const watches of [1, 2]) {
      const marking = marks.mark(EPISODE, NAMING);
      answerRecord.at(-1)!(SAVED);
      await marking;
      expect(row.view()).toMatchObject({ watched: true, watches });
    }
    const undoing = marks.undo(EPISODE, NAMING);
    answerRemoveOne[0](SAVED);
    await undoing;
    expect(row.view()).toEqual(seen(1));
  });
});

/** An alert the reader dismissed, or one about another kind of write, says nothing of this loss. */
describe("a lost write is quiet only while its own kind's alert still stands", () => {
  const LOST = { ok: false, reference: "ref-1" } as const;
  type Harness = ReturnType<typeof harness>;
  const lose: Record<string, (h: Harness) => Promise<unknown>> = {
    async mark(h) {
      const lost = h.marks.mark(EPISODE, NAMING);
      h.answerRecord.at(-1)!(LOST);
      await lost;
    },
    async unwatch(h) {
      const lost = h.marks.unwatch(EPISODE, NAMING);
      h.answerRemove.at(-1)!(LOST);
      await lost;
    },
    async undo(h) {
      const lost = h.marks.undo(EPISODE, NAMING);
      h.answerRemoveOne.at(-1)!(LOST);
      await lost;
    },
    async stroke(h) {
      const lost = h.marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
      h.answerUpTo.at(-1)!(LOST);
      await lost;
    },
  };

  it.each(Object.keys(lose))("%s: once while it stands, again once dismissed", async (kind) => {
    const h = harness();
    h.surface(EPISODE, WATCHED);
    await lose[kind](h);
    await lose[kind](h);
    expect(h.failures.get()).toHaveLength(1);

    h.failures.dismiss(h.failures.get()[0].id);
    await lose[kind](h);
    expect(h.failures.get()).toHaveLength(1);
  });

  it.each([
    ["mark", "unwatch"],
    ["mark", "undo"],
    ["unwatch", "mark"],
    ["undo", "mark"],
  ])("a lost %s doesn't silence a lost %s, and each is settled by its own kind", async (first, second) => {
    const h = harness();
    h.surface(EPISODE, WATCHED);
    await lose[first](h);
    await lose[second](h);
    expect(h.failures.get()).toHaveLength(2);

    const marking = h.marks.mark(EPISODE, NAMING);
    h.answerRecord.at(-1)!(SAVED);
    await marking;
    expect(h.failures.get().map(({ retry }) => typeof retry)).toEqual([
      first === "undo" || second === "undo" ? "function" : "undefined",
    ]);
    const unwatching = h.marks.unwatch(EPISODE, NAMING);
    h.answerRemove.at(-1)!(SAVED);
    await unwatching;
    expect(h.failures.get()).toEqual([]);
  });
});

describe("a surface arriving with its own server read", () => {
  it("lets the newer read win while nothing has written to the episode", () => {
    const { surface } = harness();
    // A programme note row seeds from the episode it renders, unwatched.
    const row = surface(EPISODE);
    // The programme note opens later, from a `getTitleDetail` that knows about a watch
    // this store never made — an import, one client-side navigation away via settings.
    surface(EPISODE, WATCHED);

    expect(row.view()).toEqual(WATCHED);
  });

  it("keeps the mark once the reader has written to it, however stale the newer read", async () => {
    const { marks, answerRecord, surface } = harness();
    const note = surface(EPISODE);

    const marking = marks.mark(EPISODE, NAMING);
    answerRecord[0](SAVED);
    await marking;
    marks.settle(EPISODE);

    // A surface whose props were read before that press — reseeding from them would
    // un-strike an episode the reader has just marked, which is a landed write reading as
    // a lost one.
    surface(EPISODE, UNWATCHED);

    expect(note.view()).toMatchObject({ watched: true, phase: "settled" });
  });

  it("does not let a newer read reach a write still in flight", () => {
    const { marks, surface } = harness();
    const row = surface(EPISODE);

    void marks.mark(EPISODE, NAMING);
    surface(EPISODE, UNWATCHED);

    expect(row.view()).toMatchObject({ phase: "marking", pending: true });
  });

  /* Tonight's reads don't name their watches, and a title page's do. These subscribe directly:
     `surface()` names every watch. */
  describe("without the watches' names, after one that had them", () => {
    const read = (watches: number): WatchMarkView => ({
      watched: watches > 0, watches, phase: watches > 0 ? "settled" : "unwatched", pending: false,
    });

    function afterTitlePage(watches: number) {
      const h = harness();
      const close = h.marks.subscribe(
        EPISODE, { ...read(2), watchTargets: ["id:older", "id:newest"] }, () => {},
      );
      close();
      let told = 0;
      h.marks.subscribe(EPISODE, read(watches), () => { told += 1; });
      return { ...h, told: () => told };
    }

    it.each([0, 1, 3])("shows the newer read's %i watches in place of two", (watches) => {
      const { marks, undoTargets, failures, told } = afterTitlePage(watches);

      expect(marks.read(EPISODE)).toEqual(read(watches));
      expect(told()).toBe(1);
      // The names were the old read's watches, so *Undo* sends neither.
      void marks.undo(EPISODE, NAMING);
      expect(undoTargets).toEqual([]);
      expect(failures.get()).toHaveLength(watches > 0 ? 1 : 0);
    });

    it("keeps the names when the count is the same, so Undo still sends the newest", () => {
      const { marks, undoTargets, failures } = afterTitlePage(2);

      expect(marks.read(EPISODE)).toEqual(read(2));
      void marks.undo(EPISODE, NAMING);
      expect(undoTargets).toEqual(["id:newest"]);
      expect(failures.get()).toEqual([]);
    });
  });
});

/** An answer from the version before *Undo* named its watch has `appKeys` and no `watchTargets`,
 *  so an import's watch in it has no name. */
describe("an Undo of a watch the page can't name", () => {
  const answer = (...appKeys: (string | null)[]) => ({
    ...SAVED, episodeWatches: [{ episodeId: "episode-1", watches: appKeys.length, appKeys }],
  });

  async function onAnImportedWatch() {
    const h = harness();
    const row = h.surface(EPISODE);
    const marking = h.marks.mark(EPISODE, NAMING);
    h.answerRecord[0](answer(null));
    await marking;
    h.marks.settle(EPISODE);
    return { ...h, row };
  }

  it("sends nothing, keeps the watch, and says once that the change was lost", async () => {
    const { marks, failures, undoTargets, row } = await onAnImportedWatch();

    await marks.undo(EPISODE, NAMING);
    await marks.undo(EPISODE, NAMING);

    expect(undoTargets).toEqual([]);
    expect(row.view()).toEqual(WATCHED);
    expect(failures.get()).toHaveLength(1);
    expect(onlyToast(failures)).toMatchObject({ ...NAMING, reference: null });
    expect(onlyToast(failures)!.retry).toBeUndefined();
    expect(marks.saving("entry-1")).toBe(false);

    failures.dismiss(onlyToast(failures)!.id);
    await marks.undo(EPISODE, NAMING);
    expect(failures.get()).toHaveLength(1);
  });

  it("takes the alert down when the watch is gone, and not for a Rewatch taken back", async () => {
    const { marks, failures, undoTargets, answerRecord, answerRemove, answerRemoveOne } = await onAnImportedWatch();
    await marks.undo(EPISODE, NAMING);

    const rewatch = marks.rewatch(EPISODE, NAMING);
    answerRecord[1](answer(null, "key-2"));
    await rewatch;
    expect(failures.get()).toHaveLength(1);

    const undoing = marks.undo(EPISODE, NAMING);
    expect(undoTargets).toEqual(["app:key-2"]);
    answerRemoveOne[0](answer(null));
    await undoing;
    expect(failures.get()).toHaveLength(1);

    const unwatching = marks.unwatch(EPISODE, NAMING);
    answerRemove[0](answer());
    await unwatching;
    expect(failures.get()).toEqual([]);
  });

  it("leaves a lost Undo's alert up when an answer counts its watch without naming it", async () => {
    const { marks, failures, undoTargets, answerRecord, answerRemoveOne, surface } = harness();
    surface(EPISODE, { ...WATCHED, watchTargets: ["id:imported"] });
    const undoing = marks.undo(EPISODE, NAMING);
    answerRemoveOne[0]({ ok: false, reference: "ref-1" });
    await undoing;

    const rewatch = marks.rewatch(EPISODE, NAMING);
    answerRecord[0](answer(null, "key-1"));
    await rewatch;

    expect(failures.get()).toHaveLength(1);
    onlyToast(failures)!.retry!();
    expect(undoTargets).toEqual(["id:imported", "id:imported"]);
    answerRemoveOne[1](answer("key-1"));
    await expect.poll(() => failures.get()).toEqual([]);
  });

  it("does nothing, and says nothing, with no watch on screen", async () => {
    const { marks, failures, undoTargets, surface } = harness();
    surface(EPISODE);

    await marks.undo(EPISODE, NAMING);

    expect(undoTargets).toEqual([]);
    expect(failures.get()).toEqual([]);
  });
});

describe("settling", () => {
  it("settles once, from whichever surface's drawing is over first", async () => {
    const { marks, answerRecord, surface } = harness();
    const row = surface(EPISODE);
    const note = surface(EPISODE);

    const marking = marks.mark(EPISODE, NAMING);
    answerRecord[0](SAVED);
    await marking;
    expect(row.view()).toMatchObject({ phase: "marking" });

    marks.settle(EPISODE);
    expect(row.view()).toMatchObject({ phase: "settled" });
    expect(note.view()).toBe(row.view());

    // The second surface's animation ending is a no-op rather than a second transition.
    const settled = row.view();
    marks.settle(EPISODE);
    expect(row.view()).toBe(settled);
  });

  it("cannot re-settle an episode a failure has already put back", async () => {
    const { marks, answerRecord, surface } = harness();
    const row = surface(EPISODE);

    const lost = marks.mark(EPISODE, NAMING);
    answerRecord[0]({ ok: false, reference: "ref-1" });
    await lost;

    marks.settle(EPISODE);

    expect(row.view()).toEqual(UNWATCHED);
  });
});

/**
 * *Watched up to here* — issue #196, driven through the same store for the same reason
 * the per-episode write is: one press moves a dozen rows, each of which any number of
 * surfaces may be showing.
 *
 * The properties below are the ones that fail **silently**. A sweep that plays on every
 * row is loud and would be noticed on the first press; a toast raised sixty-two times is
 * loud too. What is quiet is a row left reading unwatched with a landed write behind it,
 * a retry that mints a second key, and a bulk answer re-enabling a control whose own
 * write is still on the wire.
 */
const THROUGH: WatchSubject = { libraryEntryId: "entry-1", episodeId: "episode-3" };
const COVERED: readonly WatchSubject[] = [
  { libraryEntryId: "entry-1", episodeId: "episode-1" },
  { libraryEntryId: "entry-1", episodeId: "episode-2" },
  { libraryEntryId: "entry-1", episodeId: "episode-3" },
];
const THROUGH_NAMING = {
  title: "Better Call Saul",
  episode: "3 episodes, through Season 1, Episode 3 — Nacho",
};

/**
 * A title page's row settles when its tick has drawn (issue #645), and the drawing is read
 * off the animations themselves rather than off an `animationend` event, so a drawing that
 * never starts or is cancelled settles the row too.
 */
describe("the tick's drawing", () => {
  /** An element whose animations this file ends by hand. */
  function drawing(count = 1) {
    const ends: Array<{ finish(): void; cancel(): void }> = [];
    const animations = Array.from({ length: count }, () => {
      const finished = new Promise<void>((resolve, reject) => {
        ends.push({ finish: () => resolve(), cancel: () => reject(new Error("AbortError")) });
      });
      return { finished };
    });
    const element = { getAnimations: () => animations } as unknown as Element;
    return { element, ends };
  }

  /** Every settled promise has had its turn. */
  const turn = () => new Promise((resolve) => setImmediate(resolve));

  it("settles when the drawing finishes, and not before", async () => {
    const { element, ends } = drawing();
    let settled = 0;
    settleWhenDrawn(element, () => (settled += 1));

    await turn();
    expect(settled).toBe(0);

    ends[0].finish();
    await turn();
    expect(settled).toBe(1);
  });

  it("settles when the drawing is cancelled", async () => {
    const { element, ends } = drawing();
    let settled = 0;
    settleWhenDrawn(element, () => (settled += 1));

    ends[0].cancel();
    await turn();
    expect(settled).toBe(1);
  });

  it("settles when nothing draws at all", async () => {
    let settled = 0;
    settleWhenDrawn(drawing(0).element, () => (settled += 1));

    await turn();
    expect(settled).toBe(1);
  });
});

describe("marking watched up to an episode", () => {
  it("takes down a lost episode mark and its retry when a bulk answer covers it", async () => {
    const { marks, failures, surface, answerRecord, answerUpTo, recorded } = harness();
    const row = surface(EPISODE);
    const mark = marks.mark(EPISODE, NAMING);
    expect(row.view()).toMatchObject({ watches: 1, pending: true });
    answerRecord[0]({ ok: false, reference: null });
    await mark;
    expect(row.view()).toEqual(UNWATCHED);
    const retry = onlyToast(failures)?.retry;
    expect(retry).toBeTypeOf("function");

    // The press's count omitted this episode. The server still covers it.
    const bulk = marks.markUpTo(THROUGH, [THROUGH], THROUGH_NAMING);
    expect(failures.get()).toHaveLength(1);
    answerUpTo[0]({
      ...SAVED,
      episodeWatches: [{ episodeId: EPISODE.episodeId, watches: 1, appKeys: ["bulk:episode-1"] }],
    });
    await bulk;
    expect(row.view()).toMatchObject({ watches: 1, pending: false });
    expect(failures.get()).toHaveLength(0);
    retry!();
    expect(recorded).toHaveLength(1);
  });

  it("leaves a lost Rewatch's alert standing when a bulk save covers its episode", async () => {
    const { marks, failures, surface, answerRecord, answerUpTo, recorded } = harness();
    const row = surface(EPISODE, WATCHED);
    const rewatch = marks.rewatch(EPISODE, NAMING);
    answerRecord[0]({ ok: false, reference: null });
    await rewatch;
    const lost = onlyToast(failures);
    expect(lost?.retry).toBeTypeOf("function");

    // The bulk save found the episode watched, so it wrote no second watch of it.
    const bulk = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0]({
      ...SAVED,
      episodeWatches: [{ episodeId: EPISODE.episodeId, watches: 1, appKeys: ["original"] }],
    });
    await bulk;
    expect(failures.get()).toEqual([lost]);
    expect(row.view()).toMatchObject({ watches: 1, pending: false });

    lost!.retry!();
    expect(recorded).toEqual(["key-1", "key-1"]);
    answerRecord[1](SAVED);
    await new Promise((resolve) => setImmediate(resolve));
    expect(row.view()).toMatchObject({ watches: 2, pending: false });
    expect(failures.get()).toHaveLength(0);
  });

  it("leaves a lost removal alert standing when a bulk save covers its episode", async () => {
    const { marks, failures, surface, answerRemove, answerUpTo } = harness();
    const row = surface(EPISODE, WATCHED);
    const removal = marks.unwatch(EPISODE, NAMING);
    expect(row.view()).toMatchObject({ watches: 0, pending: true });
    answerRemove[0]({ ok: false, reference: null });
    await removal;
    const lostRemoval = onlyToast(failures);
    expect(lostRemoval).toBeDefined();

    const bulk = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    expect(failures.get()).toEqual([lostRemoval]);
    answerUpTo[0]({
      ...SAVED,
      episodeWatches: [{ episodeId: EPISODE.episodeId, watches: 1, appKeys: ["original"] }],
    });
    await bulk;
    expect(row.view()).toEqual(WATCHED);
    expect(failures.get()).toEqual([lostRemoval]);
  });

  it("sends the episode pressed and one key, and never the set", async () => {
    const { marks, upTo, answerUpTo } = harness();

    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0](SAVED);
    await press;

    expect(upTo).toEqual([
      {
        libraryEntryId: "entry-1",
        upToEpisodeId: "episode-3",
        sourceKey: "key-1",
      },
    ]);
  });

  it("settles every covered row without a tick drawing on any of them", async () => {
    const { marks, answerUpTo, surface } = harness();
    const rows = COVERED.map((subject) => surface(subject));

    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    // Already settled while the write is on its way, which is when a tick would draw.
    expect(rows.map((row) => row.view()?.phase)).toEqual(["settled", "settled", "settled"]);
    answerUpTo[0](SAVED);
    await press;

    for (const row of rows) {
      // `settled`, never `marking` — `EpisodeLine` draws its tick only for `marking`,
      // so this is what "nothing draws; rows arrive settled" is, at the seam that
      // decides it.
      expect(row.view()).toEqual({ watched: true, watches: 1, phase: "settled", pending: false });
    }
  });

  it("strikes the rows before the server has answered, and puts them all back if it fails", async () => {
    const { marks, failures, answerUpTo, surface } = harness();
    const rows = COVERED.map((subject) => surface(subject));

    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);

    // Optimistic, and already settled: the reader sees the show recorded at once.
    expect(rows.map((row) => row.view()?.watched)).toEqual([true, true, true]);

    answerUpTo[0]({ ok: false, reference: "ref-1" });
    await press;

    // Nothing behind, nothing on screen — the write is one transaction, so a half-struck
    // season would be a lie about the table (`markWatchedUpTo`).
    for (const row of rows) expect(row.view()).toEqual(UNWATCHED);
    expect(onlyToast(failures)).toMatchObject({ title: "Better Call Saul" });
  });

  it("raises exactly one toast for the press, not one per episode", async () => {
    const { marks, failures, answerUpTo } = harness();

    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0]({ ok: false, reference: "ref-1" });
    await press;

    // `onlyToast` asserts the count itself; the episode line is what makes the one toast
    // legible about a write that lost more than one episode.
    expect(failures.get()).toHaveLength(1);
    expect(onlyToast(failures)?.episode).toBe(THROUGH_NAMING.episode);
  });

  it("retries the same press rather than starting a second one", async () => {
    const { marks, failures, upTo, answerUpTo } = harness();

    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0]({ ok: false, reference: "ref-1" });
    await press;

    onlyToast(failures)?.retry?.();
    answerUpTo[1](SAVED);
    // The retry is a fresh promise inside the toast's closure; a turn of the loop is what
    // lets it finish before the assertions below read the result.
    await Promise.resolve();
    await Promise.resolve();

    // Two requests, one key — the same guarantee a per-episode retry has, and the reason
    // a lost press cannot become a second set of rows.
    expect(upTo.map((one) => one.sourceKey)).toEqual(["key-1", "key-1"]);
    expect(failures.get()).toHaveLength(0);
  });

  it("mints a new key for a deliberate second press, once the first has landed", async () => {
    const { marks, upTo, answerUpTo } = harness();

    const first = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0](SAVED);
    await first;

    const second = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[1](SAVED);
    await second;

    expect(upTo.map((one) => one.sourceKey)).toEqual(["key-1", "key-2"]);
  });

  it("leaves a row busy whose own write is still on the wire", async () => {
    const { marks, answerRecord, answerUpTo, surface } = harness();
    const own = COVERED[0];
    const row = surface(own);

    // The reader struck one episode, then pressed through a later one before the first
    // came back — two writes, one of them covering the other's episode.
    const single = marks.mark(own, NAMING);
    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);

    answerUpTo[0](SAVED);
    await press;

    // The bulk answer must not re-enable this row's control: its own write has not been
    // answered, and a second press against it would be a rewatch nothing on screen
    // distinguishes from a real one.
    expect(row.view()).toMatchObject({ watched: true, pending: true });

    answerRecord[0](SAVED);
    await single;

    expect(row.view()).toMatchObject({ watched: true, pending: false });
  });

  it("hands a row back after a press, even where its own earlier mark was lost", async () => {
    const { marks, answerRecord, answerUpTo, surface } = harness();
    const own = COVERED[0];
    const row = surface(own);

    // This episode's own mark failed and was never retried, so it still holds its key —
    // deliberately, so the toast's *Try again* is a retry rather than a second write.
    const lost = marks.mark(own, NAMING);
    answerRecord[0]({ ok: false, reference: "ref-1" });
    await lost;

    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0](SAVED);
    await press;

    // Nothing is on the wire, so nothing is busy. Reading the surviving key as *in
    // flight* would leave this row's controls dead for the life of the page — a landed
    // write that takes the row with it.
    expect(row.view()).toEqual({ watched: true, watches: 1, phase: "settled", pending: false });
  });

  it("does not un-strike a row whose own write landed, when the press is lost", async () => {
    const { marks, answerRecord, answerUpTo, surface } = harness();
    const own = COVERED[0];
    const row = surface(own);

    const single = marks.mark(own, NAMING);
    answerRecord[0](SAVED);
    await single;

    const press = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0]({ ok: false, reference: "ref-1" });
    await press;

    // What a failure puts back is the appearance as of the press — and as of this press
    // that row was already watched, by a write of its own that landed. Rolling it to
    // unwatched would be a landed write reading as a lost one.
    expect(row.view()).toMatchObject({ watched: true });
  });
});

/**
 * A painted stroke's one Undo — issue #408. One press through several episodes, taken back
 * by one write keyed by that press.
 */
describe("taking back a press through several episodes", () => {
  async function landedPress() {
    const h = harness();
    const rows = COVERED.map((subject) => h.surface(subject));
    const pressing = h.marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    h.answerUpTo[0](SAVED);
    const press = await pressing;
    return { ...h, rows, press };
  }

  it("hands back the landed press with its key, and nothing for a lost one", async () => {
    const { press } = await landedPress();
    expect(press).toMatchObject({ libraryEntryId: "entry-1", sourceKey: "key-1" });
    expect(press?.covered).toEqual(COVERED);

    const { marks, answerUpTo } = harness();
    const lost = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    answerUpTo[0]({ ok: false, reference: "ref-1" });
    expect(await lost).toBeNull();
  });

  it("sends one write, keyed by the press, and empties every row before it answers", async () => {
    const { marks, rows, press, undoneUpTo, answerUndoUpTo, failures } = await landedPress();

    const undoing = marks.undoUpTo(press!, THROUGH_NAMING);
    expect(undoneUpTo).toEqual([{ libraryEntryId: "entry-1", sourceKey: "key-1" }]);
    for (const row of rows) expect(row.view()).toMatchObject({ watched: false, pending: true });

    answerUndoUpTo[0](SAVED);
    await undoing;

    for (const row of rows) expect(row.view()).toEqual(UNWATCHED);
    expect(failures.get()).toHaveLength(0);
  });

  it("puts a row watched before the press back to watched, not to unwatched", async () => {
    const h = harness();
    const already = h.surface(COVERED[0], WATCHED);
    COVERED.slice(1).forEach((subject) => h.surface(subject));
    const pressing = h.marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
    h.answerUpTo[0](SAVED);
    const press = await pressing;

    const undoing = h.marks.undoUpTo(press!, THROUGH_NAMING);
    h.answerUndoUpTo[0](SAVED);
    await undoing;

    expect(already.view()).toEqual(WATCHED);
  });

  it.each(["saving", "saved"] as const)("keeps a %s Rewatch on screen when Undo removes the stroke", async (rewatch) => {
    const h = await landedPress();
    const { marks, press, rows } = h;
    const { libraryEntryId, episodeId } = COVERED[0];
    const server = fake.createServer();
    const episodes = COVERED.map((subject, index) => ({
      id: subject.episodeId!, seasonNo: 1, episodeNo: index + 1,
    }));
    fake.markWatchedUpTo(server, episodes, libraryEntryId, THROUGH.episodeId!, press!.sourceKey);
    expect(rows.map((row) => row.view()?.watches)).toEqual([1, 1, 1]);

    const marking = marks.mark(COVERED[0], NAMING);
    expect(rows[0].view()).toMatchObject({ watches: 2, pending: true });
    async function landRewatch() {
      expect(h.recorded).toHaveLength(1);
      fake.recordWatch(server, libraryEntryId, episodeId!, h.recorded[0]);
      h.answerRecord[0](SAVED);
      await marking;
    }
    if (rewatch === "saved") await landRewatch();
    const undoing = marks.undoUpTo(press!, THROUGH_NAMING);
    const optimistic = rows.map((row) => row.view()?.watches);
    expect(h.undoneUpTo).toEqual([{ libraryEntryId, sourceKey: press!.sourceKey }]);
    if (rewatch === "saving") await landRewatch();
    fake.undoMarkWatchedUpTo(server, libraryEntryId, press!.sourceKey);
    h.answerUndoUpTo[0](SAVED);
    await undoing;

    const saved = episodes.map(({ id }) => fake.countOf(server, libraryEntryId, id));
    expect(saved).toEqual([1, 0, 0]);
    expect(rows.map((row) => row.view()?.watches)).toEqual(saved);
    expect(optimistic).toEqual(saved);
    expect(rows.map((row) => row.view()?.pending)).toEqual([false, false, false]);
  });

  it("counts Rewatches on either side of a pending stroke Undo as separate watches", async () => {
    const h = await landedPress();
    const subject = COVERED[0];
    const { libraryEntryId, episodeId } = subject;
    const server = fake.createServer();
    const episodes = COVERED.map((one, index) => ({ id: one.episodeId!, seasonNo: 1, episodeNo: index + 1 }));
    fake.markWatchedUpTo(server, episodes, libraryEntryId, THROUGH.episodeId!, h.press!.sourceKey);

    const first = h.marks.mark(subject, NAMING);
    expect(h.rows[0].view()).toMatchObject({ watches: 2, pending: true });
    const undoing = h.marks.undoUpTo(h.press!, THROUGH_NAMING);
    expect(h.rows[0].view()).toMatchObject({ watched: true, watches: 1, pending: true });
    const second = h.marks.mark(subject, NAMING);
    const optimistic = h.rows[0].view();
    expect(h.recorded).toHaveLength(2);
    expect(h.undoneUpTo).toEqual([{ libraryEntryId, sourceKey: h.press!.sourceKey }]);

    fake.recordWatch(server, libraryEntryId, episodeId!, h.recorded[0]);
    h.answerRecord[0](SAVED);
    await first;
    fake.undoMarkWatchedUpTo(server, libraryEntryId, h.press!.sourceKey);
    h.answerUndoUpTo[0](SAVED);
    await undoing;
    fake.recordWatch(server, libraryEntryId, episodeId!, h.recorded[1]);
    h.answerRecord[1](SAVED);
    await second;

    const saved = fake.countOf(server, libraryEntryId, episodeId!);
    expect(saved, "the server must keep both Rewatches").toBe(2);
    expect(optimistic).toMatchObject({ watched: true, watches: saved, pending: true });
    expect(h.rows[0].view()).toMatchObject({ watched: true, watches: saved, pending: false });
  });

  it("puts every row back to watched and raises one toast, with no Try again, if it is lost", async () => {
    const { marks, rows, press, answerUndoUpTo, failures } = await landedPress();

    const undoing = marks.undoUpTo(press!, THROUGH_NAMING);
    answerUndoUpTo[0]({ ok: false, reference: "ref-2" });
    await undoing;

    for (const row of rows) {
      expect(row.view()).toEqual({ watched: true, watches: 1, phase: "settled", pending: false });
    }
    expect(failures.get()).toHaveLength(1);
    expect(onlyToast(failures)).toMatchObject({ title: "Better Call Saul" });
    expect(onlyToast(failures)?.retry).toBeUndefined();
  });
});

describe("one title's saves go out in the order they were pressed", () => {
  function held() {
    const sent: string[] = [];
    const answers: { resolve(): void; reject(): void }[] = [];
    const hold = (kind: string) => (params: { libraryEntryId: string }) => {
      sent.push(`${kind} ${params.libraryEntryId}`);
      return new Promise<TitleWriteOutcome>((resolve, reject) =>
        answers.push({ resolve: () => resolve(SAVED), reject: () => reject(new Error("lost")) }),
      );
    };
    const writer = inTurn({
      record: hold("mark"),
      remove: hold("unwatch"),
      undo: hold("undo"),
      recordUpTo: hold("stroke"),
      undoUpTo: hold("undo stroke"),
      setStopped: hold("toggle stop"),
    } satisfies WatchWriter);
    return { writer, sent, answers };
  }
  const mark = (libraryEntryId: string) => ({ libraryEntryId, episodeId: "e", sourceKey: "k" });
  const stroke = (libraryEntryId: string) => ({ libraryEntryId, upToEpisodeId: "e", sourceKey: "k" });
  const settle = () => new Promise((resolve) => setTimeout(resolve));

  it("holds a stroke until the mark before it is answered, and another title for nothing", async () => {
    const { writer, sent, answers } = held();
    void writer.record(mark("A"));
    void writer.recordUpTo(stroke("A"));
    void writer.undoUpTo({ libraryEntryId: "A", sourceKey: "k" });
    void writer.record(mark("B"));
    await settle();
    expect(sent).toEqual(["mark A", "mark B"]);

    answers[0].resolve();
    await settle();
    expect(sent).toEqual(["mark A", "mark B", "stroke A"]);
    answers[2].resolve();
    await settle();
    expect(sent.at(-1)).toBe("undo stroke A");
  });

  it("goes on after a save that never arrived, and hands its error to whoever pressed", async () => {
    const { writer, sent, answers } = held();
    const lost = writer.record(mark("A"));
    void writer.recordUpTo(stroke("A"));
    answers[0].reject();
    await expect(lost).rejects.toThrow("lost");
    await settle();
    expect(sent).toEqual(["mark A", "stroke A"]);
  });
});

/** What stops a painted stroke from starting: `paint-to-mark.ts`'s `paintStartsOn`. */
describe("whether any save of a title is unanswered", () => {
  it("refuses another title's visible alert or Undo during an active stroke", async () => {
    const { marks, failures, recorded, surface, answerRecord, answerRemoveOne } = harness();
    const row = surface(EPISODE);
    const pending = marks.mark(EPISODE, NAMING);
    answerRecord[0]({ ok: false, reference: null });
    await pending;
    const alert = onlyToast(failures);
    expect(alert?.retry).toBeTypeOf("function");
    const endStroke = marks.startPainting("other-entry");
    expect(endStroke).toBeTypeOf("function");
    alert?.retry?.();
    void marks.undo(EPISODE, NAMING);
    expect(recorded).toHaveLength(1);
    expect(answerRemoveOne).toHaveLength(0);
    expect(row.view()).toEqual(UNWATCHED);
    expect(onlyToast(failures)).toBe(alert);

    endStroke!();
    alert?.retry?.();
    expect(recorded).toEqual(["key-1", "key-1"]);
    answerRecord[1](SAVED);
    await new Promise((resolve) => setImmediate(resolve));
    expect(row.view()).toMatchObject({ watches: 1, pending: false });
    expect(failures.get()).toHaveLength(0);
  });

  const { libraryEntryId } = EPISODE;
  const LOST = { ok: false, reference: "ref-1" } as const;

  it("is so from the press to the answer, for every kind of save, landed or lost", async () => {
    for (const answer of [SAVED, LOST]) {
      const press = { libraryEntryId, sourceKey: "key-0", covered: [] };
      for (const [save, answers] of [
        [(h: ReturnType<typeof harness>) => h.marks.mark(EPISODE, NAMING), (h: ReturnType<typeof harness>) => h.answerRecord],
        [(h: ReturnType<typeof harness>) => h.marks.undo(EPISODE, NAMING), (h: ReturnType<typeof harness>) => h.answerRemoveOne],
        [(h: ReturnType<typeof harness>) => h.marks.unwatch(EPISODE, NAMING), (h: ReturnType<typeof harness>) => h.answerRemove],
        [(h: ReturnType<typeof harness>) => h.marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING), (h: ReturnType<typeof harness>) => h.answerUpTo],
        [(h: ReturnType<typeof harness>) => h.marks.undoUpTo(press, THROUGH_NAMING), (h: ReturnType<typeof harness>) => h.answerUndoUpTo],
      ] as const) {
        const h = harness();
        h.surface(EPISODE, WATCHED);
        expect(h.marks.saving(libraryEntryId)).toBe(false);
        const saved = save(h);
        expect(h.marks.saving(libraryEntryId)).toBe(true);
        expect(h.marks.saving("entry-2")).toBe(false);
        answers(h)[0](answer);
        await saved;
        expect(h.marks.saving(libraryEntryId)).toBe(false);
      }
    }
  });

  it("stays so while a second attempt at the same save is out after a loss", async () => {
    const { marks, answerRecord, surface } = harness();
    const row = surface(EPISODE);
    const first = marks.mark(EPISODE, NAMING);
    const second = marks.mark(EPISODE, NAMING);
    answerRecord[0](LOST);
    await first;
    expect(row.view()).toMatchObject({ watched: true, pending: true });
    expect(marks.saving(libraryEntryId)).toBe(true);

    answerRecord[1](SAVED);
    await second;
    expect(marks.saving(libraryEntryId)).toBe(false);
  });

  /* What the title page counts from these ticks (issue #716) goes back with them. */
  it("restores the episode after a refused Undo and retries the same watch", async () => {
    const { marks, failures, answerRecord, answerRemoveOne, undoTargets, surface } = harness();
    const row = surface(EPISODE);
    const marking = marks.mark(EPISODE, NAMING);
    answerRecord[0](SAVED);
    await marking;

    const undoing = marks.undo(EPISODE, NAMING);
    expect(row.view()).toMatchObject({ watched: false, pending: true });
    answerRemoveOne[0](LOST);
    await undoing;

    expect(row.view()).toMatchObject({ watched: true, pending: false });
    expect(onlyToast(failures)).toBeDefined();
    const retry = onlyToast(failures)!.retry!;
    expect(undoTargets[0]).toBe("app:key-1");
    retry();
    expect(undoTargets).toEqual(["app:key-1", "app:key-1"]);
    expect(row.view()).toMatchObject({ watched: false, pending: true });
    expect(failures.get()).toHaveLength(1);
    answerRemoveOne[1](SAVED);
    await Promise.resolve();
    await Promise.resolve();
    expect(row.view()).toMatchObject({ watched: false, pending: false });
    expect(failures.get()).toEqual([]);
  });
});

/** A lost bulk press says so, whenever what it would have recorded is missing — issue #789. */
describe("a lost Mark season is never silent", () => {
  const LOST = { ok: false, reference: "ref-1" } as const;
  const EPISODES = [1, 2, 3, 4].map((episodeNo) => ({ id: `episode-${episodeNo}`, seasonNo: 1, episodeNo }));
  const { libraryEntryId } = THROUGH;
  const FIRST = COVERED[0];
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  function world() {
    const h = harness();
    const server = fake.createServer();
    const count = (subject: WatchSubject) => fake.countOf(server, libraryEntryId, subject.episodeId!);
    return {
      h,
      server,
      count,
      rows: COVERED.map((subject) => h.surface(subject)),
      season: () => h.marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING),
      /** The server takes the bulk press the store sent at `index`. */
      write(index: number) {
        const { upToEpisodeId, sourceKey } = h.upTo[index];
        fake.markWatchedUpTo(server, EPISODES, libraryEntryId, upToEpisodeId, sourceKey);
      },
      /** An answer as the server gives it: these episodes' watches and their keys. */
      read(...subjects: WatchSubject[]): TitleWriteOutcome {
        const episodeWatches = subjects.map(({ episodeId }) => {
          const appKeys = server.rows.filter((row) => row.episodeId === episodeId).map((row) => row.sourceKey);
          return { episodeId: episodeId!, watches: appKeys.length, appKeys };
        });
        return { ...SAVED, episodeWatches };
      },
    };
  }

  /** *Mark season*, *Unwatch* episode 1, *Mark the rest*, all before the first answer: the first
   *  two land and the third is left for the test to lose. */
  async function threePresses(thenUnwatch: boolean) {
    const w = world();
    const first = w.season();
    const unwatching = w.h.marks.unwatch(FIRST, NAMING);
    const rest = w.season();
    const again = thenUnwatch ? w.h.marks.unwatch(FIRST, NAMING) : null;
    w.write(0);
    w.h.answerUpTo[0](w.read(...COVERED));
    await first;
    fake.unwatch(w.server, libraryEntryId, FIRST.episodeId!);
    w.h.answerRemove[0](w.read(FIRST));
    await unwatching;
    return { ...w, rest, again };
  }

  it.each(["never sent", "saved with its answer lost"])(
    "raises one alert for Mark the rest (%s), and its Try again brings the episode back",
    async (fate) => {
      const w = await threePresses(false);
      if (fate !== "never sent") w.write(1);
      w.h.answerUpTo[1](LOST);
      await w.rest;

      expect(w.rows[0].view()).toMatchObject({ watches: 0 });
      onlyToast(w.h.failures)!.retry!();
      w.write(2);
      w.h.answerUpTo[2](w.read(...COVERED));
      await flush();

      expect(new Set(w.h.upTo.map((one) => one.sourceKey))).toEqual(new Set(["key-1"]));
      expect(COVERED.map(w.count)).toEqual([1, 1, 1]);
      expect(w.rows.map((row) => row.view()?.watches)).toEqual([1, 1, 1]);
      expect(w.h.failures.get()).toEqual([]);
    },
  );

  it("says nothing for Mark the rest when its episode was unwatched after it", async () => {
    const w = await threePresses(true);
    w.h.answerUpTo[1](LOST);
    await w.rest;
    expect(w.h.failures.get()).toEqual([]);
    w.h.answerRemove[1](w.read(FIRST));
    await w.again;
    expect(w.h.failures.get()).toEqual([]);
    expect(w.rows[0].view()).toMatchObject({ watches: 0, pending: false });
  });

  it("takes a lost press's alert down only when a later save has covered every episode of it", async () => {
    const w = world();
    const lost = w.season();
    w.h.answerUpTo[0](LOST);
    await lost;
    const alert = onlyToast(w.h.failures);
    expect(alert).toBeDefined();

    // Up to episode 1 alone: two of the lost press's episodes are still unwatched.
    const one = w.h.marks.markUpTo(FIRST, [FIRST], NAMING);
    w.write(1);
    w.h.answerUpTo[1](w.read(FIRST));
    await one;
    expect(w.h.failures.get()).toEqual([alert]);

    const LATER = { libraryEntryId, episodeId: "episode-4" };
    const all = w.h.marks.markUpTo(LATER, [...COVERED, LATER], NAMING);
    w.write(2);
    w.h.answerUpTo[2](w.read(...COVERED, LATER));
    await all;
    expect(w.h.failures.get()).toEqual([]);

    alert!.retry!();
    expect(w.h.upTo).toHaveLength(3);
  });

  it("sends a lost press's own key again after an earlier one under it landed", async () => {
    const w = await threePresses(false);
    w.h.answerUpTo[1](LOST);
    await w.rest;
    // A press made now is a press of its own, whose Undo takes back only its own rows.
    const fresh = w.season();
    onlyToast(w.h.failures)!.retry!();
    expect(w.h.upTo.map((one) => one.sourceKey)).toEqual(["key-1", "key-1", "key-2", "key-1"]);
    w.h.answerUpTo[2](SAVED);
    w.h.answerUpTo[3](SAVED);
    await fresh;
    await flush();
    expect(w.h.failures.get()).toEqual([]);
  });

  it("forgets a lost Rewatch that a later answer lists, so the next Rewatch is a new one", async () => {
    const w = world();
    const { marks, answerRecord, recorded, failures } = w.h;
    const record = (index: number, onlyIfUnwatched = false) =>
      fake.recordWatch(w.server, libraryEntryId, FIRST.episodeId!, recorded[index], onlyIfUnwatched);

    const tick = marks.mark(FIRST, NAMING);
    const rewatch = marks.rewatch(FIRST, NAMING);
    answerRecord[0](LOST);
    await tick;
    record(1);
    answerRecord[1](LOST);
    await rewatch;
    expect(failures.get()).toHaveLength(2);

    const again = marks.mark(FIRST, NAMING);
    record(2, true);
    answerRecord[2](w.read(FIRST));
    await again;
    expect(failures.get()).toEqual([]);

    const second = marks.rewatch(FIRST, NAMING);
    record(3);
    answerRecord[3](w.read(FIRST));
    await second;
    expect(w.count(FIRST)).toBe(2);
    expect(w.rows[0].view()).toMatchObject({ watches: 2, pending: false });
    expect(failures.get()).toEqual([]);
  });

  it("raises nothing more for a Try again lost after an answer had listed its key", async () => {
    const w = world();
    const { marks, answerRecord, recorded, failures } = w.h;
    const tick = marks.mark(FIRST, NAMING);
    const rewatch = marks.rewatch(FIRST, NAMING);
    fake.recordWatch(w.server, libraryEntryId, FIRST.episodeId!, recorded[0], true);
    answerRecord[0](LOST);
    await tick;
    onlyToast(failures)!.retry!();
    fake.recordWatch(w.server, libraryEntryId, FIRST.episodeId!, recorded[1]);
    answerRecord[1](w.read(FIRST));
    await rewatch;
    answerRecord[2](LOST);
    await flush();
    expect(failures.get()).toEqual([]);
    expect(w.rows[0].view()).toMatchObject({ watches: 2, pending: false });
  });

  /** A lost mark, then before any other answer: the same mark again, *Undo*, *Mark season* when
   *  asked for, and *Try again*. All answered but that last one. */
  async function lostThenUndone(watches: number, withSeason: boolean) {
    const w = world();
    const { marks, answerRecord, answerRemoveOne, recorded, failures } = w.h;
    for (let older = 0; older < watches; older += 1) {
      fake.recordWatch(w.server, libraryEntryId, FIRST.episodeId!, `older-${older}`);
    }
    const row = w.h.surface(FIRST, watches > 0 ? { ...WATCHED, watches } : undefined);
    const press = () => (watches > 0 ? marks.rewatch(FIRST, NAMING) : marks.mark(FIRST, NAMING));

    const lost = press();
    answerRecord[0](LOST);
    await lost;
    const again = press();
    const undoing = marks.undo(FIRST, NAMING);
    const season = withSeason ? marks.markUpTo(FIRST, [FIRST], THROUGH_NAMING) : null;
    onlyToast(failures)!.retry!();
    expect(recorded).toEqual(["key-1", "key-1", "key-1"]);

    fake.recordWatch(w.server, libraryEntryId, FIRST.episodeId!, recorded[1]);
    answerRecord[1](w.read(FIRST));
    await again;
    fake.undoWatch(w.server, libraryEntryId, FIRST.episodeId!);
    answerRemoveOne[0](w.read(FIRST));
    await undoing;
    if (season) {
      w.h.answerUpTo[0](LOST);
      await season;
    }
    expect(failures.get()).toEqual([]);
    return { ...w, row };
  }

  it.each([
    ["a tick", 0, false],
    ["a tick with a lost Mark season", 0, true],
    ["a Rewatch", 1, false],
  ])("raises %s again when its Try again is lost after an Undo took its watch", async (_, watches, withSeason) => {
    const w = await lostThenUndone(watches, withSeason);
    const { answerRecord, recorded, failures } = w.h;
    answerRecord[2](LOST);
    await flush();
    expect(w.row.view()).toMatchObject({ watches, pending: false });

    onlyToast(failures)!.retry!();
    expect(recorded[3]).toBe("key-1");
    fake.recordWatch(w.server, libraryEntryId, FIRST.episodeId!, recorded[3]);
    answerRecord[3](w.read(FIRST));
    await flush();
    expect(w.count(FIRST)).toBe(watches + 1);
    expect(w.row.view()).toMatchObject({ watches: watches + 1, pending: false });
    expect(failures.get()).toEqual([]);
  });

  it("says nothing of that Try again when an Undo was pressed after it too", async () => {
    const w = await lostThenUndone(0, false);
    const undoing = w.h.marks.undo(FIRST, NAMING);
    w.h.answerRecord[2](LOST);
    await flush();
    expect(w.h.failures.get()).toEqual([]);
    w.h.answerRemoveOne[1](w.read(FIRST));
    await undoing;
    expect(w.h.failures.get()).toEqual([]);
    expect(w.row.view()).toMatchObject({ watches: 0, pending: false });
  });

  it.each(["undo", "unwatch"] as const)(
    "gives Undo and Unwatch an alert each, and a landed %s settles the other's only at no watches",
    async (landing) => {
      for (const watches of [1, 2]) {
        const h = harness();
        h.surface(EPISODE, { ...WATCHED, watches });
        const lost = [h.marks.undo(EPISODE, { title: "a", episode: "undo" })];
        h.answerRemoveOne[0](LOST);
        await lost[0];
        lost.push(h.marks.unwatch(EPISODE, { title: "a", episode: "unwatch" }));
        h.answerRemove[0](LOST);
        await lost[1];
        const up = () => h.failures.get().map((one) => one.episode);
        expect(up()).toEqual(["undo", "unwatch"]);

        const landed = h.marks[landing](EPISODE, NAMING);
        (landing === "undo" ? h.answerRemoveOne.at(-1) : h.answerRemove.at(-1))!(SAVED);
        await landed;
        // An Unwatch leaves none. An Undo leaves none only of a single watch.
        const noneLeft = landing === "unwatch" || watches === 1;
        expect(up()).toEqual(noneLeft ? [] : ["unwatch"]);
      }
    },
  );
});

it("a bulk alert's Try again sends nothing during a stroke, and sends after it", async () => {
  const { marks, failures, upTo, answerUpTo } = harness();
  const lost = marks.markUpTo(THROUGH, COVERED, THROUGH_NAMING);
  answerUpTo[0]({ ok: false, reference: "ref-1" });
  await lost;
  const endStroke = marks.startPainting("other-entry")!;
  onlyToast(failures)!.retry!();
  expect(upTo).toHaveLength(1);
  endStroke();
  onlyToast(failures)!.retry!();
  expect(upTo.map((one) => one.sourceKey)).toEqual(["key-1", "key-1"]);
});
