import { describe, expect, it } from "vitest";

import {
  dayMonthInWords,
  daysUntilInWords,
  readerDay,
  timelineRows,
  tonightDates,
  type TimelineRow,
} from "@/app/(signed-in)/up-next/upcoming-grouping";

/**
 * The Upcoming rows, driven directly — issue #251, and the half of it the ticket asks
 * for Opus over.
 *
 * *Today* has to mean the reader's today, and a day that is wrong by one timezone is
 * wrong forever and looks entirely correct. So the cases below are not *does it sort* —
 * that would pass on a broken module — they are **a real day boundary in a non-UTC zone,
 * crossed in both directions**. `tests/server-day.test.ts` is the prior art: a day is a
 * claim about a zone, so it is asserted against one.
 *
 * No clock is read here because none is read there: `readerDay` takes the instant and
 * `timelineRows` takes the day, which is exactly what makes 23:30 in Auckland a case a
 * test can state.
 */

describe("the reader's today is the reader's, not the server's", () => {
  /**
   * The case the ticket is about. At 13:30 UTC on the 24th it is already 01:30 on the
   * 25th in Auckland (UTC+12 in August — the southern winter, so no daylight saving) and
   * still mid-morning on the 24th in Honolulu (UTC-10). One instant, three answers to
   * *what day is it*, and the reader's is the only one that may reach a heading.
   */
  const instant = new Date("2026-08-24T13:30:00Z");

  it("is tomorrow's date east of the line", () => {
    expect(readerDay("Pacific/Auckland", instant)).toBe("2026-08-25");
  });

  it("is the same date in UTC", () => {
    expect(readerDay("UTC", instant)).toBe("2026-08-24");
  });

  it("is still the previous date far enough west", () => {
    expect(readerDay("Pacific/Honolulu", instant)).toBe("2026-08-24");
  });

  /** Just before midnight in Honolulu is already tomorrow in UTC — the other side of the
   *  same boundary, which is where a naive `toISOString().slice(0, 10)` gets it wrong. */
  it("is the day before UTC's when the reader is west of it late at night", () => {
    const late = new Date("2026-08-25T05:30:00Z");
    expect(readerDay("Pacific/Honolulu", late)).toBe("2026-08-24");
    expect(readerDay("UTC", late)).toBe("2026-08-25");
  });

  /** Zero-padded, because it is a key as much as a label and `2026-8-4` compares
   *  differently from `2026-08-04`. */
  it("pads a single-digit month and day", () => {
    expect(readerDay("UTC", new Date("2026-01-04T12:00:00Z"))).toBe("2026-01-04");
  });
});

describe("a row's date", () => {
  it("is a day and a month, no year", () => {
    expect(dayMonthInWords("2026-12-01")).toBe("1 Dec");
    expect(dayMonthInWords("2026-09-05")).toBe("5 Sept");
  });
});

describe("how far away an episode is, in words", () => {
  /**
   * A coming-up row says how long you have to wait, not which date it is — the question a
   * reader brings to the list is *how soon*, and a date makes them do the sum.
   */
  it("counts the days from the reader's today", () => {
    expect(daysUntilInWords("2026-09-23", "2026-09-23")).toBe("Today");
    expect(daysUntilInWords("2026-09-24", "2026-09-23")).toBe("Tomorrow");
    expect(daysUntilInWords("2026-09-28", "2026-09-23")).toBe("In 5 days");
  });

  it("counts across a month end", () => {
    expect(daysUntilInWords("2026-10-02", "2026-09-29")).toBe("In 3 days");
  });
});

/**
 * The timeline both screens draw (spec #722, section 10): the two dated reads and the
 * reader's own day in, rows out. `today` is handed in, so no case here reads a clock.
 */

/** 2026-12-30, a Wednesday. `dayAhead(0)` is today and `dayAhead(6)` the last of the 7. */
const NOW = "2026-12-30";

function dayAhead(ahead: number, from = NOW): string {
  return new Date(Date.parse(`${from}T00:00:00Z`) + ahead * 86_400_000).toISOString().slice(0, 10);
}

/** One episode of one show, as the read returns it. `S2 E4` is written `[2, 4]`. */
function ep(show: string, ahead: number, [seasonNo, episodeNo]: readonly [number, number]) {
  return {
    libraryEntryId: `entry-${show}`,
    titleName: show,
    posterPath: `/${show}.jpg`,
    seasonNo,
    episodeNo,
    airDate: dayAhead(ahead),
  };
}

