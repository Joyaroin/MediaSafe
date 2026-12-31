import { cachedUpcomingEpisodes, cachedUpcomingFilms } from "@/cache/tags";
import { requireTimezone, requireUserId } from "@/lib/session";
import { readerDay, timelineRows } from "../up-next/upcoming-grouping";
import { UpcomingSurface } from "../up-next/upcoming-surface";
import { NavTransition } from "../nav-transition";
import { CalendarButtons } from "./calendar-buttons";
import { ComingUpHeading } from "./coming-up-heading";
import { WeekDays } from "./week-days";

/**
 * Coming up — a destination of its own since Charcoal slice 5 (issue #399). Until then it
 * was the second page of the landing pager on `/up-next`.
 *
 * Two reads and the reader's zone, concurrently. All three are unguarded: `unstable_cache`
 * stores only a resolved value, so a rejection propagates and `error.tsx` draws the
 * read-failure treatment. *No release dates yet* is reachable only from reads that
 * succeeded — `AGENTS.md`'s rule, on the screen where *nothing coming* is most plausible.
 *
 * The surface's modules still live beside Up next's, where the pager put them.
 */
export const dynamic = "force-dynamic";

export default async function ComingUpPage() {
  const userId = await requireUserId();

  const [episodes, films, zone] = await Promise.all([
    cachedUpcomingEpisodes(userId),
    cachedUpcomingFilms(userId),
    requireTimezone(),
  ]);

  /**
   * **The one clock this route reads, read once.** `upcoming-grouping.ts` reads no clock
   * itself, which is what makes *Tomorrow means my tomorrow* something a test can state.
   * Outside the cache on purpose: the rows are the same set all day, but *Tomorrow* turns
   * over at the reader's midnight.
   */
  const today = readerDay(zone, new Date());

  /** Asked for once, so the 7 days count exactly what the list draws. */
  const rows = timelineRows(episodes, films, today, "each-day");

  return (
    <NavTransition>
      <main className="flex w-full flex-1 flex-col">
        <ComingUpHeading />
        {rows.length > 0 ? <CalendarButtons /> : null}
        <WeekDays rows={rows} today={today} />

        <div className="w-full lg:max-w-6xl">
          <UpcomingSurface rows={rows} />
        </div>
      </main>
    </NavTransition>
  );
}
