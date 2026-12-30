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
 *
 * The old page stays up while sign-in loads, and the load can cut a write off before its
 * `catch` runs. So a page on its way to sign-in takes no presses (`takeNoPresses`, issue #669).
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

/**
 * How long a page on its way takes no presses. A load that fails or is stopped can leave the
 * reader on the page, and not every browser tells the page so: the time running out is what
 * gives the presses back.
 */
const NO_PRESSES_MS = 10_000;

/** Ends the hold `takeNoPresses` began, if one stands. */
let takePresses = () => {};

/**
 * `inert`, until the reader has arrived or is seen to be staying. An open modal dialog needs
 * its own: it does not take the root's. One can open meanwhile, from a press that began before,
 * and it blocks the page behind it, so it has to be freed with the rest.
 */
function takeNoPresses(): void {
  takePresses();
  const root = globalThis.document?.documentElement;
  if (!root) return;

  const held = new Set([root]);
  const blurred: HTMLElement[] = [];
  const hold = () => {
    for (const dialog of document.querySelectorAll<HTMLElement>("dialog[open]")) held.add(dialog);
    for (const element of held) element.inert = true;
    // A browser leaves focus where it was until it next draws, and a key would still press it.
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) {
      blurred.push(focused);
      focused.blur();
    }
  };
  hold();
  const opening = new MutationObserver(hold);
  opening.observe(root, { subtree: true, attributeFilter: ["open"] });
  const timeout = setTimeout(() => takePresses(), NO_PRESSES_MS);

  takePresses = () => {
    takePresses = () => {};
    clearTimeout(timeout);
    opening.disconnect();
    for (const element of held) element.inert = false;
    // Nothing has had focus since. What an open dialog blocks, or a closed one held, takes none.
    if (document.activeElement === document.body) {
      for (const element of blurred) element.focus({ preventScroll: true });
    }
  };
}

function broughtBack(): void {
  leaving = false;
  takePresses();
}

/** *Back* pressed while the page loads calls the load off. A lost write still has to be said. */
function calledOff(): void {
  if (standingNote() === thisDocument()) loadSignIn();
  else takePresses();
}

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
      window.addEventListener("popstate", calledOff);
      takeNoPresses();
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
  loadSignIn();
}

/** `replace`: Next may have put sign-in in the history already, and once is enough. */
function loadSignIn(): void {
  takeNoPresses();
  window.location.replace("/sign-in");
}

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

/**
 * Whether a note stood for this document, which then says so: the note is gone. Asked by a
 * page that has just come on screen, so the reader has arrived.
 */
export function takeLostChange(): boolean {
  takePresses();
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
      takePresses();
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
