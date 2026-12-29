import * as React from "react";

import { screenChange } from "./nav-route";

/**
 * Where a screen change gets its direction (issue #649).
 *
 * Next tells `instrumentation-client.ts` about every navigation as it starts, inside the
 * React transition that carries it, and that is where this is called from. So a link, a
 * `router.push` and the app's own back button are all answered in one place, and no link
 * has to say which way it goes.
 *
 * The answer is a transition type. `app/(signed-in)/nav-transition.tsx` turns it into the
 * class `app/globals.css` slides; with no type a screen fades.
 */

/** How long the app's back button's mark waits for its `popstate`. A walk through history
 *  answers at once; this only ends a mark whose walk never happened. */
export const APP_BACK_MARK_MS = 1000;

/** The pathname the app's back button was pressed on, until that walk arrives. */
let appBackFrom: string | null = null;
let forget: ReturnType<typeof setTimeout> | undefined;

function takeAppBack(): string | null {
  const from = appBackFrom;
  appBackFrom = null;
  clearTimeout(forget);
  return from;
}

/**
 * The app's back button is about to walk history, which to Next is the same event as the
 * browser's own back. This is what tells the two apart.
 */
export function markAppBack(from: string): void {
  takeAppBack();
  appBackFrom = from;
  forget = setTimeout(takeAppBack, APP_BACK_MARK_MS);
}

/** A navigation has started: `url` is where it goes. */
export function announceScreenChange(url: string, type: "push" | "replace" | "traverse"): void {
  const marked = takeAppBack();
  // By the time a walk through history is announced the address bar already reads the
  // destination, so only the mark knows where it started. An unmarked walk is the
  // browser's own back or forward, which never slides.
  const from = type === "traverse" ? marked : window.location.pathname;
  if (from === null) return;

  const change = screenChange(from, new URL(url, window.location.href).pathname);
  if (change !== "fade") React.addTransitionType?.(`slide-${change}`);
}
