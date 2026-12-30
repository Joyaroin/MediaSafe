import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  castFrom,
  crewFrom,
  synopsisAndGenresFrom,
  synopsisFrom,
  watchProvidersFrom,
  whereToWatchFrom,
  type TmdbCreditsPayload,
  type TmdbOverviewPayload,
  type TmdbWatchProvidersPayload,
} from "@/tmdb/live-facts";

/**
 * The mapping behind title detail's three live-only sections, against fixtures shaped
 * like TMDB's documented responses. `tests/fixtures/tmdb/README.md` says where these
 * came from and why they are not a live capture.
 *
 * Every case here is one the mapping has to survive without throwing and without
 * inventing a value TMDB did not send — the same discipline `tests/tmdb-mirror.test.ts`
 * holds its own fixtures to.
 */

function fixture<T>(name: string): T {
  const file = path.join(import.meta.dirname, "fixtures", "tmdb", `${name}.json`);
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

const movieCredits = fixture<TmdbCreditsPayload>("movie-credits");
const tvCredits = fixture<TmdbCreditsPayload>("tv-credits");
const movieProviders = fixture<TmdbWatchProvidersPayload>("movie-watch-providers");
const tvProviders = fixture<TmdbWatchProvidersPayload>("tv-watch-providers");

/** The synopsis read's answer, issue #716: the text, and up to three genres. */
describe("synopsisAndGenresFrom", () => {
  const genres = (...names: (string | null | undefined)[]) =>
    names.map((name, id) => ({ id, name }));

  it("takes the text and the genres from the one response", () => {
    expect(
      synopsisAndGenresFrom({ overview: "A heist.", genres: genres("Drama", "Crime") }),
    ).toEqual({ synopsis: "A heist.", genres: ["Drama", "Crime"] });
  });

  it("keeps the first three, in TMDB's order", () => {
    expect(synopsisAndGenresFrom({ genres: genres("E", "D", "C", "B", "A") }).genres).toEqual([
      "E",
      "D",
      "C",
    ]);
  });

  it("has no genres where TMDB lists none", () => {
    for (const payload of [{}, { genres: [] }, { genres: null }]) {
      expect(synopsisAndGenresFrom(payload).genres).toEqual([]);
    }
  });

  it("passes over a genre with no name, and a name said twice", () => {
    expect(
      synopsisAndGenresFrom({
        genres: genres("", "  ", null, undefined, " Drama ", "Drama", "War"),
      }).genres,
    ).toEqual(["Drama", "War"]);
  });

  it("has no synopsis where TMDB wrote nothing, or only spaces", () => {
    for (const overview of ["", " \n\t ", null, undefined]) {
      expect(synopsisAndGenresFrom({ overview }).synopsis).toBeNull();
    }
    expect(synopsisAndGenresFrom({ overview: "  A heist.  " }).synopsis).toBe("A heist.");
  });
});

describe("synopsisFrom", () => {
  it("passes an overview through", () => {
    expect(synopsisFrom({ overview: "A film about a support group." })).toBe(
      "A film about a support group.",
    );
  });

  it("turns TMDB's empty string into null rather than an empty paragraph", () => {
    expect(synopsisFrom({ overview: "" })).toBeNull();
  });

  it("turns a missing overview into null", () => {
    expect(synopsisFrom({} as TmdbOverviewPayload)).toBeNull();
  });
});

describe("castFrom", () => {
  const cast = castFrom(movieCredits);

  it("returns the lead cast in TMDB's own billing order", () => {
    expect(cast.map((member) => member.name)).toEqual([
      "Edward Norton",
      "Brad Pitt",
      "Helena Bonham Carter",
      "Meat Loaf",
      "Jared Leto",
      "Zach Grenier",
      "Eion Bailey",
      "Christina Cabot",
    ]);
  });

  it("caps the list rather than listing the whole call sheet", () => {
    // The fixture carries nine cast entries; the ninth (order 8, "David Andrews") and
    // the malformed tenth are both past the cap.
    expect(cast).toHaveLength(8);
  });

  it("drops a cast member TMDB sent with no name", () => {
    expect(cast.some((member) => member.id === 99999)).toBe(false);
  });

  it("turns an empty character into null rather than an empty credit line", () => {
    const uncredited = cast.find((member) => member.id === 5);
    expect(uncredited?.character).toBeNull();
  });

  it("drops a cast member whose name is only spaces", () => {
    expect(castFrom({ cast: [{ id: 1, name: "  \n " }] })).toEqual([]);
  });

  it("keeps a real character name", () => {
    const narrator = cast.find((member) => member.id === 819);
    expect(narrator?.character).toBe("The Narrator");
  });
});

describe("crewFrom", () => {
  it("keeps only the named jobs a programme would credit", () => {
    const crew = crewFrom(movieCredits);
    expect(crew.map((member) => member.job)).toEqual(["Director", "Writer"]);
    // The director of photography and the editor are real credits and are not this
    // section's job — a page about the title, not a scroll through every department.
    expect(crew.some((member) => member.job === "Director of Photography")).toBe(false);
    expect(crew.some((member) => member.job === "Editor")).toBe(false);
  });

  it("credits one person once, under the first job the fixture lists", () => {
    const crew = crewFrom(movieCredits);
    // David Fincher is listed twice — Director, then Producer (not a lead job anyway).
    // Only the Director credit survives, and only once.
    expect(crew.filter((member) => member.id === 7467)).toHaveLength(1);
    expect(crew.find((member) => member.id === 7467)?.job).toBe("Director");
  });

  it("recognises a show's Creator credit, and keeps it over a later Director credit for the same person", () => {
    const crew = crewFrom(tvCredits);
    expect(crew.map((member) => `${member.name} — ${member.job}`)).toEqual([
      "Vince Gilligan — Creator",
    ]);
  });
});

describe("watchProvidersFrom", () => {
  it("returns the streaming services for the requested region", () => {
    const providers = watchProvidersFrom(movieProviders, "US");
    expect(providers.map((provider) => provider.name)).toEqual([
      "Netflix",
      "Disney Plus",
    ]);
  });

  it("never returns a rent or buy listing — this is reserved for streaming", () => {
    const providers = watchProvidersFrom(movieProviders, "US");
    expect(providers.some((provider) => provider.name === "Apple TV")).toBe(false);
  });

  it("reads free and ads-supported services, not only flatrate", () => {
    const providers = watchProvidersFrom(movieProviders, "CA");
    expect(providers.map((provider) => provider.name)).toEqual(["Crave", "Tubi"]);
  });

  it("returns nothing for a region TMDB has no listing for, rather than throwing", () => {
    expect(watchProvidersFrom(movieProviders, "JP")).toEqual([]);
  });

  it("deduplicates a provider TMDB lists in two buckets of the same region", () => {
    const providers = watchProvidersFrom(tvProviders, "US");
    expect(providers.filter((provider) => provider.id === 337)).toHaveLength(1);
  });

  it("drops a provider TMDB sent with no name", () => {
    const providers = watchProvidersFrom(tvProviders, "GB");
    expect(providers).toEqual([]);
  });
});

/**
 * TMDB lists a service's plans and its resellers as services of their own. Each service is
 * shown once (#701).
 */
describe("watchProvidersFrom: each service once", () => {
  /** The names that come out, for `names` going in, in TMDB's order. */
  const listed = (...names: string[]) =>
    watchProvidersFrom(
      {
        results: {
          CA: { flatrate: names.map((name, i) => ({ provider_id: i + 1, provider_name: name })) },
        },
      },
      "CA",
    ).map((provider) => provider.name);

  it("drops a plan when its service is listed, before or after it", () => {
    expect(listed("Netflix", "Netflix Standard with Ads")).toEqual(["Netflix"]);
    expect(listed("Netflix Standard with Ads", "Crave", "Netflix")).toEqual(["Crave", "Netflix"]);
  });

  it.each([
    "Amazon Channel",
    "Apple TV channel",
    "Roku Premium Channel",
    "Standard with Ads",
    "Basic with Ads",
    "with Ads",
    "Premium",
  ])("takes a name ending in ' %s' as a variant, in any case", (suffix) => {
    expect(listed(`Crave ${suffix}`, "Crave")).toEqual(["Crave"]);
    expect(listed(`Crave ${suffix.toUpperCase()}`, "Crave")).toEqual(["Crave"]);
    expect(listed(`Crave ${suffix.toLowerCase()}`, "Crave")).toEqual(["Crave"]);
  });

  it("keeps a reseller alone under its own full name", () => {
    expect(listed("Starz Amazon Channel")).toEqual(["Starz Amazon Channel"]);
  });

  it("keeps the first of two resellers of one service when neither is the service", () => {
    expect(listed("Starz Roku Premium Channel", "Crave", "Starz Amazon Channel")).toEqual([
      "Starz Roku Premium Channel",
      "Crave",
    ]);
  });

  it("reads + as Plus", () => {
    expect(listed("Paramount+ Amazon Channel", "Paramount Plus")).toEqual(["Paramount Plus"]);
    expect(listed("Paramount Plus Apple TV Channel", "Paramount+")).toEqual(["Paramount+"]);
  });

  it("ignores a space that differs", () => {
    expect(listed("AcornTV Amazon Channel", "Acorn TV")).toEqual(["Acorn TV"]);
    expect(listed("Acorn TV", "AcornTV")).toEqual(["Acorn TV"]);
  });

  it("takes a reseller of a plan as its service", () => {
    expect(listed("Paramount Plus", "Paramount Plus Premium Apple TV channel")).toEqual([
      "Paramount Plus",
    ]);
  });

  it("keeps services that only look alike", () => {
    expect(listed("Super Channel", "Super Channel Plus", "Criterion Channel", "Criterion")).toEqual([
      "Super Channel",
      "Super Channel Plus",
      "Criterion Channel",
      "Criterion",
    ]);
  });

  it("keeps a name that is nothing but a plan's words", () => {
    expect(listed("Premium", " with Ads")).toEqual(["Premium", " with Ads"]);
  });

  it("drops a name that is only spaces, and leaves an absurdly long one whole", () => {
    const long = `${"a".repeat(1_000)} Amazon Channel`;
    expect(listed("   ", "", long)).toEqual([long]);
  });
});

/** What the *Where to watch* line is drawn from (#714). */
describe("whereToWatchFrom", () => {
  const listing = [{ provider_id: 2, provider_name: "Apple TV" }];
  const netflix = { provider_id: 8, provider_name: "Netflix" };
  const from = (region: Record<string, unknown>) =>
    whereToWatchFrom({ results: { CA: region } }, "CA");

  it.each([
    ["rent only", { rent: listing }, true],
    ["buy only", { buy: listing }, true],
    ["both", { rent: listing, buy: listing }, true],
    ["neither", {}, false],
    ["empty lists", { rent: [], buy: [] }, false],
  ])("says whether it can be rented or bought: %s", (_, region, rentOrBuy) => {
    expect(from(region)).toEqual({ services: [], rentOrBuy });
    expect(from({ ...region, flatrate: [netflix] })).toEqual({
      services: [{ id: 8, name: "Netflix", logoPath: null }],
      rentOrBuy,
    });
  });

  it("names no shop", () => {
    expect(JSON.stringify(from({ rent: listing, buy: listing }))).not.toContain("Apple");
  });

  it("reads another region's shops as neither", () => {
    expect(whereToWatchFrom({ results: { US: { rent: listing } } }, "CA")).toEqual({
      services: [],
      rentOrBuy: false,
    });
    expect(whereToWatchFrom({}, "CA")).toEqual({ services: [], rentOrBuy: false });
  });
});
