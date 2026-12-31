"use client";

import { useEffect, useState, useSyncExternalStore } from "react";

import { onUpNextRestart } from "@/app/restoration-memory";
import type { TitleKind } from "@/tmdb/mirror";
import { createAsking, type Answer, type Place } from "./where-to-watch-asking";

/**
 * `where-to-watch-asking.ts` in React — issue #773. One asking for the page's life, so what it
 * keeps outlives Tonight and lasts until the app is loaded afresh.
 */
const asking = createAsking({
  fetch: (path, init) => fetch(path, init),
  clock: {
    now: () => Date.now(),
    after(ms, run) {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
  },
});

/**
 * Where to watch a title that has a place on screen, or `undefined` while it is asked for.
 * `place` is `null` for one with no place, which asks nothing and is told nothing. One that is
 * `leaving` is told what is known and asks nothing.
 */
export function useWhereToWatch(
  kind: TitleKind,
  tmdbId: number,
  place: Place | null,
  leaving = false,
): Answer | undefined {
  useEffect(
    () => (place === null || leaving ? undefined : asking.want(kind, tmdbId, place)),
    [kind, tmdbId, place, leaving],
  );
  return useSyncExternalStore(
    asking.subscribe,
    () => (place === null ? undefined : asking.answer(kind, tmdbId)),
    () => undefined,
  );
}

/**
 * Tonight being on screen, for one reader. The page draws it, so mounting is Tonight opened:
 * after a title and Back too. So is pressing Tonight's own tab again.
 */
export function WhereToWatchVisit({ reader }: { readonly reader: string }) {
  /* As it renders, before any place reads an answer. Not on the server, where this module
     is shared by every reader. */
  if (typeof window !== "undefined") asking.forReader(reader);

  useEffect(() => {
    asking.open();
    return onUpNextRestart(asking.open);
  }, []);

  return null;
}

/** A service's logo, decoration beside or instead of its name. Nothing with no picture, or one
 *  that doesn't load. */
export function ServiceLogo({
  logoPath,
  className,
}: {
  readonly logoPath: string | null;
  readonly className: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  if (logoPath === null || logoPath === failed) return null;

  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={`https://image.tmdb.org/t/p/w92${logoPath}`}
      alt=""
      aria-hidden="true"
      decoding="async"
      onError={() => setFailed(logoPath)}
      className={`block shrink-0 rounded-[var(--radius-1)] object-cover ${className}`}
    />
  );
}
