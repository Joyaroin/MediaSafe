"use client";

import { useEffect } from "react";

import { HOLD_MS, HOLD_SLOP_PX } from "./(signed-in)/library/use-hold-to-select";
import { endScreenChange, runningScreenChange, takeOwnPopstate } from "./screen-change";

/**
 * Presses made while a screen is changing (issue #649).
 *
 * The browser draws a view transition from snapshots, and an element with its own
 * transition name can't be pressed while one runs. The phone bar has a name, which is what
 * holds it still, so a press on it falls through to whatever is behind it. And React holds
 * the next screen back until the running transition has finished.
 *
 * So a press on either bar ends the running transition first, and one that fell through is
 * given to the link it was made on. The browser's back and forward end it too, once Next has
 * read where they go. Presses on the page itself are not touched.
 *
 * A finger's tap needs its own handling. WebKit, Safari's engine, makes no `click` of a tap
 * that fell through the bar, so there it is seen as its touches alone (`handleTouch`).
 */

const BAR_LINK = 'nav[aria-label="Primary"] a';

/** The bar link drawn at a point. A bar that isn't shown has no size, so it matches none. */
function barLinkAt(x: number, y: number): HTMLAnchorElement | null {
  const links = [...document.querySelectorAll<HTMLAnchorElement>(BAR_LINK)];
  return (
    links.find((link) => {
      const box = link.getBoundingClientRect();
      return x >= box.left && x < box.right && y >= box.top && y < box.bottom;
    }) ?? null
  );
}

/** The bar link a press on `target` at a point is for, or `null` where it is for none. */
function barLinkFor(target: Element, x: number, y: number): HTMLAnchorElement | null {
  let link = target.closest<HTMLAnchorElement>(BAR_LINK);
  if (link === null) {
    // A hit test that skips the named bar lands on something behind it: an element the bar
    // or the screen is inside. A toast or a dialog drawn over the bar holds neither.
    const under = barLinkAt(x, y);
    const screen = document.querySelector("main");
    if (under !== null && (target.contains(under) || target.contains(screen))) link = under;
  }
  // `inert` is the phone bar while selecting; a press does nothing to it.
  return link === null || link.closest("[inert]") !== null ? null : link;
}

/** A press anywhere on the page, seen before anything else sees it. */
export function handlePress(event: MouseEvent): void {
  // A modified press asks for the link's address (a new tab), not for this screen to move.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  const target = event.target as Element;
  const link = barLinkFor(target, event.clientX, event.clientY);
  if (link === null) return;

  endScreenChange();
  // One that fell through the bar.
  if (target.closest(BAR_LINK) === null) link.click();
}

/** The one finger down on a bar link, until it lifts or turns out not to be a tap. */
let tap: { link: HTMLAnchorElement; x: number; y: number; at: number; changing: boolean } | null =
  null;

/**
 * A finger on the bar while a screen is changing. Its tap presses the link here, and the
 * browser is told to make no `click` of it, so that no browser presses twice. With no change
 * running the browser's own `click` is left to do it.
 */
export function handleTouch(event: TouchEvent): void {
  const touch = event.changedTouches[0];
  if (event.type === "touchstart") {
    // A second finger ends the tap of the first.
    const link =
      event.touches.length === 1
        ? barLinkFor(event.target as Element, touch.clientX, touch.clientY)
        : null;
    tap = link && {
      link,
      x: touch.clientX,
      y: touch.clientY,
      at: event.timeStamp,
      changing: runningScreenChange() !== null,
    };
    return;
  }
  if (tap === null) return;

  const { link, x, y, at, changing } = tap;
  const moved = Math.max(Math.abs(touch.clientX - x), Math.abs(touch.clientY - y)) > HOLD_SLOP_PX;
  if (event.type === "touchmove" && !moved) return;
  tap = null;
  if (event.type !== "touchend" || moved || !event.cancelable) return;
  if (!changing && runningScreenChange() === null) return;

  event.preventDefault();
  // A long press is no tap. `handlePress` hears this click too, and ends the change.
  if (event.timeStamp - at < HOLD_MS) link.click();
}

const TOUCHES = ["touchstart", "touchmove", "touchend", "touchcancel"] as const;

/** The browser's back or forward, heard before Next hears it. */
export function handlePopState(): void {
  // The app's back button walks history too, inside the transition that moves its screen.
  if (takeOwnPopstate()) return;

  /* Ended in a later task, after Next's listener. Skipped from here it ends between the two,
     React commits what it was holding back, that writes the screen being left over the entry
     just gone back to, and Next reads that address (#824). */
  const change = runningScreenChange();
  setTimeout(() => endScreenChange(change));
}

export function ScreenChangePresses(): null {
  useEffect(() => {
    window.addEventListener("click", handlePress, true);
    for (const type of TOUCHES) {
      // Only the lift is ever refused, so a scroll never waits for this.
      window.addEventListener(type, handleTouch, { capture: true, passive: type !== "touchend" });
    }
    window.addEventListener("popstate", handlePopState, true);
    return () => {
      window.removeEventListener("click", handlePress, true);
      for (const type of TOUCHES) window.removeEventListener(type, handleTouch, true);
      window.removeEventListener("popstate", handlePopState, true);
    };
  }, []);

  return null;
}
