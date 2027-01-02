"use client";

import type { EpisodeWatchReading, LibraryState, TitleStateReading, WatchTarget } from "@/db/access";
import { referenceFor } from "@/errors/reference";
import { rethrowFromRead, rethrowFromWrite } from "@/errors/signed-out";
import {
  writeFailures,
  type LostWrite,
  type WriteFailureHandle,
  type WriteFailureStore,
} from "@/errors/write-failure";
import type { ActionOffer } from "./action-toast";
import { actionToasts } from "./action-toast-store";
import { giveUpAction, resumeAction } from "./give-up-action";
import {
  markWatchedUpToAction,
  readTitleStateAction,
  undoMarkWatchedUpToAction,
  recordWatchAction,
  undoWatchAction,
  unwatchAction,
  type TitleWriteOutcome,
} from "./watch-action";

/**
 * Every watch mark on screen, keyed by the episode it is about — with no React in it.
 *
 * The directive above is the same safety boundary `errors/write-failure.ts` draws, for
 * the same reason: `watchMarks` at the bottom of this file is one module-level object,
 * and module state on the server is shared by every request and so by every account. One
 * person's outstanding write becoming another person's struck row is not a mistake this
 * product can survive, and `"use client"` turns it into a build-time
 * client-reference error rather than a silent leak.
 *
 * ── Why the state left the row — issue #103 ──────────────────────────────────────────
 *
 * Issue #88 put the optimistic state in `EpisodeLine`; #89 extracted it to
 * `use-watch-mark.ts` so four callers could drive one write. In both, the state belonged
 * to **a component instance**. On desktop that is now wrong: `library-surface.tsx`
 * renders the TONIGHT row (#100) above the bill and the programme note (#58) beside it,
 * **at the same time**, and both can be showing the same episode. Two instances meant two
 * optimistic states, two idempotency keys, and two keys against one episode are two rows.
 *
 * A phantom rewatch does not look like a bug on any screen. 1,156 genuine rewatches are
 * already in the library (amendment
 * 4), so an extra row looks exactly like something the reader did.
 *
 * So the unit of state is **the episode**, not the surface showing it:
 *
 * ```
 * TONIGHT card   ─┐
 *                 ├─▶ one mark ─▶ one key ─▶ one row
 * programme note ─┘
 * ```
 *
 * ── The TONIGHT card is gone; the unit of state is not ────────────────────────────────
 *
 * Issue #136 deleted the desktop TONIGHT row this section names — Up next moved to its
 * own page, and the library surface it used to sit above no longer renders any per-episode
 * mark beside the programme note's. Nothing here changed with it. The unit of state was
 * never *this pairing specifically*; it was *the episode*, precisely so that whichever
 * surfaces happen to show one at once — today, or after some future surface reintroduces
 * a second one — agree by construction rather than by every caller remembering to check.
 * Keying by component instance was the mistake #103 fixed; reverting to it because one of
 * two callers left would be re-opening a bug for a component that is not there to trigger
 * it yet, on the promise that nothing else ever will be.
 *
 * ── The key names the write, not the press ───────────────────────────────────────────
 *
 * A mark mints a key when there is no write to join. It joins the last write of its own kind
 * that isn't known to be saved, unless a removal that landed, or may still land, was pressed
 * after it: then it follows the removal as a separate write. *Try again* sends its own write
 * again, which is then the last one pressed. The earlier write keeps its own key and still
 * counts when it lands. The menu's *Rewatch* shares an earlier *Rewatch*'s key, never a tick's.
 * A second tick also joins one still saving, whatever its kind.
 *
 * ── Why the whole appearance is shared, not only the key ─────────────────────────────
 *
 * A shared key alone would still leave two surfaces disagreeing about what they show, and
 * three of #103's acceptance criteria are about exactly that: a failure raises **one**
 * toast rather than one per surface, retrying from that toast resolves **both**, and both
 * read as struck once the write lands without a reload. All three are properties of one
 * write, so the appearance, the in-flight flag and the raised toast live beside the key
 * here rather than being copied per instance and kept in step by hand.
 *
 * ── A mark is never released, and what a later surface does with its own seed ────────
 *
 * Records outlive the surfaces that created them, deliberately. A toast's *Try again*
 * closure can be pressed after every surface showing that episode is gone, and a record
 * dropped underneath it would mint a fresh key — the precise bug this file exists to
 * close. The cost is a few dozen bytes per episode ever shown, and a page load clears all
 * of it.
 *
 * That leaves one question with two wrong answers: a surface mounting later arrives with
 * its own seed, read from the server, and the mark already has an appearance. Always
 * adopting the mark would let a **written** one go stale — nothing in this app reloads on
 * navigation, so a bulk import (`/import`, one client-side navigation away from the
 * library via settings) can add watches this store never saw. Always taking the newer seed
 * would un-strike an episode the reader has just marked, on any surface whose props were
 * read before that press — which is a landed write reading as a lost one.
 *
 * So the split is by whether **this store has ever written to that episode**. It has not:
 * the mark holds nothing a fresh server read does not already know, and the newer seed
 * wins. It has: the store is the only thing that knows, and the mark wins — including
 * while a write is still in flight, which no server read can see at all.
 */

export type WatchMarkPhase = "unwatched" | "marking" | "settled";

/**
 * Everything about one episode that a press changes, in one object.
 *
 * They are one piece of state and not two because every write here sets both at once and
 * a failure puts both back, from one count (`Mark.answered`). Fields updated separately
 * would make the rollback two statements that can drift out of step.
 *
 * There were three until #145. `unwatchable` said whether there was an app watch to take
 * back, because an episode whose watches were all imported offered no unwatch; unwatch
 * now removes every watch of an episode whatever recorded it, so the answer was always
 * `watched` and the field went with the rule.
 */
export interface WatchAppearance {
  /** Struck, in the reader's eye. Flips before the server has answered. */
  readonly watched: boolean;
  /**
   * How many watches this episode has, in the same eye. `watched` is `watches > 0`, and
   * the two are always applied together — no path in this file sets one without the other,
   * which is what keeps them from becoming the disagreement `EpisodeDetail` warns about.
   *
   * It is held here rather than left to the server read because the season row prints it,
   * and a `×2` that appeared one revalidation after the press would be the only part of a
   * mark that was not optimistic.
   */
  readonly watches: number;
  readonly phase: WatchMarkPhase;
}

