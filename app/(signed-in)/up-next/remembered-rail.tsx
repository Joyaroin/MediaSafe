"use client";

import { useEffect, useRef, type ComponentProps } from "react";

import { RailTrack } from "@/app/rail-track";
import {
  keepRailOffset,
  onUpNextRestart,
  rememberedRailOffset,
} from "@/app/restoration-memory";

/** The time choice a track was last drawn under, and what it held. */
interface Drawn {
  readonly choice: string;
  readonly contents: string;
}

/** A track starts from the left when the time choice has changed what is in it (spec #722 §7). */
export function startsOver(before: Drawn | undefined, now: Drawn): boolean {
  return before !== undefined && before.choice !== now.choice && before.contents !== now.contents;
}

/** By rail. Outside the component: the choice may change while the track isn't drawn. */
const lastDrawn = new Map<string, Drawn>();

/**
 * A sideways track that comes back to where the reader left it (issue #276), and keeps what
 * the keyboard has reached on screen (`app/rail-track.tsx`). Tonight's shelf is drawn with it.
 *
 * This file owns an element, a scroll event and a `scrollLeft`. Which offset a rail comes back
 * to is decided by `app/restoration.ts`, and asserted in `tests/restoration.test.ts`.
 *
 * ── Restored in an effect ────────────────────────────────────────────────────────────
 *
 * What it holds is of a fixed width, so the track's `scrollWidth` is right on the first paint
 * and does not wait for a poster. The effect writes `0` over `0` for a reader who has not
 * been here, which is the position the track is already in.
 */
export function RememberedTrack({
  rail,
  choice,
  contents,
  children,
  ...track
}: {
  /** What its offset is remembered under. */
  rail: string;
  /** The time choice what it holds was chosen under. */
  choice: string;
  /** What it holds, as one string. */
  contents: string;
} & Omit<ComponentProps<"ol">, "ref" | "onScroll" | "onFocus">) {
  const element = useRef<HTMLOListElement | null>(null);

  useEffect(() => {
    if (element.current !== null) element.current.scrollLeft = rememberedRailOffset(rail);
  }, [rail]);

  /* After the restore above, so on a new mount this has the last word. */
  useEffect(() => {
    const now = { choice, contents };
    const before = lastDrawn.get(rail);
    lastDrawn.set(rail, now);
    if (!startsOver(before, now)) return;
    keepRailOffset(rail, 0);
    if (element.current !== null) element.current.scrollLeft = 0;
  }, [rail, choice, contents]);

  /**
   * **A re-press of the Tonight tab, issue #323.** `startUpNextOver()` has already cleared
   * the memory by the time this fires, so `rememberedRailOffset(rail)` reads `0`.
   */
  useEffect(
    () =>
      onUpNextRestart(() => {
        if (element.current !== null) element.current.scrollLeft = rememberedRailOffset(rail);
      }),
    [rail],
  );

  function recordScroll() {
    if (element.current !== null) keepRailOffset(rail, element.current.scrollLeft);
  }

  return (
    <RailTrack {...track} ref={element} onScroll={recordScroll}>
      {children}
    </RailTrack>
  );
}
