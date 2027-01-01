import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  airDateShort,
  episodeFactsLine,
  unairedTag,
} from "@/app/(signed-in)/library/episode-facts";
import {
  lengthInWords,
  titleMetaLine,
  titlePageMetaLine,
} from "@/app/(signed-in)/library/title-meta-line";
import { dayMonthInWords, readerDay } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { buildHeatmap } from "@/app/(signed-in)/you/heatmap";
import { YearHeatmap } from "@/app/(signed-in)/you/year-heatmap";

/** An unaired episode's date in the row's trailing slot (Charcoal §8.6, issue #403). */
describe("airDateShort", () => {
  it("drops the year when the episode airs this year", () => {
    expect(airDateShort("2026-11-12", "2026-10-11")).toBe("12 Nov");
  });

  it("keeps the year when it does not", () => {
    expect(airDateShort("2027-03-03", "2026-10-11")).toBe("3 Mar 2027");
  });

  /**
   * **The zone bug this is built to avoid**, asserted rather than commented. An air date
   * has no zone in it, so the string must equal the column wherever this runs; the first
   * of the month is where a slip shows.
   */
  it("is the catalogue's day, not the server's", () => {
    expect(airDateShort("2026-03-01", "2026-01-01")).toBe("1 Mar");
  });
});

/** Safari writes *Sep* where the server writes *Sept*, so the names are the app's (#855). */
describe("short month names", () => {
  afterEach(() => vi.restoreAllMocks());

  it("are the server's twelve", () => {
    const names = Array.from({ length: 12 }, (_, month) =>
      airDateShort(`2026-${String(month + 1).padStart(2, "0")}-06`, "2026-01-01").split(" ")[1],
    );
    expect(names).toEqual([
      "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec",
    ]);
  });

  it("write September the same in all three places, on a machine that writes Safari's", () => {
    const own = Date.prototype.toLocaleDateString;
    vi.spyOn(Date.prototype, "toLocaleDateString").mockImplementation(function (this: Date, ...args) {
      return own.apply(this, args).replace(/\bSept\b/, "Sep");
    });
    const heatmap = buildHeatmap([], "UTC", "2026-12-30");

    expect(airDateShort("2027-09-06", "2026-01-01")).toBe("6 Sept 2027");
    expect(dayMonthInWords("2026-09-06")).toBe("6 Sept");
    expect(renderToStaticMarkup(createElement(YearHeatmap, { heatmap }))).toContain(">Sept</span>");
  });
});

/** The line under an episode's name (issue #715). */
describe("episodeFactsLine", () => {
  const today = "2026-12-30";

  it("writes the date and the length", () => {
    expect(episodeFactsLine("2025-02-06", 54, today)).toBe("6 Feb 2025 · 54 min");
  });

  it("writes whichever is known", () => {
    expect(episodeFactsLine("2026-02-06", null, today)).toBe("6 Feb");
    expect(episodeFactsLine(null, 80, today)).toBe("1 h 20 min");
  });

  it.each([null, 0, -5])("is no line at all with no date and a length of %s", (runtimeMins) => {
    expect(episodeFactsLine(null, runtimeMins, today)).toBeNull();
  });
});

/** The words where an unaired episode's tick would be (issue #715). */
describe("unairedTag", () => {
  const today = "2026-09-23";

  it.each([
    ["2026-09-24", "Tomorrow"],
    ["2026-09-25", "In 2 days"],
    ["2026-10-07", "In 14 days"],
    ["2026-10-08", null],
    ["2028-01-01", null],
  ])("says of %s: %s", (airDate, words) => {
    expect(unairedTag(airDate, today)).toEqual({ words });
  });

  it.each([today, "2026-09-22", "2010-01-01", null])("leaves %s its tick", (airDate) => {
    expect(unairedTag(airDate, today)).toBeNull();
  });

  it("turns at midnight in the reader's zone, across a year's end", () => {
    // Midnight at the start of 2027 in Auckland, a minute either side; London is still on the 31st.
    const before = new Date("2026-12-31T10:59:00Z");
    const after = new Date("2026-12-31T11:00:00Z");
    const tag = (zone: string, at: Date) => unairedTag("2027-01-01", readerDay(zone, at));

    expect(tag("Pacific/Auckland", before)).toEqual({ words: "Tomorrow" });
    expect(tag("Pacific/Auckland", after)).toBeNull();
    expect(tag("Europe/London", after)).toEqual({ words: "Tomorrow" });
  });
});

/** One way to write a length, whatever it is the length of (issue #711). */
describe("lengthInWords", () => {
  it.each([
    [1, "1 min"],
    [59, "59 min"],
    [60, "1 h"],
    [61, "1 h 1 min"],
    [120, "2 h"],
    [154, "2 h 34 min"],
  ])("writes %i minutes as %s", (minutes, words) => {
    expect(lengthInWords(minutes)).toBe(words);
  });

  it.each([0, -1, null])("says nothing for %s", (minutes) => {
    expect(lengthInWords(minutes)).toBeNull();
  });
});

describe("titleMetaLine", () => {
  it("prints a film's length after its year, and no length for a show", () => {
    expect(titleMetaLine({ kind: "film", releaseYear: 1994, runtimeMins: 154 })).toBe(
      "1994 · 2 h 34 min",
    );
    expect(titleMetaLine({ kind: "show", releaseYear: 2022, runtimeMins: 54 })).toBe("2022");
  });

  it.each([0, null])("leaves out a length of %s", (runtimeMins) => {
    expect(titleMetaLine({ kind: "film", releaseYear: 1994, runtimeMins })).toBe("1994");
    expect(titleMetaLine({ kind: "film", releaseYear: null, runtimeMins })).toBeNull();
  });
});

/** The title page's meta line leads with the kind (Charcoal §8.6, §8.7, issue #403). */
describe("titlePageMetaLine", () => {
  const show = (seasonNos: readonly number[]) =>
    titlePageMetaLine({
      kind: "show",
      releaseYear: 2022,
      runtimeMins: null,
      episodes: seasonNos.map((seasonNo) => ({ seasonNo })),
    });

  it("counts no seasons when none are known", () => {
    expect(show([])).toBe("Series · 2022");
  });

  it("says 1 season for one, however many episodes it has", () => {
    expect(show([1, 1, 1])).toBe("Series · 1 season · 2022");
  });

  it("counts two seasons, leaving Specials out", () => {
    expect(show([0, 1, 1, 2])).toBe("Series · 2 seasons · 2022");
  });

  it("leaves the count out for a show with only Specials", () => {
    expect(show([0, 0])).toBe("Series · 2022");
  });

  it("says Film before the year and the length", () => {
    expect(
      titlePageMetaLine({ kind: "film", releaseYear: 1994, runtimeMins: 154, episodes: [] }),
    ).toBe("Film · 1994 · 2 h 34 min");
  });

  it("still names the kind when the mirror has nothing else", () => {
    expect(
      titlePageMetaLine({ kind: "film", releaseYear: null, runtimeMins: null, episodes: [] }),
    ).toBe("Film");
  });
});
