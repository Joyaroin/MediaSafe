import { readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { WeekDays, WeekDaysLoading } from "@/app/(signed-in)/coming-up/week-days";
import { TonightComingUp } from "@/app/(signed-in)/up-next/tonight-coming-up";
import { nextPerTitle, timelineRows } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { UpcomingNothing } from "@/app/(signed-in)/up-next/upcoming-nothing";
import { UpcomingSurface } from "@/app/(signed-in)/up-next/upcoming-surface";
import type { UpcomingEpisode, UpcomingFilm } from "@/db/access";
import { ReadFailure } from "@/errors/read-failure";

/**
 * Coming up's list, rendered — issues #251, #252 and #774.
 *
 * `tests/upcoming-episodes.test.ts` and `tests/upcoming-films.test.ts` cover what the
 * database returns, and `tests/upcoming-grouping.test.ts` covers which rows come out of it,
 * what each says and which heading it is under. This covers the render, and only the parts
 * whose failure nothing else would announce:
 *
 *  1. **No row shows a time of day, and no row says the time is unknown.** The catalogue
 *     can support neither.
 *  2. **Nothing upcoming is a sentence, and a failed read is not that sentence.** The bug
 *     this whole application is shaped around.
 *  3. **A row keeps its shape** with no poster.
 *  4. **No release-type chip and no region** on a film.
 *  5. **Tonight's preview**, which still draws its own rows until #776.
 *
 * ── Why this renders where `tests/up-next-phone-rails.test.ts` reads source ──────────
 *
 * Because it can. Everything below is a server component over plain props — no store, no
 * router, no `useSyncExternalStore` — so `renderToStaticMarkup` gives the real markup, the
 * way `tests/library-surface.test.ts` and `tests/you-surface.test.ts` already do. The
 * route that draws it is source-read below.
 */

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..");

function sourceAt(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), "utf8");
}

const PAGE = "app/(signed-in)/coming-up/page.tsx";
const TONIGHT = "app/(signed-in)/up-next/page.tsx";

/** Today, for every case below. The rows are dated against it by hand so nothing here
 *  depends on when the suite runs. */
const TODAY = "2026-08-24";

let counter = 0;

function episodeOn(airDate: string, over: Partial<UpcomingEpisode> = {}): UpcomingEpisode {
  counter += 1;
  return {
    episodeId: `episode-${counter}`,
    libraryEntryId: `entry-${counter}`,
    titleName: "Severance",
    seasonNo: 2,
    episodeNo: 4,
    episodeName: "Woe's Hollow",
    // The show's poster, which is what an upcoming row draws — an unaired episode has no
    // still of its own, which is why these rows were drawing an empty box.
    posterPath: "/severance.jpg",
    stillPath: "/still.jpg",
    airDate,
    ...over,
  };
}

function filmOn(releaseDate: string, over: Partial<UpcomingFilm> = {}): UpcomingFilm {
  counter += 1;
  return {
    libraryEntryId: `film-entry-${counter}`,
    titleName: "One Battle After Another",
    posterPath: "/poster.jpg",
    releaseDate,
    ...over,
  };
}

function render(
  episodes: readonly UpcomingEpisode[],
  films: readonly UpcomingFilm[] = [],
  today = TODAY,
): string {
  const rows = timelineRows(episodes, films, today, "each-day");
  return renderToStaticMarkup(createElement(UpcomingSurface, { rows }));
}

/** The 7 days over the same rows the list is given. */
function renderWeek(
  episodes: readonly UpcomingEpisode[],
  films: readonly UpcomingFilm[] = [],
  today = TODAY,
): string {
  const rows = timelineRows(episodes, films, today, "each-day");
  return renderToStaticMarkup(createElement(WeekDays, { rows, today }));
}

/** Each of the days, in order. */
function daysOf(markup: string): string[] {
  return [...markup.matchAll(/<li\b[^>]*>(.*?)<\/li>/g)].map((match) => match[1]);
}

/** What a day's button is called, or `null` for a day that isn't one. */
function nameOf(day: string): string | null {
  return /<button[^>]* aria-label="([^"]+)"/.exec(day)?.[1] ?? null;
}

