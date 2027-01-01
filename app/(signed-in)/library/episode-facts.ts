import {
  calendarDay,
  dayMonthInWords,
  daysUntilInWords,
} from "@/app/(signed-in)/up-next/upcoming-grouping";
import { lengthInWords } from "./title-meta-line";

/**
 * An episode's air date — *12 Nov*, or *3 Mar 2027* when it is not this year. `today` is the
 * reader's day, as a `YYYY-MM-DD` string, and only its year is read.
 *
 * **Never an air time.** TMDB publishes an air *date* for an episode and no time of day at
 * all, so a *time unknown* state would be the only state half of the line ever reached.
 */
export function airDateShort(airDate: string, today: string): string {
  const year = airDate.slice(0, 4);
  const date = dayMonthInWords(airDate);
  return year === today.slice(0, 4) ? date : `${date} ${year}`;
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
