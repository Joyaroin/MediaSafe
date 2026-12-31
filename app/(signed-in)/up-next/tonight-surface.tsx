"use client";

import { useMemo, type ReactNode } from "react";

import { watchMarks } from "@/app/(signed-in)/library/watch-marks";

import type { TonightFilm, TonightNotStartedShow, TonightShow, UpNextPendingEntry } from "@/db/access";
import { TonightHeading, TonightNoPick } from "./tonight-arrivals";
import { TonightBeenAWhile } from "./tonight-been-a-while";
import { TonightCredit } from "./tonight-credit";
import { TonightFeatured, TonightFeaturedFilm } from "./tonight-featured";
import { TonightList } from "./tonight-list";
import { TonightPutAway } from "./tonight-put-away";
import { endHolds, showsOf } from "./tonight-screen";
import { shelfTitles, TonightShelf } from "./tonight-shelf";
import { TonightTimeChoice } from "./tonight-time-choice";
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
 * 7. *Coming up* (`comingUp`, from `xl:` only until #776): its own column beside 2 to 6;
 * 8. the put-away line (`tonight-put-away.tsx`, #772);
 * 9. the JustWatch credit (`tonight-credit.tsx`, #773).
 *
 * What each part holds is `tonight-screen.ts`'s answer, which stands still while any mark is
 * held. The lists keep one place in the tree whatever the pick is, so a new pick never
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
  /** The next dated rows from Coming up, server-rendered; shown from `xl:`. */
  comingUp: ReactNode;
}) {
  const data = useMemo(
    () => ({ ongoing: rails.ongoing, oldFriends: rails.oldFriends, notStarted, films }),
    [rails.ongoing, rails.oldFriends, notStarted, films],
  );
  const [beenAWhileOpen, setBeenAWhileOpen] = useBeenAWhileOpen();
  const screen = useTonightScreen(data, beenAWhileOpen);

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

  return (
    <div className="pb-8 lg:px-10 lg:pt-8">
      <div className="px-gutter pt-5 pb-4 lg:px-0 lg:pt-0">
        <TonightHeading date={date} />
      </div>

      <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_380px] xl:items-start xl:gap-x-10">
        <div className="min-w-0">
          <TonightTimeChoice />
          {/* Keyed by entry: a different pick is a different card, with no hold of the last
              one's carried into it. */}
          {screen.pick !== null && pickedShow !== undefined ? (
            <TonightFeatured key={pickedShow.libraryEntryId} entry={pickedShow} kind={screen.pick.kind} />
          ) : pickedFilm !== undefined ? (
            <TonightFeaturedFilm key={pickedFilm.libraryEntryId} film={pickedFilm} />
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
            heading="Start something new"
            time="any"
            titles={screen.startSomethingNew.flatMap((id) => shelf.get(id) ?? [])}
          />
        </div>

        <div className="hidden xl:block">{comingUp}</div>
      </div>

      <TonightPutAway />
      <TonightCredit />
    </div>
  );
}