/**
 * What a surface renders. `pending` is a fact about the write rather than about the
 * appearance, which is why it sits outside `WatchAppearance` and is not part of what a
 * rollback puts back — and sharing it is the point: while this episode's write is on the
 * wire, *every* surface showing it has a control that must not be pressed again.
 */
export interface WatchMarkView extends WatchAppearance {
  readonly pending: boolean;
}

export interface WatchMarkSeed extends WatchMarkView {
  readonly watchTargets?: readonly WatchTarget[];
}

/**
 * The episode or film a mark is about.
 */
export interface WatchSubject {
  readonly libraryEntryId: string;
  /** `null` for a film, exactly as `RecordWatchParams` already allows. */
  readonly episodeId: string | null;
}

/**
 * What the toast prints if this write is lost, taken straight off `LostWrite` rather than
 * respelled — there is one vocabulary for naming a lost write and it lives there.
 */
export type WatchNaming = Pick<LostWrite, "title" | "episode">;

/**
 * The two writes, behind an interface, so `tests/watch-marks.test.ts` can drive every
 * route back to one write without a server, a session or a database. The shapes are
 * `watch-action.ts`'s own outcomes rather than a parallel set: a fake that could answer
 * something the real caller cannot return would be a test of the fake.
 */
export interface WatchWriter {
  record(params: {
    readonly libraryEntryId: string;
    readonly episodeId: string | null;
    readonly sourceKey: string;
    readonly onlyIfUnwatched?: boolean;
  }): Promise<TitleWriteOutcome>;
  remove(params: {
    readonly libraryEntryId: string;
    readonly episodeId: string | null;
  }): Promise<TitleWriteOutcome>;
  undo(params: WatchSubject & { readonly target: WatchTarget }): Promise<TitleWriteOutcome>;
  /**
   * *Watched up to here* — issue #196. One press, one key, one transaction, and the set
   * derived server-side from the episode named here: `markWatchedUpToAction`'s own
   * docblock says why the browser does not send a list of ids.
   */
  recordUpTo(params: {
    readonly libraryEntryId: string;
    readonly upToEpisodeId: string;
    readonly sourceKey: string;
  }): Promise<TitleWriteOutcome>;
  /** Takes back exactly the rows one `recordUpTo` wrote — a painted stroke's one Undo,
   *  issue #408. `db/access.ts`'s `undoMarkWatchedUpTo` has why it is keyed by the press. */
  undoUpTo(params: {
    readonly libraryEntryId: string;
    readonly sourceKey: string;
    readonly upToEpisodeId?: string;
  }): Promise<TitleWriteOutcome>;
  setStopped(params: {
    readonly libraryEntryId: string;
    readonly stopped: boolean;
  }): Promise<TitleWriteOutcome>;
}

export interface WatchMarks {
  /**
   * Attach a surface. `initial` seeds the mark if this is the first surface to show this
   * episode, and replaces it if no write has been made against it since — but never once
   * one has (see the docblock above).
   */
  subscribe(
    subject: WatchSubject,
    initial: WatchMarkSeed,
    onChange: () => void,
  ): () => void;
  /** This episode's shared view, or `null` if no surface has ever shown it. */
  read(subject: WatchSubject): WatchMarkView | null;
  /**
   * Whether any save of this title is still unanswered, one waiting its turn included.
   */
  saving(libraryEntryId: string): boolean;
  painting(): boolean;
  startPainting(libraryEntryId: string): (() => void) | null;
  subscribeTitle(libraryEntryId: string, onChange: () => void): () => void;
  readTitleState(
    libraryEntryId: string,
    seed: Pick<TitleStateReading, "state"> & Partial<TitleStateReading>,
  ): LibraryState;
  /**
   * *Stop watching*, and *Pick it up again* or You's *Start again*. Answers whether the show
   * is now as asked: not while one is already on its way, which sends nothing. `again` is what
   * the message's *Try again* does, where that is more than sending the same.
   */
  setStopped(
    libraryEntryId: string,
    naming: WatchNaming,
    stopped: boolean,
    again?: () => void,
  ): Promise<boolean>;

  /**
   * Record a watch — or join the one already outstanding for this episode.
   *
   * `onAttempt` is called as each attempt starts, the toast's *Try again* included, and
   * answers what to call if the write lands. A retry is a new press
   * (`action-toast-store.ts`'s `begin`), so it has to be asked again and not remembered.
   */
  mark(
    subject: WatchSubject,
    naming: WatchNaming,
    onAttempt?: () => () => void,
  ): Promise<void>;
  rewatch(subject: WatchSubject, naming: WatchNaming): Promise<void>;
  /** Remove every watch of the episode or film. */
  unwatch(subject: WatchSubject, naming: WatchNaming): Promise<void>;
  /**
   * Take back the newest watch visible at this press.
   */
  undo(subject: WatchSubject, naming: WatchNaming): Promise<void>;
  /**
   * Record everything up to and including one episode — issue #196.
   *
   * `covered` is the page's regular episodes up to that point. Only `through` travels.
   * The server derives the range and returns its counts, including episodes already watched.
   */
  markUpTo(
    through: WatchSubject,
    covered: readonly WatchSubject[],
    naming: WatchNaming,
  ): Promise<UpToPress | null>;
  markStroke(
    through: WatchSubject,
    covered: readonly WatchSubject[],
    naming: WatchNaming,
    offer: Pick<ActionOffer, "message" | "undoLabel" | "posterPath">,
  ): Promise<void>;
  /**
   * Take one landed `markUpTo` press back, whole — a painted stroke's one Undo, issue
   * #408. Only watches belonging to the stroke are removed from the view. A lost delete
   * restores those watches and raises one toast, with no *Try again*.
   */
  undoUpTo(press: UpToPress, naming: WatchNaming): Promise<void>;
  /** The mark has been shown — a tick drawn, or a hold over — on whichever surface got
   *  there first. */
  settle(subject: WatchSubject): void;
}

/**
 * A `markUpTo` press that landed — what its Undo needs: the key the rows were written
 * under, and the episodes it covered.
 */
export interface UpToPress {
  readonly libraryEntryId: string;
  readonly sourceKey: string;
  readonly upToEpisodeId?: string;
  readonly covered: readonly WatchSubject[];
}

