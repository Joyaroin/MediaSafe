"use client";

import { useEffect, useRef, useState } from "react";

import type { BulkSelection, SelectableTitle } from "./bulk-selection";

/**
 * The hold gesture itself — issue #197, and since #198 shared rather than copied a second
 * time.
 *
 * `selectable-entry.tsx` had this as its own state and its own three handlers; the phone's
 * group tile
 * needed the identical thing against a track that scrolls instead of a grid that does not,
 * and the first pass at #198 typed the whole state machine out again rather than moving it —
 * the two-axis review of #198 named that duplication and this is the fix. Nothing about the
 * mechanism was ever specific to a bill cell: it was already just *the finger stayed still
 * for `HOLD_MS`, within `HOLD_SLOP_PX`*, and both call sites want exactly that.
 *
 * ── What stays local to each caller ───────────────────────────────────────────────────
 *
 * What a tap *does* differs by surface, so `onClick` is not this hook's to own. The click a
 * landed hold's own press makes never reaches one (`refuseThisPress`).
 */
export interface HoldGesture {
  /** The press itself — `data-holding`'s value, mid-timer with the finger still down. */
  readonly holding: boolean;
  /** The overshoot — `data-landed`'s value, playing out after the hold lands. */
  readonly landed: boolean;
  /** Spread onto the element the gesture is held against — a `<button>` or a `<Link>`
   *  alike, since neither handler reaches for anything specific to either element. */
  readonly handlers: {
    onPointerDown(event: React.PointerEvent): void;
    onPointerMove(event: React.PointerEvent): void;
    onPointerUp(): void;
    onPointerCancel(): void;
    onPointerLeave(): void;
    onContextMenu: ((event: React.MouseEvent) => void) | undefined;
    onAnimationEnd(event: React.AnimationEvent): void;
  };
}

/**
 * How long a finger has to stay down. `500ms` is the platform's own long-press — iOS and
 * Android both settle around it — and the ticket's *around half a second*. Shorter turns
 * a slow tap into a selection; longer and the reader lets go before anything happens and
 * concludes the gesture does not exist.
 */
export const HOLD_MS = 500;

/**
 * How far the pointer may drift and still count as held. A finger resting on a phone moves
 * a few pixels on its own; a scroll moves many more, and a grid of 472 cells — or a track
 * flicked sideways with a thumb — is moved far more often than it is held. This is also
 * #198's whole answer to *a press that becomes a drag must not select*: a flick crosses
 * `10px` well before the timer would land, so the same slop that protects a vertical scroll
 * protects a horizontal one without a second rule.
 */
export const HOLD_SLOP_PX = 10;

/**
 * What a cell or tile that can be held has to give up, and it is all about the browser's
 * own answers to a long press.
 *
 * `select-none` stops the text-selection drag over the title. `-webkit-touch-callout` is
 * the one that matters on the device this feature is for: a long press on an `<img>` in
 * iOS Safari raises *Save Image* / *Copy*, and every artwork this gesture is held against —
 * the bill's poster, a group tile's poster — is one, so without this the gesture's own
 * headline press opens a system sheet over the thing it was meant to select.
 *
 * Added **only where the gesture exists**. On the desktop a reader can still select a
 * title's text and still right-click its artwork, exactly as before.
 */
export const HOLDABLE = "select-none [-webkit-touch-callout:none]";

/**
 * The outline on a selected cell or tile — **`text`, and not the accent issue #197 asked
 * for**. Selection is not one of `app/accent-meaning.ts`'s meanings, and an accent outline would
 * claim one of them for a title that was only picked.
 *
 * `outline`, not a border and not a shadow: a `2px` border occupies layout and would move a
 * selected cell's contents against its neighbours'; *no drop shadows at all*
 * rules out the usual answer to that. `outline` costs no layout and is not a shadow, so
 * both hold. The negative offset draws it inside the border box, so whichever box actually
 * clips to a corner at each call site — the bill cell's own `li`, a group tile's poster —
 * is what gives the outline its radius; this never restates one.
 *
 * **Picked and focused shows both** (spec #638, #642). The keyboard's ring is an `outline` too,
 * and an element draws only one, so while focused the element's outline is the ring, `3px`
 * out, and the picked outline is redrawn on `::after`, over the contents as before.
 */
export const SELECTED = [
  "relative outline-2 -outline-offset-2 outline-text",
  "focus-visible:outline-offset-3",
  "focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0",
  "focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-text",
  "focus-visible:after:content-['']",
].join(" ");

/** Ahead of everything on the page. */
const CAPTURE = { capture: true };

/**
 * **What a press has opened takes no click from that press** — issue #731. A hold lands with
 * the finger still down, and what it opens may be drawn under that finger: the browser then
 * makes the lifted finger's `mousedown` and `click` on whatever is there now, which was the
 * episode menu's *Unwatch*. So both are refused, wherever they land, the held element
 * included.
 *
 * It ends with that click, or else when the next press starts: a lift the browser never
 * reports, or one that makes no click, leaves the next tap alone. No timer, because a finger
 * can rest as long as it likes. A second finger is not the next press (`isPrimary`).
 *
 * A click with no `detail` is Enter, Space or a script, not a pointer, and is taken.
 */