function film(name: string, ahead: number) {
  return {
    libraryEntryId: `film-${name}`,
    titleName: name,
    posterPath: null,
    releaseDate: dayAhead(ahead),
  };
}

/** A row as one line: days ahead, name, what and when, and what follows. */
function line(row: TimelineRow): string {
  const ahead = (Date.parse(row.day) - Date.parse(NOW)) / 86_400_000;
  const follows = row.follows === null ? "" : ` | ${row.follows}`;
  return `${ahead} ${row.titleName}: ${row.what} · ${row.when}${follows}`;
}

const everyDay = (episodes: ReturnType<typeof ep>[], films: ReturnType<typeof film>[] = []) =>
  timelineRows(episodes, films, NOW, "each-day").map(line);

const once = (episodes: ReturnType<typeof ep>[], films: ReturnType<typeof film>[] = []) =>
  timelineRows(episodes, films, NOW, "once").map(line);

describe("a show on 0, 1, 2 and 7 of the next 7 days, asked for both ways", () => {
  it("0 of 7: one row, on its next date", () => {
    const episodes = [ep("Severance", 9, [2, 4]), ep("Severance", 16, [2, 5])];

    expect(everyDay(episodes)).toEqual(["9 Severance: S2 E4 · in 9 days | Then 1 more this season"]);
    expect(once(episodes)).toEqual(["9 Severance: S2 E4 · in 9 days | Then 1 more this season"]);
  });

  it("1 of 7: one row on that day, and no row for a date past the 7", () => {
    const episodes = [ep("Severance", 3, [2, 4]), ep("Severance", 10, [2, 5])];

    expect(everyDay(episodes)).toEqual(["3 Severance: S2 E4 · in 3 days | Then 1 more this season"]);
    expect(once(episodes)).toEqual(["3 Severance: S2 E4 · in 3 days | Then 1 more this season"]);
  });

  it("2 of 7: a row on each day, and what follows on the last one only", () => {
    const episodes = [
      ep("Severance", 1, [2, 4]),
      ep("Severance", 4, [2, 5]),
      ep("Severance", 11, [2, 6]),
    ];

    expect(everyDay(episodes)).toEqual([
      "1 Severance: S2 E4 · tomorrow",
      "4 Severance: S2 E5 · in 4 days | Then 1 more this season",
    ]);
    expect(once(episodes)).toEqual(["1 Severance: S2 E4 · tomorrow | Then 2 more this season"]);
  });

  it("7 of 7: seven rows, today to day 6, and day 7 only counted", () => {
    const episodes = [0, 1, 2, 3, 4, 5, 6, 7].map((day) => ep("Daily", day, [1, day + 2]));

    expect(everyDay(episodes)).toEqual([
      "0 Daily: S1 E2 · today",
      "1 Daily: S1 E3 · tomorrow",
      "2 Daily: S1 E4 · in 2 days",
      "3 Daily: S1 E5 · in 3 days",
      "4 Daily: S1 E6 · in 4 days",
      "5 Daily: S1 E7 · in 5 days",
      "6 Daily: S1 E8 · in 6 days | Then 1 more this season",
    ]);
    expect(once(episodes)).toEqual(["0 Daily: S1 E2 · today | Then 7 more this season"]);
  });
});

describe("day 6 is in the next 7 days, and day 7 is not", () => {
  it("draws day 6 and only counts day 7", () => {
    expect(everyDay([ep("Show", 6, [1, 2]), ep("Show", 7, [1, 3])])).toEqual([
      "6 Show: S1 E2 · in 6 days | Then 1 more this season",
    ]);
  });

  it("gives day 7 no row beside an earlier one", () => {
    expect(everyDay([ep("Show", 2, [1, 2]), ep("Show", 7, [1, 3])])).toEqual([
      "2 Show: S1 E2 · in 2 days | Then 1 more this season",
    ]);
  });

  it("draws a show whose next date is day 7 once, however much follows", () => {
    expect(everyDay([ep("Show", 7, [1, 2]), ep("Show", 8, [1, 3])])).toEqual([
      "7 Show: S1 E2 · in 7 days | Then 1 more this season",
    ]);
  });

  it("answers for each show on its own", () => {
    expect(
      everyDay([ep("Near", 2, [1, 2]), ep("Far", 8, [1, 2]), ep("Near", 4, [1, 3])]),
    ).toEqual([
      "2 Near: S1 E2 · in 2 days",
      "4 Near: S1 E3 · in 4 days",
      "8 Far: S1 E2 · in 8 days",
    ]);
  });
});