/** What a mark starts as when a write reaches an episode no surface is showing. */
const UNSEEN: WatchMarkView = {
  watched: false,
  watches: 0,
  phase: "unwatched",
  pending: false,
};

interface EpisodeWatches {
  readonly watches: number;
  readonly watchTargets?: readonly (WatchTarget | null)[];
}

const NO_WATCHES: EpisodeWatches = { watches: 0 };

type Change = ((before: EpisodeWatches) => EpisodeWatches) & { undoTarget?: WatchTarget };

interface UndoWrite {
  saved: boolean;
  inFlight: number;
  alert?: WriteFailureHandle;
}

interface WatchWrite {
  readonly sourceKey: string;
  readonly onlyIfUnwatched: boolean;
  inFlight: number;
  saved: boolean;
  raised: WriteFailureHandle | null;
  readonly landed: (() => void)[];
  /** Set on a bulk press's write of one episode, which no mark joins: tells that press's alert
   *  the episode has its watch. */
  readonly filled?: () => void;
}

/** One `markUpTo` press's own state, kept by the episode pressed. */
interface UpToWrite {
  /** The key the next press sends, until a press under it lands. */
  key: string | null;
  /** The number of the newest press. */
  asked: number;
  /** The alert, and the episodes still without the watch a lost press would have given them. */
  lost: {
    readonly raised: WriteFailureHandle;
    readonly missing: Set<Mark>;
    /** Every episode the press covered, those already watched included. */
    readonly covered: ReadonlySet<Mark>;
    /** *Try again*: the newest lost press, under its own key. */
    again(): void;
  } | null;
  retryLanded?: (press: UpToPress) => void;
}

function targetsOf(before: EpisodeWatches): readonly (WatchTarget | null)[] {
  return before.watchTargets ?? Array<null>(before.watches).fill(null);
}

function appendWatch(before: EpisodeWatches, sourceKey: string): EpisodeWatches {
  const target = `app:${sourceKey}` as const;
  const targets = targetsOf(before);
  if (targets.includes(target)) return before;
  return { watches: before.watches + 1, watchTargets: [...targets, target] };
}

interface Mark {
  /**
   * Replaced, never mutated: `useSyncExternalStore` compares snapshots by identity, and a
   * `read()` that built a fresh object each call would re-render for ever.
   */
  view: WatchMarkView;
  /** This episode's marks not known to be saved, or with an attempt still out, its own and the bulk
   *  presses over it, and its removals not known to be lost, in the order they were last pressed.
   *  What a new mark can join and whether a lost press left it undone are read from it. */
  pressed: (WatchWrite | Change)[];
  /** The one rule for the count: the page shows the last answered one, plus what the presses
   *  still out would change. A press that lands moves `answered`; a lost one only leaves `out`. */
  answered: EpisodeWatches;
  /** What each unanswered attempt would change, in the order it was pressed. */
  out: Change[];
  lostUnwatch?: WriteFailureHandle;
  /** Undo attempts and alerts are shared only by presses for the same watch. */
  undos: Map<WatchTarget, UndoWrite>;
  /** The alert for an *Undo* of a watch without a name, and how many watches were shown then. */
  unnamedUndo?: { readonly alert: WriteFailureHandle; readonly watches: number };
  /**
   * Whether this store has ever written to this episode. Not the same question as
   * *is something outstanding* — a write that landed leaves nothing outstanding and is
   * exactly the case a later surface's older seed must not overwrite.
   */
  written: boolean;
  /**
   * How many of **this episode's own** writes are on the wire right now — issue #196.
   *
   * The key outlives a failed attempt so that *Try again* can reuse it. A failed
   * mark can therefore have a key with no attempt in flight.
   *
   * A count and not a flag, because two routes back to one write can be outstanding at
   * once: the first to answer must not report the episode idle while the second is still out.
   */
  inFlight: number;
  listeners: Set<() => void>;
}

function sameView(one: WatchMarkView, other: WatchMarkView): boolean {
  return (
    one.watched === other.watched &&
    one.watches === other.watches &&
    one.phase === other.phase &&
    one.pending === other.pending
  );
}

/**
 * `|` separates the two because a uuid contains neither one — so the film whose entry is
 * `e` and episode `e` of some other entry can never collide, without this having to know
 * anything about how ids are shaped.
 */
function idOf(subject: WatchSubject): string {
  return `${subject.libraryEntryId}|${subject.episodeId ?? "film"}`;
}

