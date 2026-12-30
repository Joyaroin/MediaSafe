"use client";

import * as m from "motion/react-m";
import { useRef, type Ref } from "react";

import { PosterLink } from "@/app/(signed-in)/library/poster-link";
import { useDrawsMark } from "@/app/(signed-in)/library/watch-mark-motion";
import { exit, smooth } from "@/app/motion";
import { Poster } from "@/app/poster";
import { Roll } from "@/app/roll";
import type { UpNextEntry } from "@/db/access";
import { episodeCode, startWithInWords } from "./episode-card-line";
import { HeldControl, useHold } from "./up-next-card";
import {
  MarkControl,
  pressWithPulse,
  SWIPEABLE,
  SwipeWash,
} from "./up-next-episode-row";
import { cardPicture, queuedEpisodeFullName, useUpNextMark } from "./up-next-mark";
import { useSwipeToMark } from "./use-swipe-to-mark";

/**
 * One row of Tonight's **Not started** group — issue #551. It says "Start with S1 E2 ·
 * {name}" (the starting episode's own code), carries no season count, and its tick records
 * that episode and no other.
 *
 * It has its own height and poster size (#766), so a redrawn episode row leaves it as it
 * is, until #767's shelf takes its place.
 */
export function UpNextNotStartedRow({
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
      <Body
        ref={ref}
        entry={entry}
        code={episodeCode(entry.seasonNo, entry.episodeNo)}
        episodeName={entry.episodeName}
        aboveFold={aboveFold}
        held={false}
        swipe={null}
        control={null}
      />
    );
  }
  return <MarkableRow ref={ref} entry={entry} aboveFold={aboveFold} />;
}

function MarkableRow({
  entry,
  aboveFold,
  ref,
}: {
  entry: UpNextEntry;
  aboveFold: boolean;
  ref?: Ref<HTMLLIElement>;
}) {
  const mark = useUpNextMark(entry);
  useHold(mark.held?.episodeId ?? null, mark.settle);

  const showing = entry.queue.episodes[0];
  /* Marked and its own hold over, with another still on or on its way out. */
  const leaving = mark.held === null && mark.episode?.episodeId !== showing.episodeId;
  const recorded = mark.held ?? (leaving ? showing : null);
  const press = pressWithPulse(entry, mark);
  const draws = useDrawsMark(recorded !== null);
  const stoppedAt = useRef<string | null>(null);
  const swipe = useSwipeToMark({
    enabled: recorded === null && press.episode !== null && !press.pending,
    onCommit: press.mark,
  });

  return (
    <Body
      ref={ref}
      entry={entry}
      code={episodeCode(showing.seasonNo, showing.episodeNo)}
      episodeName={showing.episodeName}
      aboveFold={aboveFold}
      held={mark.held !== null}
      swipe={swipe}
      control={
        recorded !== null ? (
          <HeldControl
            draws={draws}
            stoppedAt={stoppedAt}
            onUndo={mark.undoable === null || leaving ? null : mark.undo}
            undoLabel={`Undo marking ${queuedEpisodeFullName(recorded)} watched`}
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

function Body({
  entry,
  code,
  episodeName,
  aboveFold,
  held,
  swipe,
  control,
  ref,
}: {
  entry: UpNextEntry;
  code: string;
  episodeName: string | null;
  aboveFold: boolean;
  held: boolean;
  swipe: ReturnType<typeof useSwipeToMark> | null;
  control: React.ReactNode;
  ref?: Ref<HTMLLIElement>;
}) {
  const picture = cardPicture(entry);

  return (
    <m.li
      ref={ref}
      layout="position"
      transition={smooth}
      exit={{ opacity: 0, transition: exit }}
      className={`${held ? `${ROW} watch-hold` : ROW} ${SWIPEABLE}`}
      {...swipe?.handlers}
    >
      {swipe === null ? null : <SwipeWash wash={swipe.wash} />}
      <PosterLink
        libraryEntryId={entry.libraryEntryId}
        posterPath={entry.posterPath}
        grows
        aria-label={`${entry.titleName} — ${code}${episodeName === null ? "" : `, ${episodeName}`}`}
        className="pressable group relative flex min-w-0 flex-1 items-center gap-3"
      >
        <Poster
          posterPath={picture.kind === "poster" ? picture.path : null}
          name={entry.titleName}
          width={POSTER_WIDTH}
          className={POSTER}
          aboveFold={aboveFold}
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-row font-semibold leading-tight text-text">
            {entry.titleName}
          </p>
          <Roll rollKey={`${code}|${episodeName ?? ""}`} className="mt-0.5 h-5">
            <span className="block truncate text-meta leading-5 text-dim">
              {startWithInWords(entry.seasonNo, entry.episodeNo, episodeName)}
            </span>
          </Roll>
        </div>
      </PosterLink>
      {control}
    </m.li>
  );
}

const ROW =
  "relative flex h-16 items-center gap-3 overflow-hidden border-b border-hair last:border-b-0 lg:h-[68px]";
const POSTER = "w-9 shrink-0 [--poster-radius:var(--radius-1)]";
const POSTER_WIDTH = 36;
