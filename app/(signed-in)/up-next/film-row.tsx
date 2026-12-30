"use client";

import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useRef, type Ref } from "react";

import { PosterLink } from "@/app/(signed-in)/library/poster-link";
import { titleMetaLine } from "@/app/(signed-in)/library/title-meta-line";
import {
  DrawnTick,
  RECORDING_GLYPH,
  RECORDING_HIT_BOX,
  useDrawsMark,
  WATCHED_TICK,
} from "@/app/(signed-in)/library/watch-mark-motion";
import { exit, smooth } from "@/app/motion";
import { IN_FLIGHT } from "@/errors/recovery-buttons";
import { Poster } from "@/app/poster";
import type { TonightFilm } from "@/db/access";
import { useFilmMark } from "./film-mark";
import { HeldControl } from "./up-next-card";
import { ROW_LIST } from "./up-next-card-styles";
import { SWIPEABLE, SwipeWash, useFlightOnLeave } from "./up-next-episode-row";
import { useSectionOpen } from "./use-section-open";
import { useSwipeToMark } from "./use-swipe-to-mark";

/**
 * Tonight's films to watch, as rows under the shows' lists, without the pick
 * (`tonight-screen.ts`). They stand until #767's shelf takes their place.
 */
export function TonightFilmRows({ films }: { films: readonly TonightFilm[] }) {
  const section = useSectionOpen(films.length);

  if (!section.open) return null;

  return (
    <section aria-labelledby="tonight-films-title" className="px-gutter pt-5 lg:px-0">
      <h2 id="tonight-films-title" className="bill-title flex min-h-11 items-center text-bill-lg text-text">
        Films to watch
      </h2>
      <ul className={`relative ${ROW_LIST}`}>
        <AnimatePresence initial={false} mode="popLayout" onExitComplete={section.closed}>
          {films.map((film, index) => (
            <FilmRow key={film.libraryEntryId} film={film} aboveFold={index < 5} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

/**
 * A film's row: a poster, a name, a meta line and the same one-tap tick an episode row
 * carries, so a watchlist film can be logged without opening it first. The mark is
 * `useFilmMark`, which the pick's card shares.
 *
 * The motion is the episode row's (issues #407, #645): the tick fills and draws itself with
 * the ring draining round it while *Undo* is offered, a lost write empties it slowly, and
 * when the hold ends the row closes as its poster travels to Library.
 */
export function FilmRow({
  film,
  aboveFold,
  ref,
}: {
  film: TonightFilm;
  aboveFold: boolean;
  /** `AnimatePresence`'s, so the row can be lifted out of the flow as it closes. */
  ref?: Ref<HTMLLIElement>;
}) {
  const meta = titleMetaLine({
    kind: "film",
    releaseYear: film.releaseYear,
    runtimeMins: film.runtimeMins,
  });

  const mark = useFilmMark(film);
  const { held, leaving, watched, pending, lost, press } = mark;

  const draws = useDrawsMark(held || leaving);
  /* How far the held tick's stroke had got, for the rewind if its write is lost. */
  const stoppedAt = useRef<string | null>(null);

  const link = useRef<HTMLAnchorElement>(null);
  useFlightOnLeave(link, leaving ? "/library" : null);

  /* Swipe to mark (issue #408): the tick's press by another route, live when the tick is. */
  const swipe = useSwipeToMark({ enabled: !watched && !pending, onCommit: press });

  return (
    <m.li
      ref={ref}
      layout="position"
      transition={smooth}
      exit={{ opacity: 0, transition: exit }}
      className={`${held ? `${ROW} watch-hold` : ROW} ${SWIPEABLE}`}
      {...swipe.handlers}
    >
      <SwipeWash wash={swipe.wash} />
      <PosterLink
        ref={link}
        libraryEntryId={film.libraryEntryId}
        posterPath={film.posterPath}
        grows
        className="pressable group flex min-w-0 flex-1 items-center gap-3"
      >
        <Poster
          posterPath={film.posterPath}
          name={film.titleName}
          width={POSTER_WIDTH}
          className={`${POSTER} transition duration-[var(--dur-fast)] group-hover:brightness-110`}
          aboveFold={aboveFold}
        />

        <div className="min-w-0 flex-1">
          <p className="truncate text-row font-semibold leading-tight text-text">
            {film.titleName}
          </p>

          {/* No line at all for a film TMDB has neither dated nor timed, rather than a
              placeholder — `library-entry-cell.tsx` makes the same choice for the identical
              fact, and `app/poster.tsx` makes it for artwork it does not have. */}
          {/* The meta line stays through the hold: the filled tick and its ring are the
              confirmation, as on an episode row (issue #407). */}
          {meta === null ? null : (
            <p className="mt-0.5 truncate text-meta text-dim" data-numeric>
              {meta}
            </p>
          )}
        </div>
      </PosterLink>

      {held || leaving ? (
        <HeldControl
          draws={draws}
          stoppedAt={stoppedAt}
          onUndo={leaving ? null : mark.undo}
          undoLabel={`Undo marking ${film.titleName} watched`}
        />
      ) : (
        <button
          type="button"
          onClick={press}
          disabled={pending || watched}
          aria-label={`Mark ${film.titleName} watched`}
          className={`${RECORDING_HIT_BOX} ${IN_FLIGHT}`}
        >
          <span
            className={
              swipe.armed
                ? WATCHED_TICK
                : lost
                  ? `${RECORDING_GLYPH} tick-rewind`
                  : RECORDING_GLYPH
            }
          >
            <DrawnTick className="h-4 w-4" draw={lost} from={stoppedAt} />
          </span>
        </button>
      )}
    </m.li>
  );
}

const ROW =
  "relative flex h-16 items-center gap-3 overflow-hidden border-b border-hair last:border-b-0 lg:h-[68px]";
const POSTER = "w-9 shrink-0 [--poster-radius:var(--radius-1)]";
const POSTER_WIDTH = 36;
