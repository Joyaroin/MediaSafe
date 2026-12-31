"use client";

import { useLayoutEffect, useState, useSyncExternalStore } from "react";

import type { PutAwayEntry } from "./put-away-cookie";
import { putAwayStore } from "./put-away-store";

/** What is put away: the request's own cookie in the first HTML, and the one store from there. */
export function usePutAway(initial: readonly PutAwayEntry[]): readonly PutAwayEntry[] {
  const kept = useSyncExternalStore(putAwayStore.subscribe, putAwayStore.get, () => null);
  const [drawn] = useState(initial);

  /* Back can restore a cached server render, so the cookie is read again as Tonight opens. */
  useLayoutEffect(() => putAwayStore.open(drawn), [drawn]);

  return kept ?? initial;
}
