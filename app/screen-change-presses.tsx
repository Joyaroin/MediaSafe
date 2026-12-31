"use client";

import { useEffect } from "react";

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

/** A press anywhere on the page, seen before anything else sees it. */
export function handlePress(event: MouseEvent): void {
  // A modified press asks for the link's address (a new tab), not for this screen to move.
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  const target = event.target as Element;
  let link = target.closest<HTMLAnchorElement>(BAR_LINK);
  let fellThrough = false;
  if (link === null) {
    // A hit test that skips the named bar lands on something behind it: an element the bar
    // or the screen is inside. A toast or a dialog drawn over the bar holds neither.
    const under = barLinkAt(event.clientX, event.clientY);
    const screen = document.querySelector("main");
    if (under !== null && (target.contains(under) || target.contains(screen))) {
      link = under;
      fellThrough = true;
    }
  }
  // `inert` is the phone bar while selecting; a press does nothing to it.
  if (link === null || link.closest("[inert]") !== null) return;

  endScreenChange();
  if (fellThrough) link.click();
}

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
    window.addEventListener("popstate", handlePopState, true);
    return () => {
      window.removeEventListener("click", handlePress, true);
      window.removeEventListener("popstate", handlePopState, true);
    };
  }, []);

  return null;
}