export function createWatchMarks({
  writer,
  recoverState,
  failures = writeFailures,
  /** Injected so a test can read the sequence, exactly as the toast store's counter is. */
  mintKey = () => crypto.randomUUID(),
}: {
  readonly writer: WatchWriter;
  readonly recoverState?: (id: string) => Promise<TitleStateReading>;
  readonly failures?: WriteFailureStore;
  readonly mintKey?: () => string;
}): WatchMarks {
  const marks = new Map<string, Mark>();
  /**
   * The outstanding *watched up to here* press against each episode it was pressed on —
   * issue #196. The covered episodes hold their individual appearances.
   */
  const upToWrites = new Map<string, UpToWrite>();
  /** Numbers the *Unwatch*es, *Undo*s and bulk presses, to tell which was asked for later. */
  let presses = 0;
  /** How many of each title's saves are unanswered. A title with none has no entry. */
  const unanswered = new Map<string, number>();
  let painting = false;

  const titleStates = new Map<string, TitleStateReading>();
  const titleListeners = new Map<string, Set<() => void>>();
  const stopping = new Map<string, boolean>();
  const stopFailures = new Map<string, WriteFailureHandle>();

  function notifyTitle(id: string) {
    for (const listener of titleListeners.get(id) ?? []) listener();
  }

  function applyTitleReading(id: string, reading: TitleStateReading) {
    if (reading.stateReadAt < (titleStates.get(id)?.stateReadAt ?? 0)) return;
    titleStates.set(id, { state: reading.state, stateReadAt: reading.stateReadAt });
  }

  async function recoverTitleReading(id: string) {
    if (!recoverState) return;
    try {
      applyTitleReading(id, await recoverState(id));
      notifyTitle(id);
    } catch (error) {
      rethrowFromRead(error);
      // Keep the last confirmed state when the connection cannot answer the read either.
    }
  }

  /** This is the only place a save's answer can change the title state. */
  async function send(
    id: string,
    surface: string,
    write: () => Promise<TitleWriteOutcome>,
  ): Promise<TitleWriteOutcome> {
    unanswered.set(id, (unanswered.get(id) ?? 0) + 1);
    notifyTitle(id);
    try {
      const outcome = await write();
      if (outcome.ok) applyTitleReading(id, outcome);
      return outcome;
    } catch (error) {
      rethrowFromWrite(error);
      const reference = referenceFor(error, { surface });
      // The recovery read can still be pending after the lost write has been reported.
      void recoverTitleReading(id);
      return { ok: false, reference };
    } finally {
      const left = unanswered.get(id)! - 1;
      if (left === 0) unanswered.delete(id);
      else unanswered.set(id, left);
      notifyTitle(id);
    }
  }

  /** Whether a show is stopped is one thing: a newer word on it takes away a lost *Stop
   *  watching* and a lost *Start again* alike, as an older one's *Try again* would undo it. */
  function clearStopFailures(id: string): void {
    for (const key of [`${id}|true`, `${id}|false`]) {
      stopFailures.get(key)?.resolve();
      stopFailures.delete(key);
    }
  }

  async function setStopped(
    id: string,
    naming: WatchNaming,
    stopped: boolean,
    again?: () => void,
  ): Promise<boolean> {
    if (stopping.has(id)) return false;
    stopping.set(id, stopped);

    try {
      const outcome = await send(id, stopped ? "give-up" : "resume", () =>
        writer.setStopped({ libraryEntryId: id, stopped }),
      );
      if (outcome.ok) clearStopFailures(id);
      else {
        const key = `${id}|${stopped}`;
        stopFailures.set(key, raiseLost(stopFailures.get(key), {
          title: naming.title,
          reference: outcome.reference,
          retry: again ?? (() => void setStopped(id, naming, stopped)),
        }));
      }
      return outcome.ok;
    } finally {
      stopping.delete(id);
      notifyTitle(id);
    }
  }

  function ensure(subject: WatchSubject, initial: WatchMarkSeed): Mark {
    const id = idOf(subject);
    const existing = marks.get(id);
    if (existing) return existing;

    const { watchTargets, ...view } = initial;
    const fresh: Mark = {
      view,
      pressed: [],
      answered: { watches: initial.watches, watchTargets },
      out: [],
      undos: new Map(),
      written: false,
      inFlight: 0,
      listeners: new Set(),
    };
    marks.set(id, fresh);
    return fresh;
  }

  function apply(one: Mark, next: Partial<WatchMarkView>): void {
    one.view = { ...one.view, ...next };
    for (const listener of one.listeners) listener();
  }

  /**
   * One alert per lost write: a loss is quiet only while its **own kind's** alert is still
   * standing. A dismissed one, or one about the opposite write, says nothing about this loss.
   */
  function raiseLost(
    own: WriteFailureHandle | null | undefined,
    lost: LostWrite,
  ): WriteFailureHandle {
    return own?.standing() ? own : failures.raise(lost);
  }

  function shown(one: Mark): EpisodeWatches {
    return one.out.reduce((before, change) => change(before), one.answered);
  }

  /** Draw the count (`Mark.answered`'s rule). A tick being drawn goes on unless `phase` says. */
  function show(
    one: Mark,
    pending: boolean,
    phase: WatchMarkPhase = one.view.phase === "marking" ? "marking" : "settled",
  ): void {
    const { watches } = shown(one);
    const watched = watches > 0;
    apply(one, { watched, watches, phase: watched ? phase : "unwatched", pending });
  }

  function press(one: Mark, change: Change, phase: WatchMarkPhase, pending = true): void {
    one.written = true;
    one.out.push(change);
    show(one, pending, phase);
  }

  function answer(
    one: Mark,
    change: Change,
    landed: boolean,
    reading?: EpisodeWatchReading,
  ): void {
    one.out = one.out.filter((other) => other !== change);
    // A lost removal removed nothing, so it no longer stands between two marks.
    if (!landed) one.pressed = one.pressed.filter((other) => other !== change);
    if (reading) take(one, reading);
    else if (landed) {
      one.answered = change(one.answered);
      settleLostUndos(one, targetsOf(one.answered));
    }
  }

  /** Whether the last answer for the episode listed this write's key. */
  function listed(one: Mark, write: WatchWrite): boolean {
    return one.answered.watchTargets?.includes(`app:${write.sourceKey}`) ?? false;
  }

  /** Any answer that lists a lost mark's key says it was saved, whatever was pressed. A write
   *  still out is left to its own answer, which a second tick can still join. */
  function take(one: Mark, reading: EpisodeWatchReading): void {
    const watchTargets = reading.watchTargets ?? reading.appKeys.map((key) => key === null ? null : `app:${key}` as const);
    one.answered = {
      watches: reading.watches,
      watchTargets,
    };
    settleLostUndos(one, watchTargets);
    for (const write of one.pressed) {
      if (typeof write !== "function" && write.inFlight === 0 && listed(one, write)) {
        resolveMark(one, write);
      }
    }
  }

  /** Saved. While another attempt of it is out it keeps its place among the presses: an *Undo* or
   *  *Unwatch* before that attempt can still take this save away. */
  function resolveMark(one: Mark, write: WatchWrite): void {
    write.saved = true;
    if (write.inFlight === 0) one.pressed = one.pressed.filter((other) => other !== write);
    write.raised?.resolve();
    write.raised = null;
    write.filled?.();
  }

  /** A bulk save fills gaps only: it saves a lost tick and what a lost bulk press left out, never
   *  a lost *Rewatch*. */
  function resolveLostTicks(one: Mark): void {
    for (const lost of one.pressed) {
      if (typeof lost === "function") continue;
      if (lost.onlyIfUnwatched && lost.inFlight === 0) resolveMark(one, lost);
    }
  }

  /** The write a mark of this kind joins: the last one pressed since the last removal. */
  function writeToJoin(one: Mark, onlyIfUnwatched: boolean, fromWatchMenu: boolean) {
    const last = one.pressed.findLast(
      (other) =>
        typeof other === "function" ||
        (!other.filled &&
          !other.saved &&
          (other.onlyIfUnwatched === onlyIfUnwatched ||
            // A second press of a tick still saving finds the row watched. It is that tick
            // again, unless it came from the menu.
            (other.inFlight > 0 && !fromWatchMenu))),
    );
    return typeof last === "object" ? last : null;
  }

  function mark(
    subject: WatchSubject,
    naming: WatchNaming,
    onAttempt?: () => () => void,
    fromWatchMenu = false,
  ): Promise<void> {
    if (painting) return Promise.resolve();
    const one = ensure(subject, UNSEEN);
    const onlyIfUnwatched = !one.view.watched;
    const write = writeToJoin(one, onlyIfUnwatched, fromWatchMenu) ?? {
      sourceKey: mintKey(),
      onlyIfUnwatched,
      inFlight: 0,
      saved: false,
      raised: null,
      landed: [],
    };
    return attemptMark(one, write, subject, naming, onAttempt);
  }

  async function attemptMark(
    one: Mark,
    write: WatchWrite,
    subject: WatchSubject,
    naming: WatchNaming,
    onAttempt?: () => () => void,
  ): Promise<void> {
    if (write.saved || painting) return;
    if (onAttempt) write.landed.push(onAttempt());

    one.pressed = [...one.pressed.filter((other) => other !== write), write];
    write.inFlight += 1;
    one.inFlight += 1;
    const change: Change = (before) =>
      write.onlyIfUnwatched && before.watches > 0 ? before : appendWatch(before, write.sourceKey);
    press(one, change, "marking");
    const outcome = await send(subject.libraryEntryId, "record-watch", () =>
      writer.record({ ...subject, sourceKey: write.sourceKey, onlyIfUnwatched: write.onlyIfUnwatched }),
    );
    write.inFlight -= 1;
    one.inFlight -= 1;

    if (outcome.ok) {
      answer(one, change, true, outcome.episodeWatches?.[0]);
      const { phase } = one.view;
      show(one, stillPending(one), phase !== "unwatched" ? phase : write.saved ? "settled" : "marking");
      resolveMark(one, write);
      for (const landed of write.landed.splice(0)) landed();
      // A mark that started a stopped show is a newer word on it than a lost message's.
      if (outcome.state !== "abandoned") clearStopFailures(subject.libraryEntryId);
      return;
    }

    if (write.inFlight === 0) {
      write.landed.length = 0;
    }
    answer(one, change, false);
    show(one, stillPending(one), write.saved ? undefined : "settled");
    /* Another save's answer may have listed the key while this attempt was out. And what an
       earlier attempt saved may have been taken away since: then this one was the only way back. */
    const saved = write.saved
      ? write.inFlight > 0 || !leftUndone(one, write)
      : write.inFlight === 0 && listed(one, write);
    if (saved) {
      resolveMark(one, write);
      return;
    }
    write.saved = false;
    write.raised = raiseLost(write.raised, {
      title: naming.title,
      episode: naming.episode,
      reference: outcome.reference,
      retry: () => void attemptMark(one, write, subject, naming, onAttempt),
    });
  }

  /**
   * Unwatch an episode — issue #89, and every watch of it since #145.
   *
   * ── The optimistic guess is now simply right ──────────────────────────────────────
   *
   * #89 guessed *unwatched* and then corrected itself from the outcome, because the guess
   * was wrong wherever an imported watch or the earlier half of a rewatch was underneath
   * — neither of which a browser can see. Both are removed now, so a landed unwatch
   * always leaves the episode unwatched and there is nothing left to correct. What
   * follows a success is `pending: false` and the truth restated, not news.
   *
   * ── Why this one is still not offered a retry ─────────────────────────────────────
   *
   * The reason #89 gave has expired and is worth saying so: it was that a lost *delete*
   * carries no idempotency key, so re-sending one could remove a *second* watch — the
   * earlier half of a rewatch, gone silently. That cannot happen any more. This delete is
   * over a predicate rather than a row, so sending it twice removes exactly what sending
   * it once removes.
   *
   * The conclusion survives on a different footing. "The response never arrived" and "the
   * delete never happened" are still the same event from here, and the reader may well
   * have re-watched the episode in between — a *Try again* pressed against a stale toast
   * would then remove a watch they meant to keep, with nothing on screen to say so. So
   * the toast is raised without a `retry` (`errors/write-failure.ts` allows exactly this:
   * *absent when there is nothing sensible to retry*) and the episode goes back to being
   * struck. Pressing unwatch again is then a deliberate act against a row the reader can
   * see.
   */
  async function unwatch(subject: WatchSubject, naming: WatchNaming): Promise<void> {
    if (painting) return;
    const one = ensure(subject, UNSEEN);
    const noneLeft: Change = () => NO_WATCHES;
    one.pressed.push(noneLeft);
    press(one, noneLeft, "unwatched");
    const asked = (presses += 1);

    one.inFlight += 1;
    const outcome = await send(subject.libraryEntryId, "unwatch", () => writer.remove(subject));
    one.inFlight -= 1;
    answer(one, noneLeft, outcome.ok, outcome.ok ? outcome.episodeWatches?.[0] : undefined);
    show(one, stillPending(one));
    if (outcome.ok) {
      clearUnwatch(one);
      clearLostUpTo(one, asked);
    } else {
      one.lostUnwatch = raiseLost(one.lostUnwatch, { ...naming, reference: outcome.reference });
    }
  }

  /** A lost bulk press's *Try again* would mark again an episode left unwatched since, by an
   *  *Unwatch* or by an *Undo* of its only watch. */
  function clearLostUpTo(one: Mark, unwatched: number): void {
    for (const write of upToWrites.values()) {
      if (write.asked > unwatched || !write.lost?.covered.has(one)) continue;
      write.lost.raised.resolve();
      write.lost = null;
    }
  }

  function clearUnwatch(one: Mark): void {
    one.lostUnwatch?.resolve();
    one.lostUnwatch = undefined;
  }

  function settleUndo(one: Mark, target: WatchTarget, undo: UndoWrite): void {
    undo.saved = true;
    undo.alert?.resolve();
    if (undo.inFlight === 0) one.undos.delete(target);
  }

  /** A reply for the episode can settle an alert once its watch is gone. One that lists a watch
   *  without a name doesn't say that a watch with an `id:` name is gone. */
  function settleLostUndos(one: Mark, watchTargets: readonly (WatchTarget | null)[]): void {
    for (const [target, undo] of one.undos) {
      const listed = watchTargets.includes(target) ||
        (target.startsWith("id:") && watchTargets.includes(null));
      if (undo.alert && !listed) settleUndo(one, target, undo);
    }
    if (one.unnamedUndo && watchTargets.length < one.unnamedUndo.watches) {
      one.unnamedUndo.alert.resolve();
      one.unnamedUndo = undefined;
    }
  }

  /**
   * Pick the newest visible watch once. An outstanding Undo hides just its own
   * target, so a second deliberate press can take the watch underneath it.
   * A lost attempt restores its watch and offers to send the same target again.
   *
   * A watch has no name when the last answer for it came from the version before this one, which
   * lists `appKeys` alone (`null` for an import's watch), or when the last read counted watches
   * without naming them. Sent without a name, the *Undo* could take another watch, so it is lost
   * here: the usual alert, with nothing to try again and no reference, as nothing failed.
   */
  async function undo(subject: WatchSubject, naming: WatchNaming): Promise<void> {
    if (painting) return;
    const one = ensure(subject, UNSEEN);
    const { watches, watchTargets } = shown(one);
    if (watches === 0) return;
    const target = watchTargets?.at(-1);
    if (!target) {
      if (!one.unnamedUndo?.alert.standing()) {
        one.unnamedUndo = { alert: failures.raise({ ...naming, reference: null }), watches };
      }
      return;
    }
    const write = one.undos.get(target) ?? { inFlight: 0, saved: false };
    return attemptUndo(one, subject, naming, target, write);
  }

  async function attemptUndo(
    one: Mark, subject: WatchSubject, naming: WatchNaming, target: WatchTarget, write: UndoWrite,
  ): Promise<void> {
    if (write.saved || painting) return;
    const withoutTarget: Change = (before) => {
      const watchTargets = targetsOf(before).filter((one) => one !== target);
      return { watches: watchTargets.length, watchTargets };
    };
    withoutTarget.undoTarget = target;
    one.undos.set(target, write);
    one.pressed.push(withoutTarget);
    one.inFlight += 1;
    write.inFlight += 1;
    press(one, withoutTarget, "settled");
    const asked = (presses += 1);
    const outcome = await send(subject.libraryEntryId, "undo", () => writer.undo({ ...subject, target }));
    one.inFlight -= 1;
    write.inFlight -= 1;
    answer(one, withoutTarget, outcome.ok, outcome.ok ? outcome.episodeWatches?.[0] : undefined);
    show(one, stillPending(one));

    if (outcome.ok || write.saved) {
      settleUndo(one, target, write);
      if (outcome.ok && one.answered.watches === 0) {
        clearUnwatch(one);
        clearLostUpTo(one, asked);
      }
      return;
    }

    write.alert = raiseLost(write.alert, {
      ...naming,
      reference: outcome.reference,
      retry: () => void attemptUndo(one, subject, naming, target, write),
    });
  }

  /**
   * *Watched up to here* — issue #196, and the third write this store owns.
   *
   * ── Why it belongs here and not in the row that draws the control ────────────────
   *
   * It writes the same rows the per-episode mark writes, so it has to move the same
   * marks: a press on episode ten leaves nine other rows on screen that are now watched,
   * and every one of them may also be showing on another surface (this file's top
   * docblock). Held anywhere else, the two would disagree — a row would read unwatched
   * with a landed write behind it, which is the case this store exists to make
   * unreachable.
   *
   * ── One key, and its own map ─────────────────────────────────────────────────────
   *
   * The key names the press and is reused by the toast's *Try again*, exactly as `mark`'s
   * is. `upToWrites` holds it, keyed by the episode pressed, which may not even be in the
   * set (a gap behind a watched row is the case). Each covered episode's `pressed` holds
   * its own share, under the key its row is stored with.
   *
   * ── Rows arrive settled, and nothing draws ───────────────────────────────────────
   *
   * The phase goes straight to `settled` rather than through `marking`. The drawing marks
   * *the event of recording one watch*; sixty-two of them would dramatise a migration as
   * an evening's viewing (issue #196), and the rows are history rather than something
   * that just happened.
   *
   * ── One toast for the press, not one per episode ─────────────────────────────────
   *
   * The write is one transaction and either lands whole or leaves nothing behind
   * (`markWatchedUpTo`), so there is exactly one thing that can be lost and exactly
   * one thing to say about it. `raise()` is called once, here, and the per-episode marks
   * are rolled back without raising any of their own.
   *
   * ── When a lost press says so ────────────────────────────────────────────────────
   *
   * When an episode it covered shows unwatched, the presses still out counted, and no *Undo*
   * or *Unwatch* of it was pressed after this one. The alert goes once each such episode has
   * its watch: a later bulk save covered it, or an answer listed the lost press's row. It goes too
   * once an *Unwatch* asked for after the newest press lands, on any episode the press covered,
   * or an *Undo* that leaves one with no watch.
   */
  async function markUpTo(
    through: WatchSubject,
    covered: readonly WatchSubject[],
    naming: WatchNaming,
    onRetry?: () => (press: UpToPress) => void,
    /** *Try again*'s: the lost press's own key. */
    sentKey?: string,
  ): Promise<UpToPress | null> {
    if (painting) return null;
    // Before anything is marked, not after. A film has no episode list and so no control
    // (`programme-note-episodes.tsx`), which makes this a caller bug rather than a lost
    // write — but a throw raised *after* the optimistic marks were applied would leave a
    // dozen rows struck with nothing behind them, no rollback and no toast, which is
    // *a lost write is never silent* broken by the one path that is
    // supposed to be impossible. Refusing first costs nothing and cannot lie.
    const upToEpisodeId = through.episodeId;
    if (upToEpisodeId === null) {
      throw new Error("markUpTo was given a film, which has no episode to mark up to.");
    }

    const id = idOf(through);
    const write = upToWrites.get(id) ?? { key: null, asked: 0, lost: null };
    upToWrites.set(id, write);
    write.asked = presses += 1;

    const sourceKey = sentKey ?? (write.key ??= mintKey());
    const attemptedRetry = write.retryLanded;

    // Every covered row, optimistically watched and settled.
    const marked = covered.map((subject) => {
      const one = ensure(subject, UNSEEN);
      const share: WatchWrite = {
        sourceKey: `${sourceKey}:${subject.episodeId}`,
        onlyIfUnwatched: true,
        inFlight: 1,
        saved: false,
        raised: null,
        landed: [],
        filled: () => filled(write, one),
      };
      const atLeastOne: Change = (before) =>
        before.watches > 0 ? before : appendWatch(before, share.sourceKey);
      one.pressed.push(share);
      press(one, atLeastOne, one.view.watched ? one.view.phase : "settled", one.view.pending || !one.view.watched);
      return { one, atLeastOne, share };
    });

    const outcome = await send(through.libraryEntryId, "mark-watched-up-to", () =>
      writer.recordUpTo({ libraryEntryId: through.libraryEntryId, upToEpisodeId, sourceKey }),
    );

    const readings = new Map<Mark, EpisodeWatchReading>();
    if (outcome.ok) {
      for (const reading of outcome.episodeWatches ?? []) {
        const one = ensure({ libraryEntryId: through.libraryEntryId, episodeId: reading.episodeId }, UNSEEN);
        readings.set(one, reading);
        one.written = true;
      }
    }
    for (const [one, reading] of readings) {
      take(one, reading);
      resolveLostTicks(one);
    }
    const left: Mark[] = [];
    for (const { one, atLeastOne, share } of marked) {
      share.inFlight = 0;
      answer(one, atLeastOne, outcome.ok, readings.get(one));
      if (outcome.ok && !outcome.episodeWatches) resolveLostTicks(one);
      show(one, stillPending(one));
      readings.delete(one);
      if (!outcome.ok && leftUndone(one, share)) left.push(one);
      // Saved, or nothing to say about it: either way it is no longer a press to settle.
      else one.pressed = one.pressed.filter((other) => other !== share);
    }
    for (const one of readings.keys()) show(one, stillPending(one));

    if (outcome.ok) {
      if (write.key === sourceKey) write.key = null;
      write.lost?.raised.resolve();
      write.lost = null;
      const press = {
        libraryEntryId: through.libraryEntryId,
        sourceKey,
        ...(outcome.episodeWatches ? { upToEpisodeId } : {}),
        covered: outcome.episodeWatches?.map(({ episodeId }) => ({
          libraryEntryId: through.libraryEntryId, episodeId,
        })) ?? covered,
      };
      const retryLanded = write.retryLanded;
      delete write.retryLanded;
      retryLanded?.(press);
      return press;
    }

    if (write.retryLanded === attemptedRetry) delete write.retryLanded;
    if (left.length === 0) return null;
    // One toast per lost write, not one per attempt — and here, not one per episode.
    const standing = write.lost?.raised.standing() ? write.lost : null;
    write.lost = {
      raised: raiseLost(standing?.raised, {
        title: naming.title,
        episode: naming.episode,
        reference: outcome.reference,
        retry() {
          if (!painting) write.lost?.again();
        },
      }),
      missing: new Set([...(standing?.missing ?? []), ...left]),
      covered: new Set(marked.map(({ one }) => one)),
      again() {
        write.retryLanded = onRetry?.();
        void markUpTo(through, covered, naming, onRetry, sourceKey);
      },
    };
    return null;
  }

  /** Whether a lost press is why this episode is a watch short, and nothing since took it back. Any
   *  watch will do for a press that only fills a gap, one still being saved included. A *Rewatch* is
   *  one more, so only its own will. */
  function leftUndone(one: Mark, write: WatchWrite): boolean {
    const since = one.pressed.slice(one.pressed.indexOf(write) + 1);
    return (
      !(write.onlyIfUnwatched ? one.view.watched : listed(one, write)) &&
      !since.some((other) => typeof other === "function" &&
        (other.undoTarget === undefined || other.undoTarget === `app:${write.sourceKey}`))
    );
  }

  /** An episode a lost bulk press left out has its watch: the alert goes with the last one. */
  function filled(write: UpToWrite, one: Mark): void {
    write.lost?.missing.delete(one);
    if (write.lost?.missing.size !== 0) return;
    write.lost.raised.resolve();
    write.lost = null;
  }

  async function markStroke(
    through: WatchSubject,
    covered: readonly WatchSubject[],
    naming: WatchNaming,
    offer: Pick<ActionOffer, "message" | "undoLabel" | "posterPath">,
  ): Promise<void> {
    if (painting) return;
    function show(bar: ReturnType<typeof actionToasts.begin>, undo: ActionOffer["undo"]) {
      bar.show({ ...offer, title: naming.title, undo, canRun: () => !painting });
    }

    const bar = actionToasts.begin();
    const pressing = markUpTo(through, covered, naming, () => {
      const retryBar = actionToasts.begin();
      return (press) => show(retryBar, () => void undoUpTo(press, naming));
    });
    show(bar, () => {
      void pressing.then((press) => {
        if (press) return undoUpTo(press, naming);
      });
    });

    try {
      if (await pressing === null) bar.dismiss();
    } catch (error) {
      bar.dismiss();
      throw error;
    }
  }

  /**
   * Undo one landed `markUpTo` press — issue #408, a painted stroke's one Undo.
   *
   * `undoMarkWatchedUpTo` deletes the rows the stroke's key wrote. Apply that same
   * deletion to the optimistic count so a later Rewatch survives.
   */
  async function undoUpTo(stroke: UpToPress, naming: WatchNaming): Promise<void> {
    if (painting) return;
    const rows = stroke.covered.map((subject) => ({
      one: ensure(subject, UNSEEN),
      episodeId: subject.episodeId,
    }));
    const withoutStroke: Change = (before) => {
      if (before.watchTargets === undefined) return before;
      const watchTargets = before.watchTargets.filter((target) => !target?.startsWith(`app:${stroke.sourceKey}:`));
      return { watchTargets, watches: watchTargets.length };
    };

    for (const { one } of rows) {
      one.pressed.push(withoutStroke);
      one.inFlight += 1;
      press(one, withoutStroke, "settled");
    }

    const outcome = await send(stroke.libraryEntryId, "undo-mark-watched-up-to", () =>
      writer.undoUpTo({
        libraryEntryId: stroke.libraryEntryId,
        sourceKey: stroke.sourceKey,
        ...(stroke.upToEpisodeId === undefined ? {} : { upToEpisodeId: stroke.upToEpisodeId }),
      }),
    );

    const byEpisode = new Map(outcome.ok ? outcome.episodeWatches?.map((one) => [one.episodeId, one]) : []);
    for (const { one, episodeId } of rows) {
      one.inFlight -= 1;
      answer(one, withoutStroke, outcome.ok, byEpisode.get(episodeId));
      show(one, stillPending(one));
      byEpisode.delete(episodeId);
    }
    for (const [episodeId, reading] of byEpisode) {
      const one = ensure({ libraryEntryId: stroke.libraryEntryId, episodeId }, UNSEEN);
      one.written = true;
      take(one, reading);
      show(one, stillPending(one));
    }
    if (outcome.ok) return;

    failures.raise({
      title: naming.title,
      episode: naming.episode,
      reference: outcome.reference,
    });
  }

  /**
   * Whether this episode is still busy once the press it was part of has answered.
   *
   * A bulk write does not get to clear `pending` on an episode whose **own** write is
   * still on the wire — a single mark and a press through it can be outstanding at the
   * same time, and a row whose control comes back under a write it cannot see is a row
   * that can be pressed twice. A key survives a failed attempt, so check `inFlight`.
   */
  function stillPending(one: Mark): boolean {
    return one.inFlight > 0 || one.out.length > 0;
  }

  return {
    subscribe(subject, initial, onChange) {
      const one = ensure(subject, initial);
      // Listening before reseeding, so the surface that brought the newer read is told
      // about it like any other. `useSyncExternalStore` re-reads after subscribing and
      // would catch it either way; this does not make anyone depend on that.
      one.listeners.add(onChange);
      // The newer server read wins over a mark nothing has written to — and only over
      // that one. `answered` moves with it: the count a press starts from is now this one.
      // Tonight's reads don't name the watches: with the same count the names known stay, and
      // with another they go, as they may name a watch since taken back.
      const { watchTargets, ...view } = initial;
      if (!one.written) {
        const { answered } = one;
        const known = initial.watches === answered.watches ? answered.watchTargets : undefined;
        one.answered = { watches: initial.watches, watchTargets: watchTargets ?? known };
        if (!sameView(one.view, view)) apply(one, view);
      }
      return () => {
        one.listeners.delete(onChange);
      };
    },

    read(subject) {
      return marks.get(idOf(subject))?.view ?? null;
    },

    saving: (libraryEntryId) => unanswered.has(libraryEntryId),
    painting: () => painting,
    startPainting(libraryEntryId) {
      if (unanswered.has(libraryEntryId) || painting) return null;
      painting = true;
      return () => { painting = false; };
    },

    subscribeTitle(id, onChange) {
      const listeners = titleListeners.get(id) ?? new Set();
      listeners.add(onChange);
      titleListeners.set(id, listeners);
      return () => {
        listeners.delete(onChange);
        if (listeners.size === 0) titleListeners.delete(id);
      };
    },

    readTitleState(id, seed) {
      if (stopping.get(id)) return "abandoned";
      const reading = titleStates.get(id);
      return reading && reading.stateReadAt >= (seed.stateReadAt ?? 0)
        ? reading.state
        : seed.state;
    },

    setStopped,

    mark,
    rewatch: (subject, naming) => mark(subject, naming, undefined, true),
    unwatch,
    undo,
    markUpTo: (through, covered, naming) => markUpTo(through, covered, naming),
    markStroke,
    undoUpTo,

    settle(subject) {
      const one = marks.get(idOf(subject));
      // Guarded, so it cannot re-settle an episode a failure has already put back to
      // `unwatched`, and so the second surface's call is a no-op rather than a second
      // transition.
      if (!one || one.view.phase !== "marking") return;
      apply(one, { phase: "settled" });
    },
  };
}