/** The text of each row, in order, tags taken out. */
function rowsOf(markup: string): string[] {
  return [...markup.matchAll(/<li[^>]*>(.*?)<\/li>/g)].map((match) =>
    match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(),
  );
}

function headingsOf(markup: string): string[] {
  return [...markup.matchAll(/<h2 id="coming-up-[^"]+"[^>]*>([^<]+)<\/h2>/g)].map(
    (match) => match[1],
  );
}

/** How many rows lead to a title. */
function rowCount(markup: string): number {
  return (markup.match(/href="\/titles\//g) ?? []).length;
}

describe("no row shows a time of day", () => {
  it("prints neither a clock time nor a *time unknown*", () => {
    const markup = render(
      [episodeOn(TODAY), episodeOn("2026-08-25"), episodeOn("2026-12-01")],
      [filmOn("2026-08-27")],
    );

    expect(markup).not.toMatch(/\b\d{1,2}:\d{2}\b/);
    expect(markup.toLowerCase()).not.toContain("unknown");
  });
});

describe("one list, under its headings — spec #722, section 11", () => {
  const episodes = [
    episodeOn(TODAY, { titleName: "Severance" }),
    episodeOn("2026-08-27", { titleName: "The Bear" }),
    episodeOn("2026-12-01", { titleName: "Silo" }),
  ];
  const films = [
    filmOn("2026-08-25", { titleName: "Anora" }),
    filmOn("2026-09-01", { titleName: "Flow" }),
  ];

  it("heads the rows with the timeline's own labels, in its order", () => {
    const headings = headingsOf(render(episodes, films));

    expect(headings).toEqual([
      ...new Set(
        timelineRows(episodes, films, TODAY, "each-day").map((row) => row.heading.label),
      ),
    ]);
    expect(headings).toEqual([
      "Today",
      "Tomorrow",
      "Later this week",
      "Next week",
      "December 2026",
    ]);
  });

  it("says each row's date, name, what and when, films and episodes alike", () => {
    expect(rowsOf(render(episodes, films))).toEqual([
      "24 Aug Severance S2 E4 · today",
      "25 Aug Anora Film · tomorrow",
      "27 Aug The Bear S2 E4 · in 3 days",
      "1 Sept Flow Film · in 8 days",
      "1 Dec Silo S2 E4 · in 3 months",
    ]);
  });

  it("says what follows under the row it follows", () => {
    const markup = render([
      episodeOn(TODAY, { libraryEntryId: "show", episodeNo: 4 }),
      episodeOn("2026-09-07", { libraryEntryId: "show", episodeNo: 5 }),
    ]);

    expect(rowsOf(markup)).toEqual([
      "24 Aug Severance S2 E4 · today Then 1 more this season",
    ]);
  });

  it("gives each row its own date, for a machine to read too", () => {
    expect(render([episodeOn("2026-12-01")])).toContain('<time dateTime="2026-12-01"');
  });

  /** A link with no label of its own is named by what is drawn in it, in the order drawn. */
  it("leaves a row's name to its words", () => {
    expect(render([episodeOn(TODAY)], [filmOn("2026-09-05")])).not.toContain("aria-label=");
  });
});

describe("nothing upcoming, and a read that failed", () => {
  it("renders the handoff's sentence when there is nothing coming", () => {
    const markup = render([]);

    expect(markup).toContain("No release dates yet");
    expect(markup).toContain("Nothing you keep has a date announced.");
    expect(markup).not.toContain('id="coming-up-');
  });

  /** A read a day wide can hold nothing but yesterday, which is nothing for this reader. */
  it("renders it when everything read is already past", () => {
    expect(render([episodeOn("2026-08-23")], [filmOn("2026-08-23")])).toContain(
      "No release dates yet",
    );
  });

  it("draws rows and no sentence with films alone, and with episodes alone", () => {
    expect(render([], [filmOn("2026-09-05")])).not.toContain("No release dates yet");
    expect(render([episodeOn(TODAY)])).not.toContain("No release dates yet");
  });

  /**
   * *No release dates yet* is exactly as plausible a lie as *you're caught up* was, so the
   * two treatments must not be able to be mistaken for each other.
   */
  it("looks nothing like the read-failure treatment", () => {
    const empty = renderToStaticMarkup(createElement(UpcomingNothing));
    const failed = renderToStaticMarkup(
      createElement(ReadFailure, { reference: "abc123", retry: () => {} }),
    );

    expect(empty).toContain("bill-title");
    expect(failed).not.toContain("bill-title");
    expect(failed).toContain("text-row font-semibold");
    expect(failed).toContain("abc123");
    expect(empty).not.toContain("abc123");
  });

  it("does not borrow the landing screen's or the desktop's empty sentence", () => {
    const markup = render([]);

    expect(markup).not.toContain("Nothing queued for tonight");
    expect(markup).not.toContain("caught up");
  });
});

describe("a row that is missing something", () => {
  const POSTER = 'class="poster w-12 shrink-0 [--poster-radius:var(--radius-1)]"';

  it("draws the show's poster rather than the episode's still", () => {
    const markup = render([episodeOn(TODAY)]);

    expect(markup).toContain("/severance.jpg");
    expect(markup).not.toContain("/still.jpg");
    expect(markup).toContain(POSTER);
  });

  it("keeps the poster's frame and shows initials when there is no poster", () => {
    const markup = render(
      [episodeOn(TODAY, { posterPath: null })],
      [filmOn(TODAY, { posterPath: null })],
    );

    expect(markup).not.toContain("<img");
    expect(markup.split(POSTER)).toHaveLength(3);
    expect(markup).toContain(">S<");
    expect(markup).toContain(">OBA<");
  });

  /** A name of nothing, of spaces or of markup still leaves a row that says when and links. */
  it.each(["", "   ", "<>", "****", "<b>x</b>"])("draws a row for a title named %j", (name) => {
    const markup = render([episodeOn(TODAY, { titleName: name, posterPath: null })]);

    expect(rowCount(markup)).toBe(1);
    expect(markup).toContain("S2 E4 · today");
    expect(markup).not.toContain("<b>");
  });

  /** An episode announced without a name reads as any other: the row prints no episode name. */
  it("does not number an unnamed episode twice", () => {
    expect(rowsOf(render([episodeOn(TODAY, { episodeName: null })]))).toEqual([
      "24 Aug Severance S2 E4 · today",
    ]);
  });
});

describe("where a row goes", () => {
  it("links to the title, for an episode and for a film", () => {
    const episode = episodeOn(TODAY);
    const film = filmOn("2026-09-05");
    const markup = render([episode], [film]);

    expect(markup).toContain(`href="/titles/${episode.libraryEntryId}"`);
    expect(markup).toContain(`href="/titles/${film.libraryEntryId}"`);
  });
});

describe("a film's row", () => {
  /** The handoff draws `Theatrical` and `· Canada`; neither is read (#252). */
  it("shows no release-type chip and no region", () => {
    const markup = render([], [filmOn(TODAY), filmOn("2026-09-05"), filmOn("2026-12-12")]);

    for (const word of ["Theatrical", "Digital", "Physical", "Limited", "Premiere", "Canada"]) {
      expect(markup).not.toContain(word);
    }
  });

  it("sets its words with no accent", () => {
    expect(render([], [filmOn("2026-09-05")])).not.toContain("text-accent");
  });

  it("counts against the day it is handed rather than any clock", () => {
    const film = filmOn("2026-08-25");

    expect(render([], [film], "2026-08-25")).toContain("Film · today");
    expect(render([], [film], "2026-08-24")).toContain("Film · tomorrow");
  });
});

describe("how many rows a show has", () => {
  it("draws a row on each day it airs in the next 7", () => {
    const markup = render([
      episodeOn(TODAY, { libraryEntryId: "daily", episodeNo: 1 }),
      episodeOn("2026-08-25", { libraryEntryId: "daily", episodeNo: 2 }),
    ]);

    expect(rowCount(markup)).toBe(2);
  });

  /** A show with a season already scheduled must not fill the screen with itself. */
  it("draws no row past the 7 days for a show that has one in them", () => {
    const markup = render(
      [TODAY, "2026-08-31", "2026-09-07", "2026-09-14"].map((day, index) =>
        episodeOn(day, { libraryEntryId: "weekly", episodeNo: index + 1 }),
      ),
    );

    expect(rowCount(markup)).toBe(1);
  });

  it("draws one row for a show with nothing in the 7", () => {
    const markup = render([
      episodeOn("2026-09-07", { libraryEntryId: "later", episodeNo: 1 }),
      episodeOn("2026-09-14", { libraryEntryId: "later", episodeNo: 2 }),
    ]);

    expect(rowCount(markup)).toBe(1);
  });
});

describe("the next 7 days — spec #722, section 11", () => {
  /** 24 August 2026 is a Monday. */
  const episodes = [
    episodeOn(TODAY, { libraryEntryId: "daily", episodeNo: 1 }),
    episodeOn(TODAY, { libraryEntryId: "daily", episodeNo: 2 }),
    episodeOn("2026-08-26", { libraryEntryId: "daily", episodeNo: 3 }),
    episodeOn("2026-08-30", { titleName: "The Bear", posterPath: "/bear.jpg" }),
    // Day 7 is the same weekday as today, and is not one of the 7.
    episodeOn("2026-08-31", { libraryEntryId: "daily", episodeNo: 4 }),
    // Yesterday is nobody's day.
    episodeOn("2026-08-23"),
  ];
  const films = [
    filmOn("2026-08-26", { titleName: "Anora", posterPath: "/anora.jpg" }),
    filmOn("2026-08-26", { titleName: "Flow", posterPath: "/flow.jpg" }),
    filmOn("2026-08-26", { titleName: "Zodiac", posterPath: "/zodiac.jpg" }),
    filmOn("2026-12-01", { titleName: "Silo" }),
  ];

  it("starts today, and each day with something on says how many rows it has", () => {
    const days = daysOf(renderWeek(episodes, films));

    expect(days).toHaveLength(7);
    expect(days.map(nameOf)).toEqual([
      // Two episodes of one show on one day are one row.
      "Today, Monday 24 August, 1 title",
      null,
      "Wednesday 26 August, 4 titles",
      null,
      null,
      null,
      "Sunday 30 August, 1 title",
    ]);
  });

  it("counts exactly the list's rows for each day, films included", () => {
    const list = render(episodes, films);
    const counts = daysOf(renderWeek(episodes, films)).map((day) =>
      Number(/(\d+) titles?"/.exec(day)?.[1] ?? 0),
    );
    const inList = [24, 25, 26, 27, 28, 29, 30].map(
      (date) => list.split(`<time dateTime="2026-08-${date}"`).length - 1,
    );

    expect(counts).toEqual(inList);
    expect(counts).toEqual([1, 0, 4, 0, 0, 0, 1]);
  });

  it("draws the weekday, *Today* for the first, and the day's number", () => {
    const days = daysOf(renderWeek(episodes, films));

    const words = [
      ["Today", "24"],
      ["Tue", "25"],
      ["Wed", "26"],
      ["Thu", "27"],
      ["Fri", "28"],
      ["Sat", "29"],
      ["Sun", "30"],
    ];
    words.forEach(([weekday, number], index) => {
      expect(days[index]).toContain(`>${weekday}</span>`);
      expect(days[index]).toContain(`>${number}</span>`);
    });
  });

  it("draws the day's first two posters, the second from lg: alone, and how many more", () => {
    const wednesday = daysOf(renderWeek(episodes, films))[2];
    const posters = [...wednesday.matchAll(/class="poster ([^"]*)"[^>]*><img[^>]*src="([^"]+)"/g)];

    // By name, as the list draws them: Anora, Flow, Severance, Zodiac.
    expect(posters.map((poster) => poster[2])).toEqual([
      "https://image.tmdb.org/t/p/w92/anora.jpg",
      "https://image.tmdb.org/t/p/w92/flow.jpg",
    ]);
    expect(posters[0][1].split(" ")).not.toContain("hidden");
    expect(posters[1][1].split(" ")).toEqual(expect.arrayContaining(["hidden", "lg:block"]));
    expect(wednesday).toContain('<span class="lg:hidden">+3</span>');
    expect(wednesday).toContain('<span class="hidden lg:inline">+2</span>');
  });

  it("says no *+* for a day whose posters are all drawn", () => {
    const [today] = daysOf(renderWeek(episodes, films));
    const two = daysOf(renderWeek([], [filmOn(TODAY), filmOn(TODAY)]))[0];

    expect(today).not.toContain("+");
    expect(two).toContain('<span class="lg:hidden">+1</span>');
    expect(two).not.toContain("lg:inline");
  });

  it("keeps the frame and shows initials for a title with no artwork", () => {
    const [today] = daysOf(renderWeek([episodeOn(TODAY, { posterPath: null })]));

    expect(today).not.toContain("<img");
    expect(today).toContain(">S</span>");
  });

  it("makes a day with nothing on it no button, with no fill, and words a reader hears", () => {
    const tuesday = daysOf(renderWeek(episodes, films))[1];

    expect(tuesday).not.toContain("<button");
    expect(tuesday).not.toContain("<form");
    expect(tuesday).not.toContain("quiet-fill");
    expect(tuesday).toContain('<span class="sr-only">Tuesday 25 August, no titles</span>');
  });

  it("fills the days that have something on", () => {
    const [today, , wednesday] = daysOf(renderWeek(episodes, films));

    for (const day of [today, wednesday]) {
      expect(day).toMatch(/<button[^>]*class="[^"]*quiet-fill/);
    }
  });

  it("tells today apart by its outline as well as its word, empty or not", () => {
    for (const markup of [renderWeek(episodes, films), renderWeek([], [filmOn("2026-12-01")])]) {
      const outlined = daysOf(markup).map((day) => day.includes("var(--color-text)]"));

      expect(outlined).toEqual([true, false, false, false, false, false, false]);
    }
  });

  it("draws all 7 empty when the only dates are later", () => {
    const days = daysOf(renderWeek([], [filmOn("2026-12-01")]));

    expect(days).toHaveLength(7);
    expect(days.map(nameOf)).toEqual(Array(7).fill(null));
  });

  it("draws nothing over no rows", () => {
    expect(renderWeek([])).toBe("");
    expect(renderWeek([episodeOn("2026-08-23")])).toBe("");
  });

  it("starts at the day it is handed, over a new month and year", () => {
    const names = daysOf(
      renderWeek([], [filmOn("2027-01-03"), filmOn("2026-12-30")], "2026-12-30"),
    ).map(nameOf);

    expect(names[0]).toBe("Today, Wednesday 30 December, 1 title");
    expect(names[4]).toBe("Sunday 3 January, 1 title");
  });

  it("waits as 7 days, with no list and nothing to press", () => {
    const waiting = renderToStaticMarkup(createElement(WeekDaysLoading));

    expect(waiting.match(/data-week-day/g)).toHaveLength(7);
    expect(waiting).not.toContain("<li");
    expect(waiting).not.toContain("<button");
    expect(waiting).toContain('aria-hidden="true"');
  });
});

describe("Tonight's preview, unchanged until #776", () => {
  const preview = (episodes: readonly UpcomingEpisode[]) =>
    renderToStaticMarkup(createElement(TonightComingUp, { episodes, today: TODAY }));

  it("draws each show once, its date in the meta line and its countdown beside it", () => {
    const markup = preview([
      episodeOn(TODAY, { libraryEntryId: "show", episodeNo: 4 }),
      episodeOn("2026-08-25", { libraryEntryId: "show", episodeNo: 5 }),
    ]);

    expect(rowCount(markup.replace('href="/coming-up"', ""))).toBe(1);
    expect(markup).toContain(">S2 E4 · 24 Aug · +1 remaining</p>");
    expect(markup).toContain(">Today</span>");
    expect(markup).toContain(
      'aria-label="Severance — S2 E4, Woe&#x27;s Hollow — +1 remaining — Today"',
    );
  });

  it("stops at three, and draws nothing over no dates", () => {
    const markup = preview([1, 2, 3, 4].map((day) => episodeOn(`2026-09-0${day}`)));

    expect(rowCount(markup)).toBe(3);
    expect(preview([])).toBe("");
  });

  /** The preview takes the soonest episode of a show and counts the rest. */
  it("takes the soonest episode of each show", () => {
    const [only, ...rest] = nextPerTitle([
      episodeOn(TODAY, { libraryEntryId: "jojo", episodeNo: 2 }),
      episodeOn("2026-08-31", { libraryEntryId: "jojo", episodeNo: 3 }),
      episodeOn("2026-09-07", { libraryEntryId: "jojo", episodeNo: 4 }),
    ]);

    expect(rest).toEqual([]);
    expect(only).toMatchObject({ episodeNo: 2, more: 2 });
  });
});

describe("Coming up is a route of its own, with both reads and one day", () => {
  const page = sourceAt(PAGE);

  /** One list of rows, so the 7 days can't count anything the list does not draw. */
  it("asks for the rows once, and gives them to the 7 days and the list", () => {
    expect(page.match(/timelineRows\(/g)).toHaveLength(1);
    expect(page).toContain('timelineRows(episodes, films, today, "each-day")');
    expect(page).toMatch(/<WeekDays\s+rows=\{rows\}\s+today=\{today\}\s*\/>/);
    expect(page).toMatch(/<UpcomingSurface\s+rows=\{rows\}\s*\/>/);
    // #556: the empty screen points to Search; no rail of trending titles hangs off it.
    expect(page).not.toMatch(/suggestion/i);
  });

  /** Tonight no longer pays for reads it does not draw, and no longer draws a pager. */
  it("leaves Tonight with no pager and no Coming up screen, only its preview's read", () => {
    // Charcoal, issue #400 (handoff §8.1): from `xl:`, Tonight's right column previews the
    // next three dated rows. That is the one upcoming read it makes — episodes, the same
    // cached read Coming up makes — and it draws no part of Coming up's own surface.
    const tonight = sourceAt(TONIGHT);
    expect(tonight).not.toContain("LandingPager");
    expect(tonight).not.toContain("<UpcomingSurface");
    expect(tonight).not.toContain("cachedUpcomingFilms");
    expect(tonight.match(/cachedUpcomingEpisodes\(userId\)/g)).toHaveLength(1);
    expect(tonight).toContain("<TonightComingUp");
  });

  /** Both reads go through the cache under the `up-next` tag, so a write on Tonight cannot
   *  leave Coming up describing a watchlist that has moved. */
  it("reads both through the cache", () => {
    expect(page).toContain("cachedUpcomingEpisodes(userId)");
    expect(page).toContain("cachedUpcomingFilms(userId)");
  });

  /** The one clock on this route, read once, against the reader's own zone. A second
   *  `new Date()` anywhere in this file would be a second answer to *what day is it*. */
  it("reads the reader's day once, from their own timezone", () => {
    expect(page).toContain("requireTimezone()");
    expect(page).toContain("readerDay(zone, new Date())");
    expect(page.match(/new Date\(\)/g)).toHaveLength(1);
  });

  /** One structure on every screen size, drawn once. A second, CSS-hidden copy for the
   *  desktop mounted every card twice and gave every poster two `ViewTransition`s sharing
   *  a name. */
  it("draws the surface once on every screen size", () => {
    expect(page.match(/<UpcomingSurface\b/g)).toHaveLength(1);
    expect(page).not.toMatch(/className="[^"]*(lg:hidden|hidden lg:block)/);
  });

  /**
   * **A failed read is never an empty page** — #251's *a failed read renders the inline
   * read-failure treatment with a reference id*, which is this route's `error.tsx` and is
   * only reached because nothing on the way to it catches.
   *
   * `cachedUpcomingEpisodes` throws through `unstable_cache`, `Promise.all` rejects on the
   * first rejection, and there is no `try` here — so *no release dates yet* is reachable
   * only from a read that succeeded. A `catch` returning `[]` anywhere on this path would
   * turn a database that is down into a reader with nothing coming, which is the exact
   * failure `AGENTS.md` opens on and the one `tvtracker` shipped for its whole life.
   */
  it("lets a failed read throw to the boundary rather than reading as nothing coming", () => {
    // The statement forms, not the word: this page's docblock says *there is no `try`
    // here* in prose, and an assertion that banned the word would ban saying so.
    expect(page).not.toMatch(/\btry\s*\{/);
    expect(page).not.toMatch(/\bcatch\s*[({]/);

    const boundary = sourceAt("app/(signed-in)/coming-up/error.tsx");
    expect(boundary).toContain("<ReadFailure");
    expect(boundary).toContain("referenceForBoundary");
  });
});
