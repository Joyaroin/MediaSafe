/**
 * How a list of dated episodes becomes Today, Tomorrow, a named weekday and Later —
 * issue #251, and the piece of this ticket its *suggested model: Opus* note is about.
 *
 * ── The failure this module exists to make impossible ────────────────────────────────
 *
 * *Today* has to mean the **reader's** today. A grouping that is wrong by one timezone is
 * wrong forever and looks entirely correct: every row is present, every date is right,
 * and one show sits under the wrong heading for every reader east or west of whoever
 * wrote it. Nothing throws, and nobody reports it.
 *
 * So the zone and the day are **arguments**, and nothing in this file reads a clock.
 * `readerDay` turns an instant into a day in a named zone, `groupUpcoming` buckets against
 * a day it is handed, and `tests/upcoming-grouping.test.ts` drives both across a real
 * boundary in a non-UTC zone. This is the split `season-grouping.ts` already makes —
 * presentation vocabulary beside the read rather than inside the database — and #245 asks
 * for it here by name. (The retired Stats page's own figures module was the other worked
 * example until #249 deleted it with the page.)
 *
 * ── Two kinds of day, and they are not the same kind ─────────────────────────────────
 *
 * An **air date** is a `date` column with no instant in it: the day TMDB says an episode
 * goes out, the same string for every reader on earth. `episode-facts.ts` argues this at
 * length and this file inherits it — nothing here re-interprets an air date in anybody's
 * zone, and the weekday it prints is read off the date in UTC for that reason.
 *
 * The **reader's today** is the opposite: an instant, made into a day by a zone, which is
 * *the zone is a read-time lens*. It arrives here as a string of the same
 * shape, and comparing the two is then plain arithmetic over calendar days.
 *
 * ── The timeline ─────────────────────────────────────────────────────────────────────
 *
 * `timelineRows` turns the two dated reads and the reader's day into the rows Coming up
 * draws (spec #722, section 10). A **release date** is a catalogue `date` with no instant in
 * it, the same kind as an air date, so films and episodes are sorted into one list.
 * `groupUpcoming` and `nextPerTitle` are what Tonight's preview still uses.
 */

import type { UpcomingEpisode, UpcomingFilm } from "@/db/access";
import { episodeCode } from "./episode-card-line";

/** The bucket an upcoming row falls into, with the rows in the order they arrived. */
export interface UpcomingGroup<T> {
  /**
   * What the heading reads. A **name** and never a count — *no counts on a
   * rail head*, which #250 narrowed *from* the wider *no counts, anywhere* and which still
   * stands over every head in the build. *Today* does not say how many.
   */
  readonly label: string;
  /** Stable across renders and across days for the same bucket, so React keys and
   *  `aria-labelledby` have something to hold that is not the visible words. */
  readonly key: string;
  /**
   * `Mon 12 Oct` for *Today* and *Tomorrow*, `14 Oct` for a weekday — whose name is already
   * the label — and `null` for *Later*, which holds many days.
   */
  readonly date: string | null;
  readonly episodes: readonly T[];
}

/** How far ahead a day still gets its own weekday name before it becomes *Later*.
 *
 *  Six, which is *the rest of this week as a reader means it*: within six days every
 *  weekday name is unambiguous, and on the seventh *Monday* would be a week away and read
 *  as three days away. `Later` is what the handoff draws past that, and it is deliberately
 *  one bucket rather than a run of dates — a reader scanning for tonight does not need
 *  November broken into Tuesdays. */
const NAMED_WEEKDAY_HORIZON = 6;

/**
 * `2026-08-24` → the number of days since the epoch, as a plain integer.
 *
 * Built in UTC and read in UTC, so the arithmetic is over calendar days and never over
 * an elapsed duration — there is no hour in either operand, so no daylight-saving
 * transition can make two adjacent days 23 or 25 hours apart and round the subtraction
 * to the wrong integer. `episode-facts.ts`'s `airDateShort` constructs its instant the
 * same way, for the same mechanical reason.
 */
export function calendarDay(day: string): number {
  const [year, month, date] = day.split("-").map(Number);
  return Date.UTC(year, month - 1, date) / 86_400_000;
}

/**
 * `Monday` — the weekday an air date falls on.
 *
 * Formatted in UTC over an instant built in UTC. Both halves are load-bearing and the
 * first draft of `episode-facts.ts` had only the first: build the instant in UTC and
 * format it in the *server's* zone and a date comes back a day out on any machine west of
 * UTC, which here would print the wrong weekday under the right rows.
 */
function weekdayName(day: string): string {
  return inUtc(day, { weekday: "long" });
}

/** A calendar day in `en-GB` words, formatted in UTC for `weekdayName`'s reason. */
function inUtc(day: string, format: Intl.DateTimeFormatOptions): string {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date)).toLocaleDateString("en-GB", {
    ...format,
    timeZone: "UTC",
  });
}

