import { calendarDay, daysUntilInWords } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { lengthInWords } from "./title-meta-line";

/**
 * An episode's air date — *12 Nov*, or *3 Mar 2027* when it is not this year. `today` is the
 * reader's day, as a `YYYY-MM-DD` string, and only its year is read.
 *
 * **Never an air time.** TMDB publishes an air *date* for an episode and no time of day at
 * all, so a *time unknown* state would be the only state half of the line ever reached.
 *
 * ── `timeZone: "UTC"` on both halves ─────────────────────────────────────────────────
 *
 * An air date is a plain catalogue date that was never in a zone — the day TMDB says an
 * episode goes out, the same day for every reader on earth. `new Date(y, m, d)` reads the
 * *server's* zone, so a date built and formatted anywhere east or west of it comes back a
 * day out. Both halves are load-bearing: an instant built in UTC and then formatted in the
 * server's zone printed `2026-03-01` as *28 February* on a machine west of UTC, caught by
 * `tests/episode-facts.test.ts` rather than in production.
 */
export function airDateShort(airDate: string, today: string): string {
  const [year, month, day] = airDate.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(airDate.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }),
    timeZone: "UTC",
  });
}

/**
 * The line under an episode's name — *6 Feb 2025 · 54 min*, with whichever of the two is
 * known, and no line when neither is.
 */
export function episodeFactsLine(
  airDate: string | null,
  runtimeMins: number | null,
  today: string,
): string | null {
  const facts = [
    airDate === null ? null : airDateShort(airDate, today),
    lengthInWords(runtimeMins),
  ].filter((one) => one !== null);

  return facts.length > 0 ? facts.join(" · ") : null;
}

/** The furthest off an episode is still counted in days. */
const COUNTED_DAYS = 14;

/**
 * What stands where an unaired episode's tick would be: *Tomorrow*, *In 5 days* up to 14,
 * and no words when it is further off. `null` when the row keeps its tick: the episode has
 * aired, today included, or has no date — TMDB leaves some long-aired ones undated, and a
 * row must not lose the only way to mark it. `today` is the reader's own day (`readerDay`).
 */
export function unairedTag(
  airDate: string | null,
  today: string,
): { readonly words: string | null } | null {
  if (airDate === null || airDate <= today) return null;

  const counted = calendarDay(airDate) - calendarDay(today) <= COUNTED_DAYS;
  return { words: counted ? daysUntilInWords(airDate, today) : null };
}
