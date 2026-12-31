"use client";

import { readDeviceTimezone } from "@/lib/timezone";
import {
  changePutAway,
  readPutAway,
  writePutAway,
  type PutAwayChange,
  type PutAwayEntry,
} from "./put-away-cookie";

/** What the store asks of the browser. Each of the cookie's two can throw. */
export interface PutAwayDevice {
  now(): Date;
  zone(): string;
  readCookies(): string;
  writeCookie(cookie: string): void;
  /** Whether the page is on https. */
  secure(): boolean;
}

/**
 * What is put away, kept once for every time Tonight is opened, so that *Undo* in the shared
 * message acts on the list the reader is looking at, after leaving Tonight and coming back too.
 *
 * The cookie is what lasts. It is read as Tonight opens, which takes in what other tabs have
 * put away. A write that didn't take, found by reading it back, leaves the list here in charge
 * until the page is loaded again.
 *
 * **Never filled on the server**, where one module serves every reader: `open` and `edit` are
 * called from an effect and from presses alone, and the server's render draws the request's own
 * cookie (`use-put-away.ts`).
 */
export function createPutAwayStore(device: PutAwayDevice) {
  /** `null` until Tonight is first opened. */
  let entries: readonly PutAwayEntry[] | null = null;
  let refused = false;
  const listeners = new Set<() => void>();

  function publish(next: readonly PutAwayEntry[]): void {
    if (entries !== null && same(entries, next)) return;
    entries = next;
    for (const listener of listeners) listener();
  }

  function saved(now: Date): PutAwayEntry[] | null {
    if (refused) return null;
    try {
      return readPutAway(device.readCookies(), now);
    } catch {
      return null;
    }
  }

  return {
    get: () => entries,

    subscribe(onChange: () => void): () => void {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },

    /** Tonight has been opened. `drawn` is what the server drew it with. */
    open(drawn: readonly PutAwayEntry[]): void {
      const now = device.now();
      const live = () => changePutAway(entries ?? drawn, { remove: [] }, now, device.zone());
      publish(saved(now) ?? live());
    },

    edit(change: PutAwayChange): void {
      const now = device.now();
      const zone = device.zone();
      publish(changePutAway(entries ?? [], change, now, zone));

      /* Only this press goes into the cookie as it stands, even if this tab opened earlier. */
      try {
        const next = changePutAway(readPutAway(device.readCookies(), now), change, now, zone);
        device.writeCookie(writePutAway(next, now, device.secure()));
        if (!same(readPutAway(device.readCookies(), now), next)) refused = true;
      } catch {
        refused = true;
      }
    },
  };
}

function same(a: readonly PutAwayEntry[], b: readonly PutAwayEntry[]): boolean {
  return a.length === b.length && a.every(({ id, until }, at) => id === b[at].id && until === b[at].until);
}

export const putAwayStore = createPutAwayStore({
  now: () => new Date(),
  zone: readDeviceTimezone,
  readCookies: () => document.cookie,
  writeCookie: (cookie) => void (document.cookie = cookie),
  secure: () => location.protocol === "https:",
});
