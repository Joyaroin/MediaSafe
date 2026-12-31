"use client";

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { watchMarks } from "@/app/(signed-in)/library/watch-marks";

import type { TonightFilm, TonightNotStartedShow, TonightShow, UpNextPendingEntry } from "@/db/access";
import { tossPick } from "./card-toss";
import { dismissPutAwayUndo, offerPutAwayUndo } from "./put-away-message";
import type { PutAwayEntry } from "./put-away-cookie";
import { putAwayStore } from "./put-away-store";
import { TonightEmptied, TonightHeading, TonightNoPick } from "./tonight-arrivals";
import { TonightBeenAWhile } from "./tonight-been-a-while";
import { BESIDE_DATES } from "./tonight-coming-up";
import { TonightCredit } from "./tonight-credit";
import { episodeCode } from "./episode-card-line";
import { TONIGHT_HEAD, TONIGHT_HEAD_WORDS } from "./loading-choice";
import { cardControl, TonightFeatured, TonightFeaturedFilm } from "./tonight-featured";
import { TonightList } from "./tonight-list";
import { ALL_PUT_AWAY_TITLE, TonightPutAway } from "./tonight-put-away";
import { endHolds, heldMarks, showsOf, type TonightScreen } from "./tonight-screen";
import { shelfTitles, TonightShelf } from "./tonight-shelf";
import {
  NOTHING_FITS,
  TonightNothingFits,
  TonightTimeChoice,
  useTimeChoice,
} from "./tonight-time-choice";
import { readUpNextMark } from "./up-next-mark";
import { useBeenAWhileOpen } from "./use-section-open";
import { usePutAway } from "./use-put-away";
import { useTonightScreen } from "./use-tonight-screen";

/**
 * Tonight, when there is anything on it — issue #766, spec #722 §1. **The order of the
 * screen is here**, and each part has a file of its own:
 *
 * 1. the heading and the reader's date (`tonight-arrivals.tsx`);
 * 2. *How long have you got?* (`tonight-time-choice.tsx`, #771), from `lg:` beside the heading;
 * 3. the pick's card (`tonight-featured.tsx`);
 * 4. *Keep watching* (`tonight-list.tsx`);
 * 5. *Been a while* (`tonight-been-a-while.tsx`), closed until the reader opens it;
 * 6. *Start something new*, films and shows on one shelf (`tonight-shelf.tsx`);
 * 7. *Coming up* (`comingUp`, `tonight-coming-up.tsx`): from `xl:` its own column beside 3 to 6;
 * 8. the put-away line (`tonight-put-away.tsx`, #772);
 * 9. the JustWatch credit (`tonight-credit.tsx`, #773).
 *
 * The time choice and what's put away go into `tonight-screen.ts`, whose answer stands still
 * while any mark is held. The lists keep their place in the tree when the pick changes,
 * so a row mid-hold keeps its hold.
 */