/**
 * `6 Nov` — a day and a month, no year. What a *Later* row prints in its Meta line, and the
 * date beside a weekday heading. The countdown beside it says how far off it is, so a date
 * in January cannot be misread as last January.
 */
export function dayMonthInWords(day: string): string {
  return inUtc(day, { day: "numeric", month: "short" });
}

/**
 * **The reader's today** — an instant and a zone in, a `YYYY-MM-DD` day out.
 *
 * The instant is an argument rather than a `new Date()` inside, which is the property the
 * whole module is built on: a function that read the clock could not be asked what it says
 * at 23:30 in Auckland, and 23:30 in Auckland is the only interesting question here.
 *
 * `en-CA` is not used, and the parts are assembled by hand: a locale is a presentation
 * choice and this is a key, so it is built from the fields rather than from whatever
 * separator a runtime's `en-CA` happens to emit. `zone` is an IANA identifier — `lib/
 * timezone.ts` is the one place this application decides what is a zone, and `user.
 * timezone` is `NOT NULL` precisely so no caller here needs an "or else" branch.
 */
export function readerDay(zone: string, at: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(at);

  const field = (type: "year" | "month" | "day") =>
    parts.find((part) => part.type === type)?.value ?? "";

  return `${field("year")}-${field("month")}-${field("day")}`;
}

/**
 * **The buckets, in the order they are read.**
 *
 * Takes rows already ordered by air date (the read's own `order by`) and the reader's
 * today, and returns the groups in date order with each group's rows in the order they
 * arrived. Nothing is re-sorted here: an ordering decided twice is an ordering that comes
 * to disagree with itself, and the read is the one that has the tie-breakers.
 *
 * ── Anything before today is dropped, and that is not a filter the read forgot ───────
 *
 * `listUpcomingEpisodes` deliberately reads **one day wider than the server's own** —
 * `air_date >= current_date - 1` — because no zone on earth is more than a day from UTC,
 * so that window is a superset of every reader's *today or later* whatever hour it is.
 * Narrowing it to the reader's actual today is this function's job, done in the reader's
 * zone, once. The alternative was a day boundary computed in SQL and a second one computed
 * here for the labels, which is two clocks and one of them eventually wrong.
 *
 * Dropping is right rather than bucketing: an episode that aired yesterday is not
 * *upcoming*, it is on the next-episodes rail, and a *Yesterday* heading on this page
 * would be the second surface in the build answering *what can I watch now*.
 *
 * ── An empty group is never emitted ──────────────────────────────────────────────────
 *
 * A day with nothing on it has no heading, which is the rule for a rail applied
 * to a group, and it is why the buckets are discovered from the rows rather than laid out
 * in advance. A page with no rows at all returns no groups, and the surface answers that
 * with the handoff's sentence rather than four empty headings.
 */
export function groupUpcoming<T extends { readonly airDate: string }>(
  episodes: readonly T[],
  today: string,
): readonly UpcomingGroup<T>[] {
  const now = calendarDay(today);

  /**
   * Filled first, published second. An earlier draft pushed the group object as soon as it
   * saw the bucket's first row and then kept writing into the array behind its own
   * `readonly episodes` — which worked, and was a lie the type could not catch. The two
   * passes cost one `map` over a list this page has already read from Postgres.
   */
  const order: { label: string; key: string; date: string | null }[] = [];
  const byKey = new Map<string, T[]>();

  for (const one of episodes) {
    const ahead = calendarDay(one.airDate) - now;
    if (ahead < 0) continue;

    const bucket = bucketFor(ahead, one.airDate);
    const held = byKey.get(bucket.key);
    if (held) {
      held.push(one);
    } else {
      byKey.set(bucket.key, [one]);
      order.push(bucket);
    }
  }

  return order.map((bucket) => ({ ...bucket, episodes: byKey.get(bucket.key) ?? [] }));
}

/**
 * Which heading a row this many days ahead sits under.
 *
 * The key is the **bucket** and not the date, which matters for exactly one of the four:
 * *Later* holds many days and must be one group, so its key cannot carry a date. The
 * weekday's key does carry its date, because two different Mondays cannot both be inside
 * the six-day horizon but a key that was only `weekday-monday` would be one edit away from
 * merging them if it ever were.
 */
function bucketFor(
  ahead: number,
  airDate: string,
): { label: string; key: string; date: string | null } {
  const dated = inUtc(airDate, { weekday: "short", day: "numeric", month: "short" });

  if (ahead === 0) return { label: "Today", key: "today", date: dated };
  if (ahead === 1) return { label: "Tomorrow", key: "tomorrow", date: dated };
  if (ahead <= NAMED_WEEKDAY_HORIZON) {
    return {
      label: weekdayName(airDate),
      key: `weekday-${airDate}`,
      date: dayMonthInWords(airDate),
    };
  }
  return { label: "Later", key: "later", date: null };
}

