"use client";

import type { ComponentProps, FocusEvent } from "react";

/** How far the keyboard's ring reaches past what it is round (`globals.css`). */
const RING_REACH = 5;

/**
 * The track of a sideways rail: an `<ol>` that keeps a tile the keyboard has reached wholly on
 * screen (spec #638, #642).
 *
 * The browser does not scroll to an element that is already partly showing, so a tile half off
 * the end of a rail would take the focus with half its ring cut away. Only the keyboard's focus
 * moves the track (`:focus-visible`), and only for a tile that is cut: a swipe, a wheel and a
 * press are untouched.
 */
export function RailTrack(props: ComponentProps<"ol">) {
  return <ol {...props} onFocus={showWhole} />;
}

/** A sideways track's `onFocus`: what the keyboard has reached is scrolled wholly into it. */
export function showWhole(event: FocusEvent<HTMLElement>) {
  const tile = event.target;
  if (!tile.matches(":focus-visible")) return;

  const box = tile.getBoundingClientRect();
  const track = event.currentTarget.getBoundingClientRect();
  if (
    box.left - RING_REACH >= Math.max(track.left, 0) &&
    box.right + RING_REACH <= Math.min(track.right, window.innerWidth)
  ) {
    return;
  }
  // To its start, which is a snap position: a smaller scroll would be snapped back.
  tile.scrollIntoView({ block: "nearest", inline: "start" });
}