describe("what one day of a show says", () => {
  const what = (...codes: (readonly [number, number])[]) =>
    timelineRows(
      codes.map((code) => ep("Show", 3, code)),
      [],
      NOW,
      "each-day",
    ).map((row) => row.what);

  it("names one episode by its code", () => {
    expect(what([2, 4])).toEqual(["S2 E4"]);
  });

  it("says a season starts for its episode 1", () => {
    expect(what([3, 1])).toEqual(["Season 3 starts"]);
  });

  it("counts a season's first with more of that season", () => {
    expect(what([3, 1], [3, 2])).toEqual(["Season 3 starts, 2 episodes"]);
  });

  it("counts a whole season in one day", () => {
    const season = Array.from({ length: 10 }, (_, i) => [3, i + 1] as const);

    expect(what(...season)).toEqual(["Season 3 starts, 10 episodes"]);
  });

  it("names two, next to each other or not", () => {
    expect(what([2, 3], [2, 4])).toEqual(["S2 E3 and E4"]);
    expect(what([2, 3], [2, 5])).toEqual(["S2 E3 and E5"]);
  });

  it("gives a run of three or more by its ends", () => {
    expect(what([2, 3], [2, 4], [2, 5])).toEqual(["S2 E3 to E5"]);
    expect(what([2, 3], [2, 4], [2, 5], [2, 6])).toEqual(["S2 E3 to E6"]);
  });

  it("counts three or more with a gap", () => {
    expect(what([2, 3], [2, 4], [2, 6])).toEqual(["3 episodes"]);
    expect(what([2, 3], [2, 5], [2, 6])).toEqual(["3 episodes"]);
  });

  it("counts two seasons in one day, a first episode among them or not", () => {
    expect(what([2, 10], [3, 1])).toEqual(["2 episodes"]);
    expect(what([2, 9], [2, 10], [3, 1])).toEqual(["3 episodes"]);
    expect(what([2, 10], [3, 2])).toEqual(["2 episodes"]);
  });
});

describe("then more this season", () => {
  it("counts the season of the day's last episode", () => {
    expect(
      everyDay([
        ep("Show", 3, [2, 10]),
        ep("Show", 3, [3, 1]),
        ep("Show", 10, [3, 2]),
        ep("Show", 17, [3, 3]),
      ]),
    ).toEqual(["3 Show: 2 episodes · in 3 days | Then 2 more this season"]);
  });

  it("leaves a later season out, and says nothing when nothing of this one is left", () => {
    expect(everyDay([ep("Show", 3, [2, 10]), ep("Show", 90, [3, 1])])).toEqual([
      "3 Show: S2 E10 · in 3 days",
    ]);
  });

  it("is each show's own count", () => {
    expect(
      once([ep("One", 1, [1, 2]), ep("Two", 1, [1, 2]), ep("Two", 8, [1, 3])]),
    ).toEqual(["1 One: S1 E2 · tomorrow", "1 Two: S1 E2 · tomorrow | Then 1 more this season"]);
  });
});

describe("how far away a row is, in words", () => {
  const when = (ahead: number) =>
    timelineRows([], [film("Film", ahead)], NOW, "each-day").map((row) => row.when);

  it.each([
    [0, "today"],
    [1, "tomorrow"],
    [2, "in 2 days"],
    [13, "in 13 days"],
    [14, "in 2 weeks"],
    [18, "in 3 weeks"],
    [59, "in 8 weeks"],
    [60, "in 2 months"],
    [74, "in 2 months"],
    [75, "in 3 months"],
  ])("%i days ahead is %s", (ahead, words) => {
    expect(when(ahead)).toEqual([words]);
  });

  it("says the same of an episode", () => {
    expect(everyDay([ep("Show", 14, [1, 2])])).toEqual(["14 Show: S1 E2 · in 2 weeks"]);
  });
});