export function refuseThisPress(): void {
  // The same function added twice is one listener, so two calls for one press are one.
  window.addEventListener("mousedown", refuse, CAPTURE);
  window.addEventListener("click", refuse, CAPTURE);
  window.addEventListener("pointerdown", nextPress, CAPTURE);
}

function refuse(event: MouseEvent): void {
  if (event.detail === 0) return;
  // On `mousedown` this keeps the focus where the opened dialog put it.
  event.preventDefault();
  event.stopPropagation();
  if (event.type === "click") stopRefusing();
}

function nextPress(event: PointerEvent): void {
  if (event.isPrimary) stopRefusing();
}

function stopRefusing(): void {
  window.removeEventListener("mousedown", refuse, CAPTURE);
  window.removeEventListener("click", refuse, CAPTURE);
  window.removeEventListener("pointerdown", nextPress, CAPTURE);
}

/**
 * `bulk` is read once per call rather than closed over from a stable reference, because
 * every caller already re-derives it every render from `useBulkSelection()` — a `null` on
 * the desktop, always. `title` likewise: a fresh value each render is exactly what a hold
 * started this render should act on.
 */
/**
 * **The gesture, with nothing about selection in it** — issue: the episode row and the Up
 * next row want a hold too, and what they want it to *do* is open a menu.
 *
 * Extracted rather than copied, which is `episode-line.ts`'s rule for exactly this shape
 * of thing: the `500ms`, the `10px` slop, the refused click, the unmount cleanup and the
 * `animationend` guard are five decisions each with a paragraph behind them, and a second
 * hold that re-derived four of them would differ from this one in the fifth without
 * anybody noticing.
 *
 * `onLand` is `null` where the surface has no hold — the library grid outside a selection
 * provider — and that null is what turns the whole gesture off, `onContextMenu`
 * suppression included.
 */
export function useHoldGesture(onLand: (() => void) | null): HoldGesture {
  const [holding, setHolding] = useState(false);
  const [landed, setLanded] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);

  function cancelHold(): void {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    origin.current = null;
    setHolding(false);
  }

  // A cell or tile can be unmounted mid-hold — the Library's filter field narrowing the
  // grid under the reader's finger, a route left before the timer lands. Without this the
  // timer still fires, into a store that is still very much alive, and a title the reader
  // can no longer see joins the selection.
  useEffect(() => cancelHold, []);

  function onPointerDown(event: React.PointerEvent): void {
    if (onLand === null) return;
    // Cleared here as well as on `animationend`, and the reason is
    // `prefers-reduced-motion`: `globals.css` sets `animation: none` there, so no
    // `animationend` is ever fired and the attribute set by the last hold would stay on
    // this element for the life of the mount. That is invisible while the reader's setting
    // holds, and stops being invisible the moment they turn it off — the media query stops
    // matching, the rule underneath it applies to an element already carrying the
    // attribute, and it pops on its own with nothing touching it.
    setLanded(false);
    origin.current = { x: event.clientX, y: event.clientY };
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      origin.current = null;
      refuseThisPress();
      setHolding(false);
      // Under a tab's loading screen (`tab-screen.tsx`) the reader has already pressed on. Not
      // any `inert` page: one on its way to sign-in is too (`errors/signed-out.ts`).
      if (document.querySelector("[data-own-loading]") !== null) return;
      setLanded(true);
      onLand();
    }, HOLD_MS);
  }

  function onPointerMove(event: React.PointerEvent): void {
    const from = origin.current;
    if (from === null) return;
    if (
      Math.abs(event.clientX - from.x) <= HOLD_SLOP_PX &&
      Math.abs(event.clientY - from.y) <= HOLD_SLOP_PX
    ) {
      return;
    }
    cancelHold();
  }

  return {
    holding,
    landed,
    handlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: cancelHold,
      onPointerCancel: cancelHold,
      onPointerLeave: cancelHold,
      // A long press on a phone otherwise raises the text-selection callout over the
      // element the reader is holding, which is the browser answering a gesture this app
      // has just claimed. Suppressed only where the gesture exists.
      onContextMenu: onLand === null ? undefined : (event) => event.preventDefault(),
      // `currentTarget === target` only: a check badge mounted inside plays its own
      // arrival, and an `animationend` bubbling up from it would clear this one's
      // overshoot part-way through.
      onAnimationEnd: (event) => {
        if (event.currentTarget === event.target) setLanded(false);
      },
    },
  };
}

/**
 * Hold to select — the gesture above, landing on `bulk.hold`.
 *
 * This is the whole of what the hook used to be; the body moved up so that a second
 * surface could land the same press somewhere else. `SelectableEntry` calls this and is
 * unchanged, including the `null` bulk case: no provider, no hold.
 */
export function useHoldToSelect(
  bulk: BulkSelection | null,
  title: SelectableTitle,
): HoldGesture {
  return useHoldGesture(bulk === null ? null : () => bulk.hold(title));
}
