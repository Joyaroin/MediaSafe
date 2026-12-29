"use client";

/**
 * A write answered by a redirect to sign-in — issue #697.
 *
 * When the server has ended the session, a Server Action answers with a redirect to
 * `/sign-in`, and that redirect also rejects the action's promise. A `catch` round the
 * action must not take it for a failure: there is nothing to report, and a *Try again*
 * could not work. The write is still lost, so sign-in says so, once.
 *
 * - Round a **write**, the `catch` calls `rethrowFromWrite(error)` before anything else.
 * - Round a **read**, nothing was lost: the `catch` calls Next's `unstable_rethrow(error)`.
 */

import { unstable_rethrow } from "next/navigation";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";

/**
 * `sessionStorage`, so the note is this tab's and survives a full page load: a redirect
 * may arrive as a client navigation or as one of those.
 */
const KEY = "mediasafe:lost-change";

/** The arrivals on screen now, each told when a note is left. */
const arrivals = new Set<() => void>();

/**
 * Lets a redirect or any other of Next's own errors through, and returns for everything
 * else. Only a redirect to sign-in leaves the note.
 */
export function rethrowFromWrite(error: unknown): void {
  if (isRedirectError(error) && getURLFromRedirectError(error) === "/sign-in") leaveNote();
  unstable_rethrow(error);
}

/** Storage a browser refuses costs the sentence, and must not replace the redirect. */
function leaveNote(): void {
  try {
    window.sessionStorage.setItem(KEY, "1");
  } catch {
    return;
  }
  for (const tell of arrivals) tell();
}

function noteStands(): boolean {
  try {
    return window.sessionStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

export function forgetLostChange(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    return;
  }
}

/**
 * One arrival at sign-in, as `useSyncExternalStore` reads it. It takes the note as it
 * subscribes, so the sentence stays for as long as this arrival is on screen and no later
 * one finds it.
 */
export function createArrival() {
  let shown = false;

  return {
    subscribe(onChange: () => void): () => void {
      const take = () => {
        if (!noteStands()) return;
        shown = true;
        forgetLostChange();
        onChange();
      };
      take();
      arrivals.add(take);
      return () => void arrivals.delete(take);
    },

    read: (): boolean => shown || noteStands(),
  };
}
