import { PosterLink } from "@/app/(signed-in)/library/poster-link";
import { Poster } from "@/app/poster";
import type { UpcomingEpisode } from "@/db/access";
import { episodeCode, remainingInWords } from "./episode-card-line";
import {
  dayMonthInWords,
  daysUntilInWords,
  type TimelineRow,
  type UpcomingTitle,
} from "./upcoming-grouping";

/**
 * One row of Coming up (spec #722, section 11): the date, the poster, the name, what and
 * when, and what follows. A show's and a film's are drawn alike.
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

/**
 * One show in Tonight's preview of Coming up (`tonight-coming-up.tsx`), until #776: its next
 * episode (`nextPerTitle`), that date, what else is announced, and how far off it is.
 */
export function UpcomingRow({
  episode,
  today,
}: {
  episode: UpcomingTitle<UpcomingEpisode>;
  /** The reader's calendar day, so the row can say how far away the episode is. */
  today: string;
}) {
  const code = episodeCode(episode.seasonNo, episode.episodeNo);
  const remaining = remainingInWords(episode.more);
  const countdown = daysUntilInWords(episode.airDate, today);

  // The Meta line (Charcoal §8.2): the code, the date, and how much else is announced. The
  // episode's name is not on it — most of these are unnamed slots — but it stays in what a
  // screen reader hears.
  const meta = [code, dayMonthInWords(episode.airDate), remaining]
    .filter((part) => part !== null)
    .join(" · ");

  return (
    <li className="not-last:border-b not-last:border-hair">
      <PosterLink
        libraryEntryId={episode.libraryEntryId}
        posterPath={episode.posterPath}
        grows
        className="pressable flex h-16 items-center gap-3 lg:h-[68px]"
        /* The poster is `aria-hidden` and the code is three tokens, so this is what a
           screen reader hears: the series, the episode, what else is announced, and when. */
        aria-label={[
          episode.titleName,
          episode.episodeName === null ? code : `${code}, ${episode.episodeName}`,
          remaining,
          countdown,
        ]
          .filter((part) => part !== null)
          .join(" — ")}
      >
        {/* The Row's thumbnail: 36 by 54 on the poster corner (§4 maps the boards' 6px to
            `--radius-1`). */}
        <Poster
          posterPath={episode.posterPath}
          name={episode.titleName}
          width={36}
          className="w-9 shrink-0 [--poster-radius:var(--radius-1)]"
        />

        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <p className="truncate text-row font-semibold text-text">{episode.titleName}</p>
          {/* `data-numeric` is the build's tabular-figures hook, so a column of codes and
              dates does not ripple sideways between the 4th and the 14th. */}
          <p className="truncate text-meta text-dim" data-numeric>
            {meta}
          </p>
        </div>

        <span className="shrink-0 text-meta text-dim" data-numeric>
          {countdown}
        </span>
      </PosterLink>
    </li>
  );
}
