"use client";

import { useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import Link from "next/link";
import { useEffect, useRef, type Ref } from "react";

import { carryPoster } from "@/app/poster-handoff-memory";
import {
  DrawnTick,
  RECORDING_GLYPH,
  RECORDING_HIT_BOX,
  useDrawsMark,
  WATCHED_TICK,
} from "@/app/(signed-in)/library/watch-mark-motion";
import type { DestinationHref } from "@/app/destinations";
import { exit, smooth } from "@/app/motion";
import { PendingLine } from "@/app/pending-line";
import { Poster } from "@/app/poster";
import { flyPosterToTab } from "@/app/poster-flight";
import { Roll } from "@/app/roll";
import { IN_FLIGHT } from "@/errors/recovery-buttons";
import {
  isPendingEntry,
  type QueuedEpisode,
  type UpNextEntry,
  type UpNextPendingEntry,
  type UpNextRailEntry,
} from "@/db/access";
import { episodeCode, seasonCountInWords, startWithInWords } from "./episode-card-line";
import {
  finishesSomething,
  finishFactsFor,
  finishLine,
  leavesFor,
  WATCHED,
} from "./finish-line";
import { finishPulse, HeldControl, useHold } from "./up-next-card";
import { ROW, ROW_POSTER, ROW_POSTER_WIDTH } from "./up-next-card-styles";
import { useSwipeToMark } from "./use-swipe-to-mark";
import {
  cardPicture,
  queuedEpisodeFullName,
  seasonProgress,
  useUpNextMark,
  type CardPicture,
  type SeasonProgress,
  type UpNextMark,
} from "./up-next-mark";

/**
 * One row of Tonight's *Also ready* — Charcoal, issue #400 (handoff §6, §8.1).
 *
 * `up-next-episode-card.tsx` is where this content was worked out and its rules still
 * hold: the code line, the one count, the label that names the episode in full, the title's
 * poster rather than the episode's still (#320), no air date or runtime (#321).
 *
 * ── A row again, at the handoff's measure ────────────────────────────────────────────
 *
 * `64px` (`68px` on a desktop), a `36` by `54` poster, the title at Row size, the code and
 * the episode's name on a Meta line under it, the tick at the end, a hairline between rows.
 * The UI overhaul's raised cards and the season bar on each poster go: the season's
 * progress is the featured episode's to show (`tonight-featured.tsx`), and a list of
 * cards each carrying a bar was seven bars saying one thing each.
 *
 * ── The mark holds, then advances ────────────────────────────────────────────────────
 *
 * A press records the episode at once (`watch-marks.ts`, optimistic as ever), and the row
 * then **holds** on the episode it just recorded for `HOLD_MS`: washed, the tick filled and
 * drawn, *Undo* beside it with the ring draining round the tick. When the hold ends only
 * the episode line rolls to the next episode, or — if that was the last aired episode — the
 * row leaves. `useUpNextMark`'s `held` is the episode being held, and the store's own
 * `marking` phase is the hold: nothing new is stored.
 *
 * ── Nothing teleports — issue #407 (handoff §11.2) ───────────────────────────────────
 *
 * - **The line rolls** (`Roll`), on `--dur-roll`: at the end of the hold, and into the
 *   finish line when the press finished a season. A plain mark leaves the
 *   line as it is through the hold; the tick and the ring are the confirmation.
 * - **A lost write rewinds**: the tick empties on `--dur-travel` while the toast arrives
 *   (`lost`, `tick-rewind`), its stroke carrying on from where the drawing had got to.
 * - **A finished row leaves for its tab**: it closes (the rows below take its place by
 *   layout, on `smooth`) and a copy of its poster travels to Coming up or Library, whose
 *   icon nods (`poster-flight.ts`). A row that leaves only because it became the featured
 *   episode just closes.
 *
 * ── The featured episode is not a row any more ───────────────────────────────────────
 *
 * Until Charcoal it was this component drawn wide (#362). It is `TonightFeatured` now, a
 * block of its own over its artwork, reading the same store through the same hook — so a
 * mark, a hold, an Undo and an advance behave there exactly as here, by construction.
 */
export function UpNextEpisodeRow({
  entry,
  aboveFold = false,
  ref,
}: {
  entry: UpNextEntry;
  aboveFold?: boolean;
  /** `AnimatePresence`'s, so a leaving row can be lifted out of the flow as it closes. */
  ref?: Ref<HTMLLIElement>;
}) {
  if (entry.queue.episodes.length === 0) {
    return (
      <RowBody
        ref={ref}
        entry={entry}
        code={episodeCode(entry.seasonNo, entry.episodeNo)}
        episodeName={entry.episodeName}
        finish={null}
        held={false}
        picture={cardPicture(entry)}
        progress={seasonProgress(entry, null, 0)}
        aboveFold={aboveFold}
        leavesFor={null}
        control={null}
      />
    );
  }

  return <MarkableRow ref={ref} entry={entry} aboveFold={aboveFold} />;
}

/**
 * One row of Tonight's **Not started** group — issue #551. The same row as *Also ready*'s, with
 * the line "Start with S01 · E02 · {name}" (the starting episode's own code) and no season count,
 * and the same mark ring.
 *
 * Marking records the show's starting episode and the row holds, then closes in place by the
 * existing close motion (`useNotStartedOnList` lets it go); the show is in Also ready on the
 * next read. No new motion.
 */
export function UpNextNotStartedRow({
  entry,
  aboveFold = false,
  ref,
}: {
  entry: UpNextEntry;
  aboveFold?: boolean;
  ref?: Ref<HTMLLIElement>;
}) {
  if (entry.queue.episodes.length === 0) {
    return (
      <RowBody
        ref={ref}
        entry={entry}
        code={episodeCode(entry.seasonNo, entry.episodeNo)}
        episodeName={entry.episodeName}
        finish={null}
        held={false}
        picture={cardPicture(entry)}
        progress={seasonProgress(entry, null, 0)}
        aboveFold={aboveFold}
        leavesFor={null}
        startsHere
        control={null}
      />
    );
  }

  return <MarkableRow ref={ref} entry={entry} aboveFold={aboveFold} startsHere />;
}

/**
 * Which episode a markable entry is showing, and how far through its run it is — the one
 * reading the row and the featured block both draw from, so they cannot disagree.
 */
export function shownFor(
  entry: UpNextEntry,
  mark: Pick<UpNextMark, "held" | "episode">,
): {
  readonly showing: QueuedEpisode;
  /** How many of the run are marked: the held episode is one of them. */
  readonly marked: number;
} {
  /* The episode on the card: the one being held while the hold lasts, otherwise the first
     unwatched one in the run (or the run's last, if a capped run has gone dry). */
  const shownAt =
    mark.held !== null
      ? indexOf(entry, mark.held)
      : mark.episode === null
        ? entry.queue.episodes.length
        : indexOf(entry, mark.episode);
  const spent = shownAt >= entry.queue.episodes.length;
  return {
    showing: entry.queue.episodes[spent ? entry.queue.episodes.length - 1 : shownAt],
    marked: mark.held !== null ? shownAt + 1 : shownAt,
  };
}

/**
 * The tick's accessible name — handoff §8.1: it names the title and, for an episode, the
 * episode. The row prints the code but never the season word, so this is the only thing
 * that says in full which episode a press records.
 */
export function markLabel(titleName: string, episode: QueuedEpisode | null): string {
  return episode === null
    ? `Mark ${titleName} watched`
    : `Mark ${titleName}, ${queuedEpisodeFullName(episode)}, watched`;
}

/** The press, with the finish pulse that goes with it rather than with the render. */
export function pressWithPulse(entry: UpNextEntry, mark: UpNextMark): UpNextMark {
  return {
    ...mark,
    mark() {
      if (mark.episode !== null && finishesSomething(entry, mark.episode)) {
        finishPulse();
      }
      mark.mark();
    },
  };
}

function MarkableRow({
  entry,
  aboveFold,
  startsHere = false,
  ref,
}: {
  entry: UpNextEntry;
  aboveFold: boolean;
  /** A row of the Not started group (#551): it offers the show's starting episode only
   *  (its earliest aired one, #603). */
  startsHere?: boolean;
  ref?: Ref<HTMLLIElement>;
}) {
  const mark = useUpNextMark(entry);

  useHold(mark.held?.episodeId ?? null, mark.settle);

  const shown = shownFor(entry, mark);
  /* A Not started row never rolls on to the next episode: it says where the show starts, and
     once that is marked the row closes (`stillNotStarted`) rather than becoming a second
     episode's row. */
  const showing = startsHere ? entry.queue.episodes[0] : shown.showing;
  const marked = shown.marked;
  const progress = seasonProgress(entry, showing, marked);

  /* Spent and no longer holding: the list has already let this row go
     (`useEntriesOnRail`), and this is the row as it closes — on its finish line, its tick
     filled, on its way to the tab it now belongs to. A Not started row closes the same way
     once its starting episode is marked and the hold is over, with no tab to travel to: the
     show is in Also ready on the next read. */
  const leaving = startsHere
    ? mark.held === null && mark.episode?.episodeId !== showing.episodeId
    : mark.finished && mark.held === null;
  const recorded = mark.held ?? (leaving ? showing : null);
  const line =
    recorded === null || startsHere ? WATCHED : finishLine(finishFactsFor(entry, recorded));
  const press = pressWithPulse(entry, mark);
  const draws = useDrawsMark(mark.held !== null || leaving);
  /* How far the held tick's stroke had got, for the rewind if its write is lost. */
  const stoppedAt = useRef<string | null>(null);

  /* Swipe to mark (issue #408) is the tick's press by another route, so it is live exactly
     when the tick is. */
  const swipe = useSwipeToMark({
    enabled: recorded === null && press.episode !== null && !press.pending,
    onCommit: press.mark,
  });

  return (
    <RowBody
      ref={ref}
      entry={entry}
      code={episodeCode(showing.seasonNo, showing.episodeNo)}
      episodeName={showing.episodeName}
      finish={line === WATCHED ? null : line}
      held={mark.held !== null}
      picture={mark.picture}
      progress={progress}
      aboveFold={aboveFold}
      leavesFor={leaving && !startsHere ? leavesFor(entry, showing) : null}
      startsHere={startsHere}
      swipe={swipe}
      control={
        mark.held !== null || leaving ? (
          <HeldControl
            draws={draws}
            stoppedAt={stoppedAt}
            onUndo={mark.undoable === null || leaving ? null : mark.undo}
            undoLabel={
              recorded === null ? "" : `Undo marking ${queuedEpisodeFullName(recorded)} watched`
            }
          />
        ) : (
          <MarkControl
            titleName={entry.titleName}
            mark={press}
            armed={swipe.armed}
            stoppedAt={stoppedAt}
          />
        )
      }
    />
  );
}

function indexOf(entry: UpNextEntry, episode: QueuedEpisode): number {
  const at = entry.queue.episodes.findIndex(
    (one) => one.episodeId === episode.episodeId,
  );
  return at < 0 ? 0 : at;
}

function RowBody({
  entry,
  code,
  episodeName,
  finish,
  held,
  picture,
  progress,
  aboveFold,
  leavesFor,
  startsHere = false,
  swipe = null,
  control,
  ref,
}: {
  entry: UpNextEntry;
  code: string;
  episodeName: string | null;
  /** The finish line (#367) the row says in place of the episode while it holds on a
   *  season's last episode, or `null`. */
  finish: string | null;
  /** The row is holding after a mark — washed. */
  held: boolean;
  picture: CardPicture;
  /** The season the episode belongs to: watched before it, against aired. */
  progress: SeasonProgress;
  aboveFold: boolean;
  /** The tab this row's poster travels to as it leaves, or `null` when it is not leaving
   *  for one. */
  leavesFor: DestinationHref | null;
  /** A Not started row (#551): "Start with S01 · E01 · name" (the starting episode's own code),
   *  and no season count. */
  startsHere?: boolean;
  /** Swipe to mark's binding, on a row that can be marked (`useSwipeToMark`). */
  swipe?: SwipeBinding | null;
  control: React.ReactNode;
  ref?: Ref<HTMLLIElement>;
}) {
  const label = `${entry.titleName} — ${code}${episodeName === null ? "" : `, ${episodeName}`}`;
  const link = useRef<HTMLAnchorElement>(null);
  useFlightOnLeave(link, leavesFor);

  return (
    /* `layout`, so the rows below take a leaving row's place on `smooth`; `exit`, so the
       one leaving fades as they close over it (`tonight-list.tsx`'s `AnimatePresence`
       lifts it out of the flow). */
    <m.li
      ref={ref}
      layout="position"
      transition={smooth}
      exit={{ opacity: 0, transition: exit }}
      className={`${held ? `${ROW} watch-hold` : ROW} ${SWIPEABLE}`}
      {...swipe?.handlers}
    >
      {swipe === null ? null : <SwipeWash wash={swipe.wash} />}
      <Link
        ref={link}
        href={`/titles/${entry.libraryEntryId}`}
        onClick={(event) => carryPoster(entry.libraryEntryId, entry.posterPath, event.currentTarget)}
        aria-label={label}
        className="pressable group relative flex min-w-0 flex-1 items-center gap-3"
      >
        {/* No morph name — the UI overhaul. The title page has a loading screen, and Next
            commits that first, so a list poster and the hero never land in the same commit
            and the morph could never form. The poster still travels as a picture
            (`carryPoster`), so the loading screen shows it at once. */}
        <Poster
          posterPath={picture.kind === "poster" ? picture.path : null}
          name={entry.titleName}
          width={ROW_POSTER_WIDTH}
          className={ROW_POSTER}
          aboveFold={aboveFold}
        />

        <div className="min-w-0 flex-1">
          <p className="truncate text-row font-semibold leading-tight text-text">
            {entry.titleName}
          </p>

          {/* The episode line rolls when it changes — the next episode after the hold, or the
              finish line in its place — so the row keeps its height and nothing else moves. */}
          <Roll
            rollKey={
              finish ??
              (startsHere
                ? `start|${code}|${episodeName ?? ""}`
                : `${code}|${episodeName ?? ""}|${progress.watched}/${progress.released}`)
            }
            className="mt-0.5 h-5"
          >
            {/* `h-5` and `leading-5` on both lines: the finish line is a size larger, and the
                title above must not shift when it rolls in. */}
            {finish !== null ? (
              <span className="finish-line block truncate text-row leading-5 text-text">
                {finish}
              </span>
            ) : (
              <span className="flex min-w-0 items-baseline gap-x-2 text-meta leading-5">
                {/* The code, then the episode's name where TMDB has one: an episode is
                    never referred to by number alone, and the code has said it once. */}
                <span className="truncate text-dim">
                  {startsHere
                    ? startWithInWords(entry.seasonNo, entry.episodeNo, episodeName)
                    : episodeName === null
                      ? code
                      : `${code} · ${episodeName}`}
                </span>
                {/* `data-numeric` is the tabular-figures hook. The season's count, the same
                    unit as the featured slot's "N of M". A Not started row carries none. */}
                {startsHere ? null : (
                  <span className="shrink-0 text-dim" data-numeric>
                    {seasonCountInWords(progress)}
                  </span>
                )}
              </span>
            )}
          </Roll>
        </div>
      </Link>

      {control}
    </m.li>
  );
}

type SwipeBinding = ReturnType<typeof useSwipeToMark>;

/**
 * Where a row's swipe is read: horizontal movement is the row's, vertical movement still
 * scrolls the list natively, and a pinch still zooms. `isolate`, so the wash can sit under
 * everything the row draws without leaving it.
 */
export const SWIPEABLE = "isolate [touch-action:pan-y_pinch-zoom]";

/**
 * Swipe to mark's wash — `text` at 12%, growing from the row's left edge under the finger
 * (handoff §11.3). A full-width layer scaled on `x`, so the row never moves and no size is
 * animated.
 */
export function SwipeWash({ wash }: { readonly wash: SwipeBinding["wash"] }) {
  return (
    <m.span
      aria-hidden="true"
      data-swipe-wash=""
      className="pointer-events-none absolute inset-0 -z-10 origin-left bg-[color-mix(in_oklab,var(--color-text)_12%,transparent)]"
      style={{ scaleX: wash }}
    />
  );
}

/**
 * Sends the row's poster to `leavesFor` the moment the row starts to leave the list —
 * `AnimatePresence` has let it go and is playing its exit. Once: an exit does not come
 * back. A row that leaves for no tab (`null`) — it became the featured episode — sends
 * nothing.
 */
export function useFlightOnLeave(
  within: React.RefObject<HTMLElement | null>,
  leavesFor: DestinationHref | null,
): void {
  const present = useIsPresent();
  useEffect(() => {
    if (present || leavesFor === null) return;
    const poster = within.current?.querySelector(".poster");
    if (poster) flyPosterToTab(poster, leavesFor);
  }, [present, leavesFor, within]);
}

/**
 * The tick. Built on `RECORDING_HIT_BOX` and `IN_FLIGHT` like every recording control
 * (#304), so it presses with the loudest register and cannot be pressed twice in flight.
 * The not-watched face (`RECORDING_GLYPH`): the Up next ring is the featured episode's.
 */
const CHECK_HIT_BOX = `${RECORDING_HIT_BOX} ${IN_FLIGHT}`;

function MarkControl({
  titleName,
  mark,
  armed = false,
  stoppedAt,
}: {
  titleName: string;
  mark: UpNextMark;
  /** A swipe has crossed its threshold: the tick shows filled, as letting go would record. */
  armed?: boolean;
  /** How far the held tick's stroke had got, where a lost write takes it up again. */
  stoppedAt: React.RefObject<string | null>;
}) {
  const { episode, pending, lost } = mark;

  /* A capped run that went dry — `UpNextQueue`'s own table has the case. The slot offers
     nothing and the row keeps its height from the poster. */
  if (episode === null) return null;

  return (
    <button
      type="button"
      onClick={mark.mark}
      disabled={pending}
      aria-label={markLabel(titleName, episode)}
      className={CHECK_HIT_BOX}
    >
      {/* A lost write empties the tick slowly, the reverse of its filling (issue #407). */}
      <span
        className={
          armed ? WATCHED_TICK : lost ? `${RECORDING_GLYPH} tick-rewind` : RECORDING_GLYPH
        }
      >
        <DrawnTick className="h-4 w-4" draw={lost} from={stoppedAt} />
      </span>
    </button>
  );
}

export function UpNextPendingRow({
  entry,
  aboveFold = false,
}: {
  entry: UpNextPendingEntry;
  aboveFold?: boolean;
}) {
  return (
    <m.li layout className={ROW}>
      <Link
        href={`/titles/${entry.libraryEntryId}`}
        className="pressable flex min-w-0 flex-1 items-center gap-3"
        /* The poster is `aria-hidden` and the pending line is a live region rather than a
           label, so this is the whole of what a screen reader hears for the link. */
        aria-label={`${entry.titleName} — episodes still arriving`}
      >
        {/* The same box the episode row draws, so a pending row is exactly the height of
            the row it becomes once the mirror lands. */}
        <Poster
          posterPath={entry.posterPath}
          name={entry.titleName}
          width={ROW_POSTER_WIDTH}
          className={ROW_POSTER}
          aboveFold={aboveFold}
        />

        <div className="min-w-0 flex-1">
          <p className="truncate text-row font-semibold leading-tight text-text">
            {entry.titleName}
          </p>
          <div className="mt-0.5">
            <PendingLine />
          </div>
        </div>
      </Link>
    </m.li>
  );
}

export { isPendingEntry, type UpNextRailEntry };
