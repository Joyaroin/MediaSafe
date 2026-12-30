import { describe, expect, it } from "vitest";

import { airDateShort } from "@/app/(signed-in)/library/episode-facts";
import {
  lengthInWords,
  titleMetaLine,
  titlePageMetaLine,
} from "@/app/(signed-in)/library/title-meta-line";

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
