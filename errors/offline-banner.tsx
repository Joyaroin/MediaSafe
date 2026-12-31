"use client";

import { useSyncExternalStore } from "react";

import { browserConnectivitySource, createConnectivityStore } from "./connectivity";

/**
 * States: *a sticky full-width banner at the very top of the page*, `ground` label type on
 * `text`: plain black and white (spec #638).
 *
 * Blast radius decides placement: a read failure is inline because it affects
 * one region, a write failure is a toast because it affects one action, and losing the
 * network affects everything — so this sits above everything, on every page, and is the
 * only one of the three that is not attached to something the reader did.
 *
 * It holds no logic. Whether the browser is online, and the fact that the banner clears
 * itself the moment it is, are both in `connectivity.ts` — where they can be tested
 * without a renderer.
 *
 * ── It stays mounted, and `data-open` does the showing — issue #333 ──────────────────
 *
 * This used to `return null` while online. `offline-banner-transition` (`app/globals.css`)
 * arrives and leaves on a transition rather than the arrival keyframe every other surface
 * gets, and a transition needs the box it animates to still be in the document on the
 * frame the state changes — a node React removes outright cannot be animated on its way
 * out. So the banner is always in the tree, `display: none` when there is nothing to say,
 * and `data-open="true"` is the one boolean the component still owns.
 */

// Created once at module scope. `useSyncExternalStore` subscribes by identity, and a store
// rebuilt on each render would resubscribe on each render.
const connectivity = createConnectivityStore(browserConnectivitySource());

export function OfflineBanner() {
  const state = useSyncExternalStore(
    connectivity.subscribe,
    connectivity.get,
    connectivity.getServerSnapshot,
  );

  return (
    <div
      // Polite, not assertive: this is a condition rather than the result of an action,
      // and it must not interrupt whatever a screen reader is in the middle of.
      role="status"
      aria-live="polite"
      data-offline-banner=""
      data-open={state === "online" ? undefined : "true"}
      className="offline-banner-transition code-line sticky top-0 z-50 w-full bg-text px-4 py-2 text-center text-ground"
    >
      {/* One plain sentence, and it is honest about the consequence. The rules rule
          out an offline queue, a read cache and a service worker, so nothing is being
          held for later and saying "we'll sync when you're back" would be a lie. */}
      You are offline. Nothing will load or save until your connection is back.
    </div>
  );
}