/**
 * How far away a dated thing is, in words: *Today*, *Tomorrow*, *In 5 days* — what
 * Tonight's preview and `episode-facts.ts` print. Both arguments are calendar days (`YYYY-MM-DD`), and `today`
 * is the reader's own (`readerDay`), so two readers either side of midnight read their own.
 */
export function daysUntilInWords(day: string, today: string): string {
  return countdownInWords(calendarDay(day) - calendarDay(today));
}

function countdownInWords(ahead: number): string {
  if (ahead === 0) return "Today";
  if (ahead === 1) return "Tomorrow";
  return `In ${ahead} days`;
}

/**
 * One entry per **show**, not one per episode — the soonest thing coming, and how much
 * else is announced behind it.
 *
 * ── The bug this fixes ──────────────────────────────────────────────────────────────
 *
 * `listUpcomingEpisodes` returns every future-dated episode of every show you are
 * watching, and the surface drew a row for each. A show with a whole season announced —
 * an anime dropping weekly for three months — filled the entire screen with itself: nine
 * rows of *JoJo's Bizarre Adventure*, same poster, same name, differing only in a number
 * and a date.
 *
 * That is a list about episodes. This screen answers *what am I waiting for*, and the
 * answer is a show. So a show appears once, dated by the next episode of it, and the rest
 * of the season becomes a count.
 *
 * ── The soonest, and why no sorting happens here ────────────────────────────────────
 *
 * `listUpcomingEpisodes` orders by `air_date` and then by season and episode, so the first
 * row seen for a show *is* its soonest. A `Map` keeps insertion order, so the whole
 * function is one pass and the query's ordering survives into the groups — re-sorting here
 * would be a second opinion about order, free to disagree with the one in SQL.
 *
 * Keyed by `libraryEntryId` rather than by title name: two entries could share a name, and
 * the id is what the row navigates through anyway.
 */
/**
 * The soonest episode itself, widened by a count — rather than `{ next, more }`.
 *
 * Flat because everything downstream already knows how to read an episode: `groupUpcoming`
 * buckets on `airDate` and `UpcomingRow` draws the fields. A wrapper would have made both
 * reach through `.next` for every one of them, to hold a number.
 */
export type UpcomingTitle<T> = T & {
  /**
   * How many further episodes of this show are already announced — `0` when the next one
   * is the only thing dated.
   *
   * A count and not a list: the row says *what is coming and roughly how much*, and a
   * reader who wants the rest opens the show. *No counts on a rail head* is
   * about headings, and is untouched by a count inside a row.
   */
  readonly more: number;
};

export function nextPerTitle<T extends { readonly libraryEntryId: string }>(
  episodes: readonly T[],
): readonly UpcomingTitle<T>[] {
  const byEntry = new Map<string, { next: T; more: number }>();

  for (const one of episodes) {
    const seen = byEntry.get(one.libraryEntryId);
    if (seen === undefined) {
      byEntry.set(one.libraryEntryId, { next: one, more: 0 });
      continue;
    }
    seen.more += 1;
  }

  return [...byEntry.values()].map(({ next, more }) => ({ ...next, more }));
}

/** One show or film on one day: what Coming up draws one row from. */
export interface TimelineRow {
  /** One per entry and day, so it can key a list. */
  readonly key: string;
  readonly libraryEntryId: string;
  readonly titleName: string;
  readonly posterPath: string | null;
  /** `YYYY-MM-DD`. */
  readonly day: string;
  /** `S2 E4`, `Season 3 starts`, `S2 E3 to E6`, `3 episodes` or `Film`. */
  readonly what: string;
  /** `today`, `tomorrow`, `in 5 days`, `in 2 weeks` or `in 3 months`. */
  readonly when: string;
  /** `Then 4 more this season`, on a show's last row, when the season has more dated. */
  readonly follows: string | null;
  readonly heading: { readonly key: string; readonly label: string };
}

type TimelineEpisode = Pick<
  UpcomingEpisode,
  "libraryEntryId" | "titleName" | "posterPath" | "seasonNo" | "episodeNo" | "airDate"
>;

/** A show has a row for each day it airs in this many, today included. */
const EVERY_DAY_HORIZON = 7;

/**
 * The two dated reads and the reader's own day in, rows out: by date, then by name.
 *
 * `"each-day"` is Coming up: a show has a row for every day it airs in the next 7, today
 * included, and one with nothing in those has one row, on its next date. `"once"` gives
 * every show its next date alone. A film has one row either way.
 *
 * Both reads reach back before the server's day, so anything before `today` is dropped here.
 * The episodes of one day are taken in the order they arrive, which is the read's: by season,
 * then by episode.
 */
