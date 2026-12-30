import type { UpcomingEpisode, UpcomingFilm } from "@/db/access";
import { timelineRows, type TimelineRow } from "./upcoming-grouping";
import { UpcomingNothing } from "./upcoming-nothing";
import { ComingUpRow } from "./upcoming-row";

/**
 * Coming up's list (spec #722, section 11): episodes and films by date, under *Today*,
 * *Tomorrow*, *Later this week*, *Next week* and then a month and year. Which rows there are,
 * what they say and which heading each is under are `timelineRows`'s answers.
 *
 * `today` is a prop rather than a `new Date()` here: `coming-up/page.tsx` reads the clock
 * once, against the reader's zone.
 *
 * No rows is `UpcomingNothing`'s sentence, and only reads that succeeded get here: a failed
 * one throws to the route's `error.tsx`.
 */
export function UpcomingSurface({
  episodes,
  films,
  today,
}: {
  episodes: readonly UpcomingEpisode[];
  films: readonly UpcomingFilm[];
  /** The reader's own day, `YYYY-MM-DD`, from `page.tsx`. */
  today: string;
}) {
  const rows = timelineRows(episodes, films, today, "each-day");

  if (rows.length === 0) return <UpcomingNothing />;

  return (
    <div className="flex flex-col px-gutter pb-6 lg:max-w-3xl">
      {underHeadings(rows).map(({ heading, under }) => {
        const headingId = `coming-up-${heading.key}`;

        return (
          <section key={heading.key} aria-labelledby={headingId}>
            <h2 id={headingId} className="bill-title pt-3.5 pb-1.5 text-bill-lg text-text">
              {heading.label}
            </h2>
            <ul className="stagger-rise">
              {under.map((row) => (
                <ComingUpRow key={row.key} row={row} />
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

/** The rows come by date, so a heading's rows are next to each other. */
function underHeadings(rows: readonly TimelineRow[]) {
  const sections: { heading: TimelineRow["heading"]; under: TimelineRow[] }[] = [];

  for (const row of rows) {
    const last = sections.at(-1);
    if (last?.heading.key === row.heading.key) last.under.push(row);
    else sections.push({ heading: row.heading, under: [row] });
  }

  return sections;
}