export function TonightSurface({
  date,
  rails,
  films,
  notStarted,
  comingUp,
  initialPutAway,
}: {
  /** The reader's own day in words. */
  date: string;
  rails: {
    readonly ongoing: readonly (TonightShow | UpNextPendingEntry)[];
    readonly oldFriends: readonly TonightShow[];
  };
  films: readonly TonightFilm[];
  /** Shows with no watches, each with an aired episode to start from (its earliest aired
   *  episode, #603), newest added first (#540). */
  notStarted: readonly TonightNotStartedShow[];
  /** *Coming up*, server-rendered, or `null` with no dates. */
  comingUp: ReactNode;
  initialPutAway: readonly PutAwayEntry[];
}) {
  const data = useMemo(
    () => ({ ongoing: rails.ongoing, oldFriends: rails.oldFriends, notStarted, films }),
    [rails.ongoing, rails.oldFriends, notStarted, films],
  );
  const [beenAWhileOpen, setBeenAWhileOpen] = useBeenAWhileOpen();
  const [time, chooseTime] = useTimeChoice();
  const entries = usePutAway(initialPutAway);
  const putAway = useMemo(() => new Set(entries.map(({ id }) => id)), [entries]);
  const screen = useTonightScreen(data, beenAWhileOpen, time, putAway);
  const surface = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<{ screen: TonightScreen; target: "pick" | "heading" } | null>(null);

  useLayoutEffect(() => {
    const move = focusAfter.current;
    if (move === null || move.screen === screen || surface.current === null) return;
    focusAfter.current = null;
    const root = surface.current;
    const card = root.querySelector<HTMLElement>("[data-featured]");
    const heading = root.querySelector<HTMLElement>("h1");
    const target = move.target === "heading"
      ? heading
      : (card === null ? null : cardControl(card) ?? card.querySelector<HTMLElement>("h2 a"))
        ?? root.querySelector<HTMLElement>("[data-nothing-fits] button")
        ?? root.querySelector<HTMLElement>("[data-bring-back]")
        ?? heading;
    target?.focus({ preventScroll: true });
  }, [screen]);

  function putPickAway(id: string, title: string, posterPath: string | null) {
    if (putAwayStore.get()?.some((entry) => entry.id === id)) return;
    focusAfter.current = { screen, target: "pick" };
    if (heldMarks(data, watchMarks, screen, beenAWhileOpen) === 0) tossPick(id);
    putAwayStore.edit({ add: id });
    offerPutAwayUndo(title, () => {
      if (focusAfter.current?.target === "pick") focusAfter.current = null;
      putAwayStore.edit({ remove: [id] });
    }, posterPath);
  }

  function showAnyLength() {
    focusAfter.current = { screen, target: "pick" };
    chooseTime("any");
  }

  function toggleBeenAWhile() {
    /* Before the rows go: a hold that ends here ends as any other does. */
    if (beenAWhileOpen) endHolds(data, watchMarks, screen.beenAWhile);
    setBeenAWhileOpen(!beenAWhileOpen);
  }

  const shows = useMemo(() => showsOf(data), [data]);
  const rows = useMemo(
    () =>
      new Map<string, TonightShow | UpNextPendingEntry>([
        ...data.ongoing.map((entry) => [entry.libraryEntryId, entry] as const),
        ...shows,
      ]),
    [data.ongoing, shows],
  );
  const filmsById = useMemo(
    () => new Map(data.films.map((film) => [film.libraryEntryId, film])),
    [data.films],
  );
  function bringBack() {
    const ids = entries.flatMap(({ id }) => rows.has(id) || filmsById.has(id) ? [id] : []);
    if (ids.length === 0) return;
    focusAfter.current = { screen, target: "heading" };
    dismissPutAwayUndo();
    putAwayStore.edit({ remove: ids });
  }

  const shelf = useMemo(() => shelfTitles(data.notStarted, data.films), [data.notStarted, data.films]);

  const keepWatching = screen.keepWatching.flatMap((id) => rows.get(id) ?? []);
  const beenAWhile = screen.beenAWhile.flatMap((id) => shows.get(id) ?? []);
  const pickedShow = screen.pick === null ? undefined : shows.get(screen.pick.libraryEntryId);
  const pickedFilm = screen.pick === null ? undefined : filmsById.get(screen.pick.libraryEntryId);
  const allPutAway = screen.message === "all-put-away";
  const nothingFits = screen.message === "all-put-away" ? null : screen.message;
  const putAwayLine = <TonightPutAway count={screen.putAwayCount} bringBack={bringBack} />;
  const said = usePickChange(screen, () => {
    if (pickedShow !== undefined) {
      const { episode } = readUpNextMark(watchMarks, pickedShow.libraryEntryId, pickedShow.queue);
      const { seasonNo, episodeNo } = episode ?? pickedShow;
      return `${pickedShow.titleName}, ${episodeCode(seasonNo, episodeNo)}`;
    }
    if (pickedFilm !== undefined) return pickedFilm.titleName;
    if (allPutAway) return ALL_PUT_AWAY_TITLE;
    return nothingFits === null ? "" : NOTHING_FITS[nothingFits].title;
  });

  return (
    <div ref={surface} className="pb-8 lg:px-10 lg:pt-8">
      <div className={TONIGHT_HEAD}>
        <div className={TONIGHT_HEAD_WORDS}>
          <TonightHeading date={date} />
        </div>
        <TonightTimeChoice value={time} onChange={chooseTime} />
      </div>

      <div className={BESIDE_DATES}>
        <div className="min-w-0">
          {/* No `role="status"`: the page's status regions are its loading screens. */}
          <p aria-live="polite" aria-atomic="true" data-pick-change="" className="sr-only">
            {said}
          </p>
          {/* Keyed by entry: a different pick is a different card, with no hold of the last
              one's carried into it. */}
          {screen.pick !== null && pickedShow !== undefined ? (
            <TonightFeatured
              key={pickedShow.libraryEntryId}
              entry={pickedShow}
              kind={screen.pick.kind}
              putAway={() => putPickAway(pickedShow.libraryEntryId, pickedShow.titleName, pickedShow.posterPath)}
              puttingAway={putAway.has(pickedShow.libraryEntryId)}
            />
          ) : pickedFilm !== undefined ? (
            <TonightFeaturedFilm
              key={pickedFilm.libraryEntryId}
              film={pickedFilm}
              putAway={() => putPickAway(pickedFilm.libraryEntryId, pickedFilm.titleName, pickedFilm.posterPath)}
              puttingAway={putAway.has(pickedFilm.libraryEntryId)}
            />
          ) : nothingFits !== null ? (
            <TonightNothingFits
              message={nothingFits}
              onShowAny={showAnyLength}
            />
          ) : allPutAway ? (
            <TonightEmptied>
              <section className="mx-gutter rounded-[var(--radius-6)] px-5 py-6 hair-line lg:mx-0 lg:px-8">
                <h2 className="bill-title text-bill-md text-text">{ALL_PUT_AWAY_TITLE}</h2>
                <p className="mt-2 text-note text-dim">Everything ready to watch is put away until tomorrow.</p>
              </section>
              {putAwayLine}
            </TonightEmptied>
          ) : (
            <TonightNoPick />
          )}
          <TonightList entries={keepWatching} />
          <TonightBeenAWhile
            entries={beenAWhile}
            above={keepWatching.length}
            open={beenAWhileOpen}
            onToggle={toggleBeenAWhile}
          />
          <TonightShelf
            heading={screen.time === "film" ? "More films" : "Start something new"}
            time={screen.time}
            titles={screen.startSomethingNew.flatMap((id) => shelf.get(id) ?? [])}
          />
        </div>

        <div className="min-w-0">{comingUp}</div>
      </div>

      {allPutAway ? null : putAwayLine}
      <TonightCredit />
    </div>
  );
}

/** The words for the pick, from the time another one takes its place: nothing until then. */
function usePickChange(screen: TonightScreen, words: () => string): string {
  const key = screen.pick?.libraryEntryId ?? screen.message ?? "";
  const [said, setSaid] = useState({ key, words: "" });
  if (said.key !== key) setSaid({ key, words: words() });
  return said.words;
}
