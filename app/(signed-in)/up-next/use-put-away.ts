"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { readDeviceTimezone } from "@/lib/timezone";
import {
  changePutAway,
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
    const now = new Date();
    const zone = readDeviceTimezone();
    const next = changePutAway(current.current, change, now, zone);
    current.current = next;
    setEntries(next);

    /* Apply only this press to the cookie as it stands, even if this tab opened earlier. */
    try {
      const saved = readPutAway(document.cookie, now);
      const edited = changePutAway(saved, change, now, zone);
      document.cookie = writePutAway(edited, now, location.protocol === "https:");
    } catch {
      // The in-page choice still works when the browser declines the cookie.
    }
  }

  return { entries, current, edit };
}