describe("films and episodes in one list", () => {
  it("is by date, then by name, whatever the case", () => {
    const rows = everyDay(
      [ep("Cabinet", 2, [1, 2]), ep("Abbott", 5, [1, 2])],
      [film("zodiac", 2), film("Beekeeper", 2), film("Anora", 0)],
    );

    expect(rows).toEqual([
      "0 Anora: Film · today",
      "2 Beekeeper: Film · in 2 days",
      "2 Cabinet: S1 E2 · in 2 days",
      "2 zodiac: Film · in 2 days",
      "5 Abbott: S1 E2 · in 5 days",
    ]);
  });

  it("gives a film one row and nothing that follows, asked either way", () => {
    expect(once([], [film("Anora", 3)])).toEqual(["3 Anora: Film · in 3 days"]);
    expect(everyDay([], [film("Anora", 3)])).toEqual(["3 Anora: Film · in 3 days"]);
  });

  it("carries the entry, the poster, the day and a key of its own", () => {
    const [first, second] = timelineRows(
      [ep("Show", 1, [1, 2]), ep("Show", 2, [1, 3])],
      [],
      NOW,
      "each-day",
    );

    expect(first).toMatchObject({
      libraryEntryId: "entry-Show",
      posterPath: "/Show.jpg",
      day: "2026-12-31",
    });
    expect(first.key).not.toBe(second.key);
  });

  it("drops what is before the reader's today", () => {
    expect(everyDay([ep("Show", -1, [1, 2])], [film("Anora", -1)])).toEqual([]);
    expect(everyDay([ep("Show", -1, [1, 2]), ep("Show", 2, [1, 3])])).toEqual([
      "2 Show: S1 E3 · in 2 days",
    ]);
  });

  it("has no rows for no dates", () => {
    expect(everyDay([])).toEqual([]);
    expect(once([])).toEqual([]);
  });
});

describe("the heading a row is under, on every weekday as today", () => {
  /** Films on days 0 to 14 after `today`, so every day gets a row. */
  function headingsFrom(today: string): string[] {
    const films = Array.from({ length: 15 }, (_, ahead) => ({
      libraryEntryId: `film-${ahead}`,
      titleName: "Film",
      posterPath: null,
      releaseDate: dayAhead(ahead, today),
    }));
    return timelineRows([], films, today, "each-day").map((row) => row.heading.label);
  }

  /** Each heading as many times as it has days, in order. */
  function runs(labels: string[]): string[] {
    const counted: [string, number][] = [];
    for (const label of labels) {
      const last = counted.at(-1);
      if (last?.[0] === label) last[1] += 1;
      else counted.push([label, 1]);
    }
    return counted.map(([label, count]) => `${label} ${count}`);
  }

  it.each([
    ["Monday", "2026-12-07", 5, 7, 1],
    ["Tuesday", "2026-12-08", 4, 7, 2],
    ["Wednesday", "2026-12-09", 3, 7, 3],
    ["Thursday", "2026-12-10", 2, 7, 4],
    ["Friday", "2026-12-11", 1, 7, 5],
    ["Saturday", "2026-12-12", 0, 7, 6],
    // Tomorrow is Monday, so next week has six days left to name.
    ["Sunday", "2026-12-13", 0, 6, 7],
  ])("from a %s", (_weekday, today, later, next, month) => {
    expect(runs(headingsFrom(today))).toEqual([
      "Today 1",
      "Tomorrow 1",
      ...(later === 0 ? [] : [`Later this week ${later}`]),
      `Next week ${next}`,
      `December 2026 ${month}`,
    ]);
  });

  it("names the month and the year past next week, over a new year", () => {
    const rows = timelineRows(
      [],
      [film("Eve", 1), film("New", 2), film("Next", 5), film("Jan", 12), film("Feb", 40)],
      NOW,
      "each-day",
    );

    expect(rows.map((row) => [row.day, row.when, row.heading.label])).toEqual([
      ["2026-12-31", "tomorrow", "Tomorrow"],
      ["2027-01-01", "in 2 days", "Later this week"],
      ["2027-01-04", "in 5 days", "Next week"],
      ["2027-01-11", "in 12 days", "January 2027"],
      ["2027-02-08", "in 6 weeks", "February 2027"],
    ]);
  });

  it("keys a heading by what it is, a month by its year and month", () => {
    const keys = timelineRows(
      [],
      [film("a", 0), film("b", 1), film("c", 2), film("d", 6), film("e", 40)],
      NOW,
      "each-day",
    ).map((row) => row.heading.key);

    expect(keys).toEqual(["today", "tomorrow", "this-week", "next-week", "2027-02"]);
  });
});

