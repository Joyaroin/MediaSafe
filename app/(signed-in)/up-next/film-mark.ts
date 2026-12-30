"use client";

import { useState } from "react";

import { useWatchMark } from "@/app/(signed-in)/library/use-watch-mark";
import type { TonightFilm } from "@/db/access";
import { holdOverWhile } from "./hold-over";
import { finishPulse, useHold } from "./up-next-card";

/**
 * One film's mark on Tonight, for the card and for a row: the press, the hold, Undo and a
 * lost write. The watched state is in the shared `watchMarks` store, which is how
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

  /* Whether this card or row pressed — so a press that comes back unwatched was lost, and
     the tick rewinds rather than snapping empty. */
  const [pressed, setPressed] = useState(false);

  return {
    held,
    /** Watched and settled: on its way off the screen. */
    leaving: watched && phase === "settled",
    watched,
    pending,
    lost: pressed && !watched && !pending,
    press(): void {
      finishPulse();
      setPressed(true);
      void holdOverWhile(attempt());
    },
    undo(): void {
      setPressed(false);
      void holdOverWhile(undo());
    },
  };
}
