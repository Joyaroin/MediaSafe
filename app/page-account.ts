"use client";

/**
 * A page belongs to the account it was opened for — issue #863. Its failure messages, *Undo*
 * and tabs' kept copies are that account's, and last as long as the document does. So once a
 * page of another account has opened, this one loads itself afresh the next time it is looked at
 * or pressed.
 *
 * Each signed-in page says in `localStorage`, as it opens, which account it is for. The other
 * pages hear that, and look again when they come back into view and at each press. What goes on
 * sending saves after its press asks `pageIsStillItsAccounts` before each one: the old page runs
 * until the new one arrives.
 *
 * It loads once: only the opening says an account, a load is drawn for the account signed in,
 * and storing the value already there is heard by nobody.
 */

import { PRESS_AGAIN_WAIT_MS } from "./loading-wait";

const KEY = "mediasafe:page-account";

/** What a press is made with: a finger or mouse, a key, assistive technology, a picker. */
const PRESSES = ["pointerdown", "keydown", "click", "change"] as const;
/** As an object: Node's `removeEventListener` doesn't read a bare `true`. */
const CAPTURING = { capture: true };

export interface PageAccountBrowser {
  readonly window: EventTarget & {
    readonly localStorage: Pick<Storage, "getItem" | "setItem">;
  };
  readonly document: EventTarget & { readonly visibilityState: string };
  online(): boolean;
  load(): void;
  now(): number;
}

/**
 * One document's: `open` is called for each drawing of the signed-in shell in it. `isStill`
 * asks for the load when the answer is no.
 */
export function createPageAccount(browser: PageAccountBrowser) {
  let opened: string | null = null;
  let askedAt = -Infinity;
  let isStill = () => true;

  function open(account: string): () => void {
    if (opened === null) {
      try {
        browser.window.localStorage.setItem(KEY, account);
      } catch {
        // A page that can't say itself doesn't compare: it would find another's word at
        // every look, after every load.
        return () => {};
      }
      opened = account;
    }

    /** Another account is signed in, or this drawing is for another than the document's. */
    function stale(): boolean {
      if (account !== opened) return true;
      try {
        const said = browser.window.localStorage.getItem(KEY);
        return said !== null && said !== opened;
      } catch {
        return false;
      }
    }

    function loadAfresh(): void {
      // Offline, the load would leave the app on the browser's own error page. A load asked
      // for is left to arrive, as a tab's is (`tab-moves.tsx`).
      if (!browser.online() || browser.now() - askedAt < PRESS_AGAIN_WAIT_MS) return;
      askedAt = browser.now();
      browser.load();
    }

    const look = () => {
      if (stale()) loadAfresh();
    };
    isStill = () => {
      look();
      return !stale();
    };
    // Going out of view is also what a page being left does: a load then would take its place.
    const seen = () => {
      if (browser.document.visibilityState === "visible") look();
    };
    const press = (event: Event) => {
      if (!stale()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      loadAfresh();
    };

    const watched = ["storage", "pageshow", "online"] as const;
    for (const type of watched) browser.window.addEventListener(type, look);
    browser.document.addEventListener("visibilitychange", seen);
    // Capturing on the window, so before anything the app listens with.
    for (const type of PRESSES) browser.window.addEventListener(type, press, CAPTURING);
    look();

    return () => {
      for (const type of watched) browser.window.removeEventListener(type, look);
      browser.document.removeEventListener("visibilitychange", seen);
      for (const type of PRESSES) browser.window.removeEventListener(type, press, CAPTURING);
    };
  }

  return { open, isStill: () => isStill() };
}

/** The app's own, over the browser's. */
export const { open: openPageFor, isStill: pageIsStillItsAccounts } = createPageAccount({
  get window() {
    return window;
  },
  get document() {
    return document;
  },
  online: () => navigator.onLine,
  load: () => window.location.reload(),
  now: () => performance.now(),
});