/**
 * One title's saves, sent in the order they were pressed: each waits for the one before it to
 * be answered, saved or not. Two titles never wait for each other.
 *
 * On one page Next already sends them that way. Leaving the page is what breaks it, and the
 * order matters: *watched up to here* writes whatever the server finds unwatched, so sent past
 * an earlier save it takes that save's episodes too, and its Undo then removes them.
 */
export function inTurn(writer: WatchWriter): WatchWriter {
  const last = new Map<string, Promise<unknown>>();

  function queued<Params extends { readonly libraryEntryId: string }, Outcome>(
    send: (params: Params) => Promise<Outcome>,
  ): (params: Params) => Promise<Outcome> {
    return (params) => {
      const id = params.libraryEntryId;
      const go = () => send(params);
      const sent = last.get(id)?.then(go, go) ?? go();
      const forget = () => {
        if (last.get(id) === sent) last.delete(id);
      };
      last.set(id, sent);
      sent.then(forget, forget);
      return sent;
    };
  }

  return {
    record: queued(writer.record),
    remove: queued(writer.remove),
    undo: queued(writer.undo),
    recordUpTo: queued(writer.recordUpTo),
    undoUpTo: queued(writer.undoUpTo),
    setStopped: queued(writer.setStopped),
  };
}

/**
 * The app's one store, over the two Server Actions. A module-level instance rather than a
 * React context for a reason the toast store's own docblock only half covers: nothing
 * guarantees the surfaces that end up sharing a mark sit in the same branch of the tree —
 * the desktop pane and the phone's pushed title-detail route were on different routes
 * entirely when this store was built, and #138 retired the surface that made that concrete
 * (`up-next-dominant-card.tsx`) — so a provider would have to be mounted above every
 * caller by a component with no other reason to know any of them exists.
 */
export const watchMarks = createWatchMarks({
  recoverState: readTitleStateAction,
  writer: inTurn({
    record: (params) => recordWatchAction(params),
    remove: (params) => unwatchAction(params),
    undo: (params) => undoWatchAction(params),
    recordUpTo: (params) => markWatchedUpToAction(params),
    undoUpTo: (params) => undoMarkWatchedUpToAction(params),
    setStopped: ({ libraryEntryId, stopped }) =>
      stopped ? giveUpAction(libraryEntryId) : resumeAction(libraryEntryId),
  }),
});
