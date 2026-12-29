"use client";

/**
 * A write answered by a redirect to sign-in — issue #697.
 *
 * When the server has ended the session, a Server Action answers with a redirect to
 * `/sign-in`, and that redirect also rejects the action's promise. A `catch` round the
 * action must not take it for a failure: there is nothing to report, and a *Try again*
 * could not work. The write is still lost, so sign-in says so, once.
 *
 * Next goes to sign-in itself, but a reader who has signed in again by then is sent on from
 * there, inside the same document, and nothing would say it. So a lost write loads sign-in
 * as a page: whatever the reader ends on is new, and says it. Sign-in has its sentence, and
 * the signed-in shell raises a toast (`lost-change-toast.tsx`).
 *
 * - Round a **write**, the `catch` calls `rethrowFromWrite(error)` before anything else.
 * - Round a **read**, nothing was lost: the `catch` calls `rethrowFromRead(error)`.
 *
 * An action queued behind the redirected one, or pressed on sign-in, fails differently:
 * it is sent from `/sign-in`, which does not have it, and Next's forwarding drops the
 * redirect, so it arrives as an ordinary error. Both calls take that for the same sign-out.
 */

import { redirect, unstable_rethrow } from "next/navigation";
import { getURLFromRedirectError } from "next/dist/client/components/redirect";
import { isRedirectError } from "next/dist/client/components/redirect-error";

/**
 * `sessionStorage`, so the note is this tab's and survives the page load. Its value is the
 * document that left it, when the note is for the page that document is loading.
 */
const KEY = "mediasafe:lost-change";

/** The arrivals on screen now, each told when a note is left. */
const arrivals = new Set<() => void>();

/** A redirect to sign-in has been seen, and sign-in is not on screen yet. */
let leaving = false;

const broughtBack = () => (leaving = false);

/** The moment a document began, which no other of this tab's shares. */
const thisDocument = () => String(performance.timeOrigin);

const onSignIn = () => globalThis.window?.location.pathname === "/sign-in";

/**
 * Lets a redirect or any other of Next's own errors through, and returns for everything
 * else. Only a redirect to sign-in leaves the note.
 */
export function rethrowFromWrite(error: unknown): void {
  rethrow(error, sayOnSignIn);
}

/** `rethrowFromWrite` for a read: the same, with no note. */
export function rethrowFromRead(error: unknown): void {
  rethrow(error, () => {});
}

function rethrow(error: unknown, lost: () => void): void {
  if (isRedirectError(error) && getURLFromRedirectError(error) === "/sign-in") {
    // An answer that comes once sign-in is on screen takes the reader nowhere.
    if (!onSignIn()) {
      leaving = true;
      // A page restored from the back-forward cache has not been sent anywhere.
      window.addEventListener("pageshow", broughtBack);
    }
    lost();
  }
  unstable_rethrow(error);

  if (leaving || onSignIn()) {
    lost();
    // Thrown as a redirect, which the router handles and Sentry ignores.
    redirect("/sign-in");
  }
}

/** Leaves the note, and loads sign-in to read it unless it is on screen already. */
function sayOnSignIn(): void {
  // One is left for the page now loading, and it covers this write too.
  if (standingNote() === thisDocument()) return;

  if (onSignIn()) {
    leaveNote("here");
    return;
  }
  leaveNote(thisDocument());
  // *Back* pressed while the page loads calls the load off.
  window.addEventListener("popstate", loadAgain);
  loadSignIn();
}

/** `replace`: Next may have put sign-in in the history already, and once is enough. */
const loadSignIn = () => window.location.replace("/sign-in");

const loadAgain = () => {
  if (standingNote() === thisDocument()) loadSignIn();
};

/** Storage a browser refuses costs the sentence, and must not replace the redirect. */
function leaveNote(value: string): void {
  try {
    window.sessionStorage.setItem(KEY, value);
  } catch {
    return;
  }
  for (const tell of arrivals) tell();
}

function standingNote(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function forgetLostChange(): void {
  try {
    window.sessionStorage.removeItem(KEY);
  } catch {
    return;
  }
}

/** Whether a note stood for this document, which then says so: the note is gone. */
export function takeLostChange(): boolean {
  const note = standingNote();
  if (note === null || note === thisDocument()) return false;
  forgetLostChange();
  return true;
}

/**
 * One arrival at sign-in, as `useSyncExternalStore` reads it. It takes the note as it
 * subscribes, so the sentence stays for as long as this arrival is on screen and no later
 * one finds it. One that Next draws while sign-in loads as a page says it too, and leaves
 * the note for the page.
 */
export function createArrival() {
  let shown = false;

  return {
    subscribe(onChange: () => void): () => void {
      leaving = false;
      const take = () => {
        if (standingNote() === null) return;
        shown = true;
        takeLostChange();
        onChange();
      };
      take();
      arrivals.add(take);
      return () => void arrivals.delete(take);
    },

    read: (): boolean => shown || standingNote() !== null,
  };
}
