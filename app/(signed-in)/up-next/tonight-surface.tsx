"use client";

import { useMemo, useState, type ReactNode } from "react";

import { watchMarks } from "@/app/(signed-in)/library/watch-marks";

import type { TonightFilm, TonightNotStartedShow, TonightShow, UpNextPendingEntry } from "@/db/access";
import { TonightHeading, TonightNoPick } from "./tonight-arrivals";
import { TonightBeenAWhile } from "./tonight-been-a-while";
import { BESIDE_DATES } from "./tonight-coming-up";
import { TonightCredit } from "./tonight-credit";
import { episodeCode } from "./episode-card-line";
import { TonightFeatured, TonightFeaturedFilm } from "./tonight-featured";
import { TonightList } from "./tonight-list";
import { TonightPutAway } from "./tonight-put-away";
import { endHolds, showsOf, type TonightScreen } from "./tonight-screen";
import { shelfTitles, TonightShelf } from "./tonight-shelf";
import {
  NOTHING_FITS,
  TonightNothingFits,
  TonightTimeChoice,
  useTimeChoice,
} from "./tonight-time-choice";
import { readUpNextMark } from "./up-next-mark";
import { useBeenAWhileOpen } from "./use-section-open";
import { useTonightScreen } from "./use-tonight-screen";

/**
 * Tonight, when there is anything on it — issue #766, spec #722 §1. **The order of the
 * screen is here**, and each part has a file of its own:
 *
 * 1. the heading and the reader's date (`tonight-arrivals.tsx`);
 * 2. *How long have you got?* (`tonight-time-choice.tsx`, #771);
 * 3. the pick's card (`tonight-featured.tsx`);
 * 4. *Keep watching* (`tonight-list.tsx`);
 * 5. *Been a while* (`tonight-been-a-while.tsx`), closed until the reader opens it;
 * 6. *Start something new*, films and shows on one shelf (`tonight-shelf.tsx`);
 * 7. *Coming up* (`comingUp`, `tonight-coming-up.tsx`): from `xl:` its own column beside 2 to 6;
 * 8. the put-away line (`tonight-put-away.tsx`, #772);
 * 9. the JustWatch credit (`tonight-credit.tsx`, #773).
 *
 * What each part holds is `tonight-screen.ts`'s answer to the time choice, which stands still
 * while any mark is held. A change of pick is announced, once and politely. The lists keep one place in the tree whatever the pick is, so a new pick never
 * remounts them: a row mid-hold keeps its hold.
 */
export function TonightSurface({
  date,
  rails,
  films,
  notStarted,
  comingUp,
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
}) {
  const data = useMemo(
    () => ({ ongoing: rails.ongoing, oldFriends: rails.oldFriends, notStarted, films }),
    [rails.ongoing, rails.oldFriends, notStarted, films],
  );
  const [beenAWhileOpen, setBeenAWhileOpen] = useBeenAWhileOpen();
  const [time, chooseTime] = useTimeChoice();
  const screen = useTonightScreen(data, beenAWhileOpen, time);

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
  const shelf = useMemo(() => shelfTitles(data.notStarted, data.films), [data.notStarted, data.films]);

  const keepWatching = screen.keepWatching.flatMap((id) => rows.get(id) ?? []);
  const beenAWhile = screen.beenAWhile.flatMap((id) => shows.get(id) ?? []);
  const pickedShow = screen.pick === null ? undefined : shows.get(screen.pick.libraryEntryId);
  const pickedFilm = screen.pick === null ? undefined : filmsById.get(screen.pick.libraryEntryId);
  const nothingFits =
    screen.message === null || screen.message === "all-put-away" ? null : screen.message;
  const said = usePickChange(screen, () => {
    if (pickedShow !== undefined) {
      const { episode } = readUpNextMark(watchMarks, pickedShow.libraryEntryId, pickedShow.queue);
      const { seasonNo, episodeNo } = episode ?? pickedShow;
      return `${pickedShow.titleName}, ${episodeCode(seasonNo, episodeNo)}`;
    }
    if (pickedFilm !== undefined) return pickedFilm.titleName;
    return nothingFits === null ? "" : NOTHING_FITS[nothingFits].title;
  });

  return (
    <div className="pb-8 lg:px-10 lg:pt-8">
      <div className="px-gutter pt-5 pb-4 lg:px-0 lg:pt-0">
        <TonightHeading date={date} />
      </div>

      <div className={BESIDE_DATES}>
        <div className="min-w-0">
          <TonightTimeChoice value={time} onChange={chooseTime} />
          {/* No `role="status"`: the page's status regions are its loading screens. */}
          <p aria-live="polite" aria-atomic="true" data-pick-change="" className="sr-only">
            {said}
          </p>
          {/* Keyed by entry: a different pick is a different card, with no hold of the last
              one's carried into it. */}
          {screen.pick !== null && pickedShow !== undefined ? (
            <TonightFeatured key={pickedShow.libraryEntryId} entry={pickedShow} kind={screen.pick.kind} />
          ) : pickedFilm !== undefined ? (
            <TonightFeaturedFilm key={pickedFilm.libraryEntryId} film={pickedFilm} />
          ) : nothingFits !== null ? (
            <TonightNothingFits
              key={nothingFits}
              message={nothingFits}
              onShowAny={() => chooseTime("any")}
            />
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

      <TonightPutAway />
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
