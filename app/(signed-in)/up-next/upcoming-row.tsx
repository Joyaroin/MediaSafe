import { PosterLink } from "@/app/(signed-in)/library/poster-link";
import { Poster } from "@/app/poster";
import { dayMonthInWords, type TimelineRow } from "./upcoming-grouping";

/**
 * One row of Coming up (spec #722, section 11), on its screen and on Tonight: the date, the
 * poster, the name, what and when, and what follows. A show's and a film's are drawn alike.
 *
 * The words are its link's name, read in the order they are drawn. A long name takes two
 * lines, and a word wider than them is split, so no name widens the page.
 *
 * `data-day` is how one of the 7 days above finds its first row (`coming-up/day-press.tsx`).
 */
export function ComingUpRow({ row }: { row: TimelineRow }) {
  const [dayNumber, month] = dayMonthInWords(row.day).split(" ");

  return (
    <li data-day={row.day} className="not-last:border-b not-last:border-hair">
      <PosterLink
        libraryEntryId={row.libraryEntryId}
        posterPath={row.posterPath}
        grows
        className="pressable flex items-center gap-3 py-3"
      >
        <time dateTime={row.day} className="flex w-9 shrink-0 flex-col items-center" data-numeric>
          <span className="bill-title text-bill-lg text-text">{dayNumber}</span>
          <span className="text-label text-dim">{month}</span>
        </time>

        <Poster
          posterPath={row.posterPath}
          name={row.titleName}
          width={48}
          className="w-12 shrink-0 [--poster-radius:var(--radius-1)]"
        />

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="line-clamp-2 text-row font-semibold break-words text-text">
            {row.titleName}
          </p>
          <p className="text-meta text-dim" data-numeric>
            {`${row.what} · ${row.when}`}
          </p>
          {row.follows === null ? null : (
            <p className="text-meta text-dim" data-numeric>
              {row.follows}
            </p>
          )}
        </div>
      </PosterLink>
    </li>
  );
}