describe("the reader's day, either side of UTC", () => {
  /** 13:30 UTC on the 30th is the 31st in Auckland and still the 30th in Toronto. */
  const instant = new Date("2026-12-30T13:30:00Z");
  const rows = (zone: string) =>
    timelineRows(
      [ep("Show", 1, [1, 2])],
      [film("Anora", 0)],
      readerDay(zone, instant),
      "each-day",
    ).map((row) => `${row.titleName} ${row.when}`);

  it("is today for a reader ahead of it, whose yesterday's film is gone", () => {
    expect(rows("Pacific/Auckland")).toEqual(["Show today"]);
  });

  it("is tomorrow for a reader behind it", () => {
    expect(rows("America/Toronto")).toEqual(["Anora today", "Show tomorrow"]);
  });
});

/** Tonight's *Coming up* (spec #722, section 10): the same rows, asked for once, cut short. */
const tonight = (episodes: ReturnType<typeof ep>[], films: ReturnType<typeof film>[] = []) =>
  tonightDates(episodes, films, NOW).map(line);

describe("what Tonight takes of the rows", () => {
  const films = (...days: number[]) => days.map((day) => film(`Film ${day}`, day));
  const names = (days: number[]) => tonightDates([], films(...days), NOW).map((row) => row.titleName);

  it("takes all of 5, and the first 5 of 6", () => {
    expect(names([1, 2, 3, 4, 5])).toEqual(["Film 1", "Film 2", "Film 3", "Film 4", "Film 5"]);
    expect(names([6, 5, 4, 3, 2, 1])).toEqual(["Film 1", "Film 2", "Film 3", "Film 4", "Film 5"]);
  });

  it("takes today and day 21, and not day 22", () => {
    expect(names([0, 21, 22])).toEqual(["Film 0", "Film 21"]);
    expect(tonight([ep("In", 21, [1, 2]), ep("Out", 22, [1, 2])])).toEqual([
      "21 In: S1 E2 · in 3 weeks",
    ]);
  });

  it("has nothing over no dates, or none within 21 days", () => {
    expect(tonight([])).toEqual([]);
    expect(tonight([ep("Past", -1, [1, 2])], [film("Far", 22)])).toEqual([]);
  });

  it("puts films and episodes together, by date, then by name", () => {
    expect(
      tonight([ep("Cabinet", 2, [1, 2]), ep("Abbott", 5, [1, 2])], [film("Beekeeper", 2)]),
    ).toEqual([
      "2 Beekeeper: Film · in 2 days",
      "2 Cabinet: S1 E2 · in 2 days",
      "5 Abbott: S1 E2 · in 5 days",
    ]);
  });

  /** A show on every day would otherwise fill the list. */
  it.each([
    [1, [3], "3 Daily: S1 E2 · in 3 days"],
    [2, [1, 4], "1 Daily: S1 E2 · tomorrow | Then 1 more this season"],
    [7, [0, 1, 2, 3, 4, 5, 6], "0 Daily: S1 E2 · today | Then 6 more this season"],
  ])("draws a show on %i of the next 7 days once, counting what follows", (_count, days, row) => {
    expect(tonight(days.map((day, at) => ep("Daily", day, [1, at + 2])))).toEqual([row]);
  });

  it("counts what follows past the 21 days too", () => {
    expect(tonight([ep("Weekly", 20, [1, 2]), ep("Weekly", 27, [1, 3])])).toEqual([
      "20 Weekly: S1 E2 · in 3 weeks | Then 1 more this season",
    ]);
  });

  it("gives the 5 places to 5 titles, however often one of them airs", () => {
    const daily = [0, 1, 2, 3, 4, 5, 6].map((day) => ep("Daily", day, [1, day + 2]));

    expect(
      tonightDates(daily, films(2, 3, 4, 5, 6), NOW).map((row) => row.titleName),
    ).toEqual(["Daily", "Film 2", "Film 3", "Film 4", "Film 5"]);
  });

  it("counts the 21 days from the reader's own today", () => {
    const instant = new Date("2026-12-30T13:30:00Z");
    const rows = (zone: string) =>
      tonightDates([], [film("Edge", 22)], readerDay(zone, instant)).map((row) => row.titleName);

    expect(rows("Pacific/Auckland")).toEqual(["Edge"]);
    expect(rows("America/Toronto")).toEqual([]);
  });
});
