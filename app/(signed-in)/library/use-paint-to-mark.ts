"use client";

import { useCallback, useRef, useState, type RefObject } from "react";

import { pulse } from "@/app/haptics";
import {
  lastPaintable,
  newlyFilled,
  paintedThrough,
  paintStartsOn,
  type PaintEpisode,
  type PaintRow,
} from "./paint-to-mark";
import { useHoldGesture, type HoldGesture } from "./use-hold-to-select";

/**
 * Paint to mark — the binding (issue #408, handoff §11.3). `paint-to-mark.ts` holds every
 * decision; this is the pointer.
 *
 * - **The hold** is `useHoldGesture`'s, the long-press shared with hold to select —
 *   `HOLD_MS` and `HOLD_SLOP_PX`, never copied. A short hold, or one that drifts past the
 *   slop before it lands, is an ordinary tap or scroll: nothing here has touched the
 *   pointer yet, so the list scrolls and the tick's own tap records one episode.
 * - **Once it lands** the tick takes the pointer (`setPointerCapture`) and the list stops
 *   scrolling for this finger: a non-passive `touchmove` listener on the tick refuses the
 *   browser's scroll. The finger has not passed the slop yet, so no scroll has begun to be
 *   refused mid-flight. Every row's position is measured once, here — nothing scrolls for
 *   the rest of the stroke.
 * - **Moving** fills or empties ticks by `paintedThrough`, one short vibration per move
 *   that fills.
 * - **Letting go** hands the stroke to `onStroke`; a cancelled pointer records nothing.
 * - **A hold or a stroke lasts only while its tick is on the page and the page is shown**
 *   (`tick`). Another season chosen, *Up next* on another row, the list or the page gone: the
 *   tick never hears the finger lift, so it all ends there, recording nothing.
 * - **While a save of the title is unanswered** a press starts no hold: no ring, the page
 *   scrolls and a tap marks one episode. It is asked as the finger lands and again as the hold
 *   does, never as the list is drawn, so an answer that arrives under a held finger starts nothing.
 *
 * `start` is the Up next episode's index in `episodes`, or `null` when the list has none to
 * start from — and then there is no hold at all.
 */
export function usePaintToMark({
  episodes,
  today,
  list,
  saving,
  startPainting,
  onStroke,
}: {
  readonly episodes: readonly PaintEpisode[];
  readonly today: string;
  /** The list whose children are the rows, in `episodes`' order. */
  readonly list: RefObject<HTMLElement | null>;
  /** Whether a save of this title is unanswered at the moment of asking. */
  readonly saving: () => boolean;
  readonly startPainting: () => (() => void) | null;
  /** The stroke ended on purpose: `start` through `through`, both indices into `episodes`. */
  readonly onStroke: (start: number, through: number) => void;
}): {
  readonly start: number | null;
  /** How far the stroke in progress reaches, or `null` while there is none. */
  readonly through: number | null;
  readonly hold: HoldGesture;
  /** The `ref` of the tick a stroke starts from, wherever `handlers` go. */
  readonly tick: (element: HTMLElement | null) => (() => void) | undefined;
  readonly handlers: Omit<HoldGesture["handlers"], "onPointerUp" | "onPointerCancel"> & {
    onPointerUp(event: React.PointerEvent): void;
    onPointerCancel(event: React.PointerEvent): void;
    onLostPointerCapture(event: React.PointerEvent): void;
  };
} {
  const found = episodes.findIndex((one) => paintStartsOn(one, false));
  const start = found < 0 ? null : found;
  const startsNow = () => start !== null && paintStartsOn(episodes[start], saving());

  const [through, setThrough] = useState<number | null>(null);
  const pointer = useRef<{ readonly id: number; readonly element: HTMLElement } | null>(null);
  const stroke = useRef<{
    readonly start: number;
    readonly last: number;
    readonly rows: readonly PaintRow[];
    readonly element: HTMLElement;
    readonly endPainting: () => void;
    through: number;
  } | null>(null);

  const hold = useHoldGesture(
    start === null
      ? null
      : () => {
          const held = pointer.current;
          const rows = list.current;
          if (held === null || rows === null || !startsNow()) return;

          held.element.setPointerCapture(held.id);
          const endPainting = startPainting();
          if (endPainting === null) return;
          held.element.addEventListener("touchmove", refuseScroll, { passive: false });
          stroke.current = {
            start,
            last: lastPaintable(episodes, start, today),
            rows: Array.from(rows.children, (row) => {
              const box = row.getBoundingClientRect();
              return { top: box.top, bottom: box.bottom };
            }),
            element: held.element,
            endPainting,
            through: start,
          };
          setThrough(start);
          pulse();
        },
  );

  function end(): { readonly start: number; readonly through: number } | null {
    const ended = stroke.current;
    if (ended === null) return null;
    stroke.current = null;
    ended.endPainting();
    ended.element.removeEventListener("touchmove", refuseScroll);
    setThrough(null);
    return { start: ended.start, through: ended.through };
  }

  function letGo(): void {
    const held = pointer.current;
    pointer.current = null;
    hold.handlers.onPointerCancel();
    end();
    // Or a mouse let go unseen would press this tick again with its next click, anywhere.
    if (held?.element.hasPointerCapture(held.id)) held.element.releasePointerCapture(held.id);
  }

  const tick = useCallback((element: HTMLElement | null) => {
    if (element === null) return;
    const page = element.ownerDocument;
    const onVisibility = () => {
      if (page.visibilityState === "hidden") letGo();
    };
    page.addEventListener("visibilitychange", onVisibility);
    return () => {
      page.removeEventListener("visibilitychange", onVisibility);
      letGo();
    };
    // The same function for as long as the list is up, or every render would end the stroke.
    // `letGo` reads only refs and setters, so the first render's is as good as the last's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return {
    start,
    through,
    hold,
    tick,
    handlers: {
      ...hold.handlers,
      onPointerDown(event) {
        if (stroke.current || !startsNow()) return;
        pointer.current = { id: event.pointerId, element: event.currentTarget as HTMLElement };
        hold.handlers.onPointerDown(event);
      },
      onPointerMove(event) {
        const live = stroke.current;
        if (live === null) {
          hold.handlers.onPointerMove(event);
          return;
        }
        if (event.pointerId !== pointer.current?.id) return;
        const next = paintedThrough(live.rows, live.start, live.last, event.clientY);
        if (next === live.through) return;
        if (newlyFilled(live.through, next) > 0) pulse();
        live.through = next;
        setThrough(next);
      },
      onPointerUp(event) {
        if (event.pointerId !== pointer.current?.id) return;
        hold.handlers.onPointerUp();
        pointer.current = null;
        const ended = end();
        if (ended !== null) onStroke(ended.start, ended.through);
      },
      onPointerCancel(event) {
        if (event.pointerId !== pointer.current?.id) return;
        hold.handlers.onPointerCancel();
        pointer.current = null;
        end();
      },
      onPointerLeave() {
        // A captured stroke leaves the tick on its first row down; that is the gesture.
        if (stroke.current === null) hold.handlers.onPointerLeave();
      },
      onLostPointerCapture(event) {
        if (event.pointerId === pointer.current?.id) {
          pointer.current = null;
          end();
        }
      },
    },
  };
}

function refuseScroll(event: TouchEvent): void {
  event.preventDefault();
}
