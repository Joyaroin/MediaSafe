"use client";

import { useEffect, useRef, type RefObject } from "react";

import { DrawnTick, WATCHED_TICK } from "@/app/(signed-in)/library/watch-mark-motion";
import { pulse } from "@/app/haptics";
import { beginHoldOver } from "./hold-over";

/**
 * **How long a card holds after a mark** — the UI overhaul's *longer pause*.
 *
 * The mark used to be a `200ms` sweep, after which the card had already moved on to the
 * next episode: the confirmation was over before the thumb had left the glass. The hold
 * keeps the card on the episode just recorded, its check filled, and then the next episode
 * rolls in. Long enough to read, short enough that catching up on five shows is not a wait.
 *
 * It is a timer and not an animation's end: a reader who has asked for reduced motion gets
 * the same time to see what was recorded.
 */
export const HOLD_MS = 1_200;

/**
 * Ends the hold after `HOLD_MS`. Keyed on `holding` alone, so a re-render during the hold
 * does not restart the clock; `onDone` is read at the moment the timer fires.
 */
export function useHold(holding: string | null, onDone: () => void): void {
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  });
  useEffect(() => {
    if (holding === null) return;
    /* Watching stays as it was for the length of the hold (`hold-over.tsx`), so a server
       render that no longer has this card cannot take it away mid-hold. */
    const release = beginHoldOver();
    const timer = setTimeout(() => done.current(), HOLD_MS);
    return () => {
      clearTimeout(timer);
      release();
    };
  }, [holding]);
}

/** The finish moment's haptic — issue #367, now `app/haptics.ts`'s one pulse. */
export function finishPulse(): void {
  pulse();
}

/**
 * The control slot while a row holds: the check filled solid.
 *
 * The check is drawn, not offered — it is not a button. The next episode is not on the row
 * yet, so there is nothing a second press could knowingly record. *Undo* is in the app's
 * shared message (`action-toast-toasts.tsx`). It takes keyboard focus for the hold, so the
 * reader who pressed the tick is not dropped at the top of the page (`kept-focus.ts`).
 *
 * Solid is `WATCHED_TICK`, and that is exactly what it says here: a watch now exists because
 * of a press on this row. Its stroke draws as the hold begins (`DrawnTick`, issue #645),
 * unless the hold was already running when the row appeared.
 *
 * **The tick never moves**, so a second tap in the same place meets this and records
 * nothing (#769).
 */
export function HeldTick({
  label,
  draws,
  stoppedAt,
}: {
  /** What a screen reader is told the tick is. */
  readonly label: string;
  /** `useDrawsMark`'s answer for this row. */
  readonly draws: boolean;
  /** Told how far the stroke had got, for a lost write's rewind. */
  readonly stoppedAt: RefObject<string | null>;
}) {
  return (
    <span
      tabIndex={-1}
      role="img"
      aria-label={label}
      data-row-action=""
      className="flex h-11 w-11 shrink-0 items-center justify-center"
    >
      <span className={WATCHED_TICK}>
        <DrawnTick className="h-4 w-4" draw={draws} stoppedAt={stoppedAt} />
      </span>
    </span>
  );
}
