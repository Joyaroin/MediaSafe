import * as React from "react";

import { screenChange, type ScreenChange } from "./nav-route";

/**
 * How a screen change gets its movement (issue #649).
 *
 * A link or a `router.push` is typed as it starts: Next tells `instrumentation-client.ts`
 * about it inside the React transition that carries it, so it is answered in one place and
 * no link has to say which way it goes. `app/(signed-in)/nav-transition.tsx` turns the type
 * into the class `app/globals.css` slides; with no type a screen fades. Screens slide below
 * `lg:` alone, so from it no navigation is given a type and the back button's walk fades.
 *
 * A walk through history is different. React renders a `popstate` at once, with no view
 * transition, so the app's own back button starts one itself (`walkBack`). The browser's
 * back and forward start none, and never slide.
 *
 * On a phone, a poster growing into its title page is the only movement (issue #699): the
 * screens under it change with no view transition (`holdScreensStill`).
 */

/**
 * The change of screen under way, or `null`. React starts one for a link, the router and a
 * late read (`NavTransition`), and `walkBack` for the back button. A browser with
 * `document.activeViewTransition` says which is running. In one without, React keeps its own on
 * the document until it is over (`__reactViewTransition`), and `walkBack` keeps `walk`.
 *
 * `document.getAnimations()` would say it too, and WebKit crashes in it once a screen has left
 * the page (issue #813): lint refuses it in `app/`.
 */
export function runningScreenChange(): ViewTransition | null {
  const page = document as {
    activeViewTransition?: ViewTransition | null;
    __reactViewTransition?: ViewTransition | null;
  };
  return page.activeViewTransition ?? page.__reactViewTransition ?? walk;
}

/** Ends a change, the running one unless it is given, so that its screen is there at once. */
export function endScreenChange(change = runningScreenChange()): void {
  /* Once it is ready, and not before: React reports as an error one skipped before its screen
     is drawn. A rejected `ready` is a change already skipped or failed. */
  change?.ready.then(
    () => change.skipTransition(),
    () => {},
  );
}

/** Whether screens slide in a window of this width. */
function slides(): boolean {
  return window.matchMedia("(width < 64rem)").matches;
}

let held = false;

/**
 * Where screens slide, takes view transitions away until the returned function is called,
 * and answers `null` elsewhere. React and `walkBack` both treat a document with no
 * `startViewTransition` as a browser that has none, and put the new screen there at once.
 */
export function holdScreensStill(): (() => void) | null {
  if (!slides()) return null;

  const page: { startViewTransition?: unknown } = document;
  page.startViewTransition = undefined;
  held = true;
  return () => {
    held = false;
    delete page.startViewTransition;
  };
}

let turn: "a" | "b" = "b";
let turnedFrom: string | null = null;

/**
 * Which of two names a change of screen gives its leaving animation (`app/globals.css`): the
 * other one from the change before, because WebKit takes one of the same name for the last
 * change's, already over (issue #871). A move given its type again from the same address is
 * the same change.
 */
function takeTurn(from: string | null): "a" | "b" {
  if (from === null || from !== turnedFrom) turn = turn === "a" ? "b" : "a";
  turnedFrom = from;
  return turn;
}

/** A navigation by a link or the router has started: `url` is where it goes. */
export function announceScreenChange(url: string, type: "push" | "replace" | "traverse"): void {
  if (type === "traverse") {
    // A walk leaves the address it was on, so the next move from it is a new change.
    turnedFrom = null;
    return;
  }

  const from = window.location.pathname;
  const to = new URL(url, window.location.href).pathname;
  if (from === to || !slides()) return;

  const change = screenChange(from, to);
  if (change !== "fade") React.addTransitionType?.(`slide-${change}`);
  // A change made while the screens are held still draws nothing, so it takes no turn.
  if (!held) React.addTransitionType?.(`turn-${takeTurn(from)}`);
}

/**
 * Keeps a move's type for it while it waits to be drawn. React hands every type it holds to the
 * next change of the page it draws, whichever that is, so a part of the present screen that
 * arrives during the wait takes it, and the screen then fades. So it is given again after
 * everything drawn, until `stop`, and by `again` (`giveSlideAgain`). Once the screen is there, the address is its
 * own and no type is given.
 */
export function keepScreenChange(
  url: string,
  type: "push" | "replace" | "traverse",
): { again: () => void; stop: () => void } {
  const again = () => React.startTransition(() => announceScreenChange(url, type));
  const drawn = new MutationObserver(again);
  drawn.observe(document.body, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  return { again, stop: () => drawn.disconnect() };
}

/** How long a walk through history has to draw its screen before the back button gives up
 *  on moving it. A walk answers at once; this only ends one that never happens. */
export const APP_BACK_LIMIT_MS = 1000;

let walk: ViewTransition | null = null;
let ownPopstate = false;

/** Whether the `popstate` being handled is the app's own back button's; asked once. */
export function takeOwnPopstate(): boolean {
  const own = ownPopstate;
  ownPopstate = false;
  return own;
}

/**
 * The app's back button: `history.back()`, inside a view transition so that the screen
 * slides or fades. `data-app-back` on the document element is what names the screen for it, and says
 * how it moves; `data-app-turn` says which turn it takes (`takeTurn`); `data-app-drawn` joins it once the walk has drawn, so that the screen gone
 * back to is named apart from the one left (`app/globals.css`). The walk itself, and the
 * scroll position it restores, are the browser's own.
 */
export function walkBack(change: ScreenChange): void {
  if (walk !== null) return;
  if (document.startViewTransition === undefined) {
    history.back();
    return;
  }

  const root = document.documentElement;
  const leaving = document.querySelector("main");
  root.dataset.appBack = change === "back" && slides() ? "slide-back" : "screen-fade";
  root.dataset.appTurn = takeTurn(null);

  const transition = document.startViewTransition(
    () =>
      new Promise<void>((drawn) => {
        const observer = new MutationObserver(() => {
          if (document.querySelector("main") !== leaving) finish();
        });
        const finish = () => {
          observer.disconnect();
          clearTimeout(limit);
          root.dataset.appDrawn = "";
          /* A task later: WebKit gives the scroll place back in a task after `popstate`, and
             the picture of the new screen has to be taken after it (issue #871). */
          setTimeout(drawn);
        };
        const limit = setTimeout(() => {
          ownPopstate = false;
          transition.skipTransition();
          finish();
        }, APP_BACK_LIMIT_MS);
        observer.observe(document.body, { childList: true, subtree: true });
        ownPopstate = true;
        history.back();
      }),
  );

  walk = transition;
  const over = () => {
    walk = null;
    delete root.dataset.appBack;
    delete root.dataset.appTurn;
    delete root.dataset.appDrawn;
  };
  // A skipped transition rejects `ready`; that is not a failure to report.
  transition.ready.catch(() => {});
  transition.finished.then(over, over);
}