export function timelineRows(
  episodes: readonly TimelineEpisode[],
  films: readonly UpcomingFilm[],
  today: string,
  shows: "each-day" | "once",
): readonly TimelineRow[] {
  const now = calendarDay(today);
  const ahead = (day: string) => calendarDay(day) - now;

  const rows: TimelineRow[] = [];
  const add = (
    title: { libraryEntryId: string; titleName: string; posterPath: string | null },
    day: string,
    what: string,
    follows: string | null,
  ) =>
    rows.push({
      key: `${title.libraryEntryId}:${day}`,
      libraryEntryId: title.libraryEntryId,
      titleName: title.titleName,
      posterPath: title.posterPath,
      day,
      what,
      when: whenInWords(ahead(day)),
      follows,
      heading: headingFor(day, today),
    });

  const byShow = new Map<string, TimelineEpisode[]>();
  for (const one of episodes) {
    if (ahead(one.airDate) < 0) continue;
    const show = byShow.get(one.libraryEntryId);
    if (show) show.push(one);
    else byShow.set(one.libraryEntryId, [one]);
  }

  for (const show of byShow.values()) {
    const days = [...new Set(show.map((one) => one.airDate))].sort();
    const soon =
      shows === "once" ? [] : days.filter((day) => ahead(day) < EVERY_DAY_HORIZON);
    const drawn = soon.length > 0 ? soon : days.slice(0, 1);

    drawn.forEach((day, index) => {
      const onDay = show.filter((one) => one.airDate === day);
      const last = index === drawn.length - 1;
      add(onDay[0], day, episodesInWords(onDay), last ? followsInWords(show, onDay) : null);
    });
  }

  for (const one of films) {
    if (ahead(one.releaseDate) >= 0) add(one, one.releaseDate, "Film", null);
  }

  return rows.sort(
    (a, b) =>
      calendarDay(a.day) - calendarDay(b.day) ||
      a.titleName.localeCompare(b.titleName, "en", { sensitivity: "base" }) ||
      a.key.localeCompare(b.key),
  );
}

/** What one show has on one day. */
function episodesInWords(onDay: readonly TimelineEpisode[]): string {
  const { seasonNo, episodeNo } = onDay[0];
  const count = onDay.length;
  const oneSeason = onDay.every((one) => one.seasonNo === seasonNo);

  if (oneSeason && episodeNo === 1) {
    const starts = `Season ${seasonNo} starts`;
    return count === 1 ? starts : `${starts}, ${count} episodes`;
  }
  if (count === 1) return episodeCode(seasonNo, episodeNo);
  if (!oneSeason) return `${count} episodes`;

  const first = episodeCode(seasonNo, episodeNo);
  const lastNo = onDay[count - 1].episodeNo;
  if (count === 2) return `${first} and E${lastNo}`;
  const run = onDay.every((one, index) => one.episodeNo === episodeNo + index);
  return run ? `${first} to E${lastNo}` : `${count} episodes`;
}

/** The dated episodes after this day, of the season of the day's last episode. */
function followsInWords(
  show: readonly TimelineEpisode[],
  onDay: readonly TimelineEpisode[],
): string | null {
  const last = onDay[onDay.length - 1];
  const after = show.filter(
    (one) => one.seasonNo === last.seasonNo && one.airDate > last.airDate,
  ).length;
  return after > 0 ? `Then ${after} more this season` : null;
}

/** Days up to 13, weeks up to 59 days, then months of 30 days; weeks and months rounded. */
function whenInWords(ahead: number): string {
  if (ahead === 0) return "today";
  if (ahead === 1) return "tomorrow";
  if (ahead <= 13) return `in ${ahead} days`;
  if (ahead <= 59) return `in ${Math.round(ahead / 7)} weeks`;
  return `in ${Math.round(ahead / 30)} months`;
}

/** *Today*, *Tomorrow*, *Later this week*, *Next week*, then a month. Weeks start on Monday. */
function headingFor(day: string, today: string): TimelineRow["heading"] {
  const ahead = calendarDay(day) - calendarDay(today);
  if (ahead === 0) return { key: "today", label: "Today" };
  if (ahead === 1) return { key: "tomorrow", label: "Tomorrow" };

  // Day 0 of `calendarDay` was a Thursday, three days after a Monday.
  const toSunday = 6 - ((calendarDay(today) + 3) % 7);
  if (ahead <= toSunday) return { key: "this-week", label: "Later this week" };
  if (ahead <= toSunday + 7) return { key: "next-week", label: "Next week" };

  return { key: day.slice(0, 7), label: inUtc(day, { month: "long", year: "numeric" }) };
}
