"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { readDeviceTimezone } from "@/lib/timezone";
import {
  changePutAway,
  PUT_AWAY_COOKIE,
  readPutAway,
  writePutAway,
  type PutAwayChange,
  type PutAwayEntry,
} from "./put-away-cookie";

function browserCookie(): string | null {
  try {
    return document.cookie;
  } catch {
    return null;
  }
}

export function usePutAway(initial: readonly PutAwayEntry[]) {
  const [entries, setEntries] = useState(initial);
  const current = useRef(entries);

  /* Back can restore a cached server render. The first HTML already used the request's cookie. */
  useLayoutEffect(() => {
    const cookie = browserCookie();
    if (cookie === null) return;
    current.current = readPutAway(cookie, new Date());
    setEntries(current.current);
  }, []);

  function edit(change: PutAwayChange): void {
    const pressedAt = new Date();
    const zone = readDeviceTimezone();
    const next = changePutAway(current.current, change, pressedAt, zone);
    current.current = next;
    setEntries(next);

    function write() {
      try {
        const now = new Date();
        const saved = readPutAway(document.cookie, now);
        const edited = changePutAway(saved, change, now, zone, pressedAt);
        document.cookie = writePutAway(edited, now, location.protocol === "https:");
      } catch {
        // The in-page choice still works when the browser declines the cookie.
      }
    }

    /* A tab changes only the ids it acted on. Serialize the read and write across tabs
       where the browser offers a lock. */
    if (navigator.locks) void navigator.locks.request(PUT_AWAY_COOKIE, write).catch(write);
    else write();
  }

  return { entries, current, edit };
}
