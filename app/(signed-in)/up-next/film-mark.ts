"use client";

import { useWatchMark } from "@/app/(signed-in)/library/use-watch-mark";
import { watchMarks, type WatchMarks } from "@/app/(signed-in)/library/watch-marks";
import type { TonightFilm } from "@/db/access";
import { holdOverWhile } from "./hold-over";
import { filmSubject } from "./tonight-screen";
import { finishPulse, useHold } from "./up-next-card";
import { offerUndo } from "./up-next-mark";

type MarkedFilm = Pick<TonightFilm, "libraryEntryId" | "titleName">;

/** Record a watch of a film from Tonight's card, with *Undo* in the shared message. */
export function markFilmFromCard(marks: WatchMarks, film: MarkedFilm): Promise<void> {
  const subject = filmSubject(film.libraryEntryId);
  const naming = { title: film.titleName };
  return holdOverWhile(
    marks.mark(
      subject,
      naming,
      offerUndo({
        ...naming,
        undoLabel: `Undo marking ${film.titleName} watched`,
        undo: () => void holdOverWhile(marks.undo(subject, naming)),
        canRun: () => !marks.painting(),
      }),
    ),
  );
}

/**
 * One film's mark on Tonight's card: the press, the hold, Undo and a lost write. The watched state is in the shared `watchMarks` store, which is how
 * `tonight-screen.ts` knows which films still stand.
 */
export function useFilmMark(film: MarkedFilm) {
  const { watched, phase, pending, settle, undo } = useWatchMark({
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
      void markFilmFromCard(watchMarks, film);
    },
    undo(): void {
      void holdOverWhile(undo());
    },
  };
}
