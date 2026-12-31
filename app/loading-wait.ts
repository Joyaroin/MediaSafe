import { DESTINATIONS } from "./destinations";

/** How long the router's loading screen is held back after a press on a tab. */
export const LOADING_WAIT_MS = 300;

/**
 * How long after a press the app draws the tab's loading screen itself, where the router has
 * drawn neither the page nor its own. The router's gets 100 ms first: it is the screen the
 * move ends on anyway, so the app's is only for when there is none.
 */
export const OWN_LOADING_WAIT_MS = LOADING_WAIT_MS + 100;

type Schedule = (callback: () => void, delay: number) => unknown;

let pending: { tab: string; ready: Promise<void> } | null = null;

export function loadingWaitFor(tab: string): Promise<void> | null {
  return pending?.tab === tab ? pending.ready : null;
}

/** Called for each navigation, with pathnames so changes within one tab keep their own loading. */
export function startLoadingWait(
  from: string,
  to: string,
  type: "push" | "replace" | "traverse",
  schedule: Schedule = setTimeout,
): void {
  pending = null;
  if (type === "traverse" || from === to || !DESTINATIONS.some(({ href }) => href === to)) return;

  pending = {
    tab: to,
    ready: new Promise<void>((resolve) => {
      schedule(resolve, LOADING_WAIT_MS);
    }),
  };
}

/**
 * Called for a move to `tab`, at its press. `draw` is called if the move is still under way
 * when the app's own wait is over, and from then the router's loading screen waits for the
 * page, so that one drawing never fades into the same drawing. The returned function is the
 * move's end: the page, a failed screen, or another press.
 */
export function awaitOwnLoading(
  tab: string,
  draw: () => void,
  schedule: Schedule = setTimeout,
): () => void {
  let over = false;
  let held: typeof pending = null;
  schedule(() => {
    if (over) return;
    held = pending = { tab, ready: new Promise<void>(() => {}) };
    draw();
  }, OWN_LOADING_WAIT_MS);

  return () => {
    over = true;
    if (held !== null && pending === held) pending = null;
  };
}
