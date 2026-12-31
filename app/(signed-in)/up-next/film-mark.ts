"use client";

import { useWatchMark } from "@/app/(signed-in)/library/use-watch-mark";
import type { TonightFilm } from "@/db/access";
import { holdOverWhile } from "./hold-over";
import { finishPulse, useHold } from "./up-next-card";

/**
 * One film's mark on Tonight's card: the press, the hold, Undo and a lost write. The watched state is in the shared `watchMarks` store, which is how
 * `tonight-screen.ts` knows which films still stand.
 */
export function useFilmMark(film: Pick<TonightFilm, "libraryEntryId" | "titleName">) {
  const { watched, phase, pending, attempt, settle, undo } = useWatchMark({
    initialWatched: false,
    libraryEntryId: film.libraryEntryId,
    episodeId: null,
    titleName: film.titleName,
    inlineUndo: true,
  });

  /* The same hold as an episode card: the film stays, with *Undo*, for `HOLD_MS`. */
  const held = watched && phase === "marking";
  useHold(held ? film.libraryEntryId : null, settle);

  return {
    held,
    /** Watched and settled: on its way off the screen. */
    leaving: watched && phase === "settled",
    watched,
    pending,
    press(): void {
      finishPulse();
      void holdOverWhile(attempt());
    },
    undo(): void {
      void holdOverWhile(undo());
    },
  };
}
