import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { UnownedEpisodes } from "@/app/(signed-in)/catalogue/[kind]/[tmdbId]/unowned-episodes";
import { ProgrammeNoteEpisodes } from "@/app/(signed-in)/library/programme-note-episodes";
import type { UnownedEpisodeDetail } from "@/db/access";

/**
 * The page for a title you do not own, as a surface — issue #148.
 *
 * `tests/unowned-title-detail.test.ts` holds what the read answers. This file holds the
 * two things about the glass that would fail **silently** rather than on sight, which is
 * the line drawn around what earns a test:
 *
 *  1. **The episode list carries no progress and nothing that records.** It draws the
 *     added title's season buttons and row (issue #717), so it is the one component on this
 *     page that would start drawing a mark, a count or an *Up next* row if either were given
 *     more than an unowned title has. The rendered markup is checked for the absence, not
 *     the component's props — a reader of this page sees markup.
 *  2. **The route imports none of the owned controls.** *No remove, no unwatch, no watch
 *     mark* is a fact about the repository rather than about any one render, so it is
 *     checked as one — the shape `tests/remove-from-library-control.test.ts` established
 *     for *the remove control is on title detail and nowhere else*. The ticket's list also
 *     named a rating and an abandon; both controls have since been retired outright, so
 *     they are no longer in the list below — see its own comment for why a name that no
 *     longer exists is worse than useless there.
 *
 * `UnownedEpisodes` imports no action and nothing `server-only`, which is what makes it
 * renderable here at all. `tests/programme-note.test.ts` explains that boundary, and it is
 * why the page itself is exercised in a browser (`tests/e2e/unowned-seasons.spec.ts`)
 * rather than faked around `tmdb/catalogue.ts`.
 */

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..");
const ROUTE = "app/(signed-in)/catalogue";

function episode(overrides: Partial<UnownedEpisodeDetail> = {}): UnownedEpisodeDetail {
  return {
    id: "episode-1",
    seasonNo: 1,
    episodeNo: 1,
    name: "Winter Is Coming",
    airDate: null,
    runtimeMins: null,
    ...overrides,
  };
}

const TODAY = "2026-09-23";

const render = (episodes: UnownedEpisodeDetail[], kind: "film" | "show" = "show") =>
  renderToStaticMarkup(
    createElement(UnownedEpisodes, { kind, episodes, titleKey: `${kind}:1`, today: TODAY }),
  );

/** A day `days` after `TODAY`. */
const inDays = (days: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

const buttonsIn = (markup: string) => markup.match(/<button[\s\S]*?<\/button>/g) ?? [];
const rowsIn = (markup: string) => markup.match(/<li[\s\S]*?<\/li>/g) ?? [];
const textOf = (markup: string) => markup.replace(/<[^>]*>/g, "");

/** The season buttons, as what each says and whether it is the picked one. */
const seasonButtons = (markup: string) =>
  buttonsIn(markup).map((button) => [textOf(button), /aria-pressed="true"/.test(button)]);

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/**
 * Comments are stripped before any of the assertions below read a file. This route's
 * docblocks are largely *about* the owned controls and the owned read — why each one is
 * absent, and why `getTitleDetail` is left exactly as it is — so a check that scanned raw
 * text would be a check that could only pass by leaving the reasoning out.
 *
 * A line comment is matched only at the start of a line or after whitespace, so a `//` in
 * a URL survives.
 */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|\s)\/\/.*$/gm, "$1");
}

function routeSources(): { file: string; source: string }[] {
  return sourceFiles(path.join(REPOSITORY_ROOT, ROUTE)).map((file) => ({
    file: path.relative(REPOSITORY_ROOT, file),
    source: withoutComments(readFileSync(file, "utf8")),
  }));
}

describe("the unowned episode list", () => {
  it("names every episode, and never falls back to a bare number", () => {
    const markup = render([episode({ name: null })]);

    expect(markup).toContain("Not yet named");
    expect(markup).not.toMatch(/>\s*S\d+\s*E\d+\s*</);
  });

  it("gives several seasons a button each, Specials last, and opens on the first regular one", () => {
    const markup = render([
      episode({ id: "s0", seasonNo: 0, name: "A Christmas one" }),
      episode({ id: "s1", seasonNo: 1, name: "Pilot" }),
      episode({ id: "s2", seasonNo: 2, name: "Second Wind" }),
    ]);

    expect(seasonButtons(markup)).toEqual([
      ["Season 1", true],
      ["Season 2", false],
      ["Specials", false],
    ]);
    expect(markup).toMatch(/<h3[^>]*>Season 1<\/h3>/);
    expect(rowsIn(markup).map(textOf)).toEqual(["1Pilot"]);
  });

  it("gives one season its button too", () => {
    const markup = render([episode()]);

    expect(seasonButtons(markup)).toEqual([["Season 1", true]]);
    expect(rowsIn(markup)).toHaveLength(1);
  });

  it("opens on Specials when there is nothing else", () => {
    const markup = render([episode({ seasonNo: 0, name: "A Christmas one" })]);

    expect(seasonButtons(markup)).toEqual([["Specials", true]]);
    expect(markup).toMatch(/<h3[^>]*>Specials<\/h3>/);
    expect(markup).not.toContain("Season 0");
    expect(rowsIn(markup).map(textOf)).toEqual(["1A Christmas one"]);
  });

  it("says a show has no episode data rather than rendering an empty season", () => {
    const markup = render([]);

    expect(markup).toContain("No episode data yet.");
    expect(markup).not.toContain("Season");
    expect(markup).not.toMatch(/<button|<h3|<ol/);
  });

  it("renders nothing at all for a film", () => {
    // Recording a watch is something you do to a title you have. The owned page gave this
    // slot to the film recording control (issue #90) and has since moved that control to
    // its hero card, so the owned episode component renders nothing for a film either —
    // `tests/programme-note.test.ts` asserts that side in the same words.
    expect(render([], "film")).toBe("");
  });

  it("says each episode's date and length, with whichever is known", () => {
    const rows = rowsIn(
      render([
        episode({ id: "1", episodeNo: 1, name: "Both", airDate: "2025-02-06", runtimeMins: 54 }),
        episode({ id: "2", episodeNo: 2, name: "Date", airDate: "2026-02-06" }),
        episode({ id: "3", episodeNo: 3, name: "Length", runtimeMins: 154 }),
        episode({ id: "4", episodeNo: 4, name: "Neither" }),
      ]),
    ).map(textOf);

    expect(rows).toEqual([
      "1Both6 Feb 2025 · 54 min",
      "2Date6 Feb",
      "3Length2 h 34 min",
      "4Neither",
    ]);
  });

  it("says how soon an unaired episode airs, for two weeks, by the day it is given", () => {
    const rows = rowsIn(
      render(
        [0, 1, 5, 14, 15].map((days) =>
          episode({ id: `${days}`, episodeNo: days, name: "N", airDate: inDays(days) }),
        ),
      ),
    ).map((row) => textOf(row).match(/Tomorrow|In \d+ days/)?.[0] ?? null);

    expect(rows).toEqual([null, "Tomorrow", "In 5 days", "In 14 days", null]);
  });

  /**
   * The read is cached for six hours and its copy outlives a release. One made before issue
   * #717 has neither field, which the type cannot say.
   */
  it("shows a copy cached without dates and lengths as names alone", () => {
    const cached = JSON.parse(
      JSON.stringify([
        { id: "1", seasonNo: 1, episodeNo: 1, name: "Pilot" },
        { id: "2", seasonNo: 1, episodeNo: 2, name: "The Second" },
      ]),
    ) as UnownedEpisodeDetail[];
    const markup = render(cached);

    expect(rowsIn(markup).map(textOf)).toEqual(["1Pilot", "2The Second"]);
    // No empty line under a name, either.
    expect(markup).not.toContain("text-meta");
    expect(markup).not.toMatch(/NaN|Invalid|undefined/);
  });

  it("offers nothing but the season buttons, and states no progress", () => {
    const markup = render([
      episode({ id: "one", episodeNo: 1, airDate: inDays(-30) }),
      episode({ id: "two", episodeNo: 2, airDate: inDays(1) }),
      episode({ id: "three", seasonNo: 2, episodeNo: 1 }),
    ]);

    // Every button is a season's, and says only the season: no count, no *done*.
    expect(seasonButtons(markup)).toEqual([
      ["Season 1", true],
      ["Season 2", false],
    ]);
    expect(markup).not.toMatch(/<form|<input|<a /);
    for (const row of rowsIn(markup)) expect(row).not.toMatch(/<button|aria-label|role=/);
    expect(textOf(markup)).not.toMatch(/Mark|Rewatch|Unwatch|Watched|Up next|done/i);
    // Nor a hold or a watch menu, which answer a press the markup has no element for.
    expect(markup).not.toMatch(/select-none|data-holding|aria-haspopup/);
  });

  it("draws the added title's own row, with nothing in the tick's place", () => {
    const list = [
      episode({ id: "far", episodeNo: 1, airDate: inDays(40), runtimeMins: 54 }),
      episode({ id: "soon", episodeNo: 2, airDate: inDays(3) }),
    ];
    const added = renderToStaticMarkup(
      createElement(ProgrammeNoteEpisodes, {
        kind: "show",
        episodes: list.map((one) => ({
          ...one,
          stillPath: null,
          watched: false,
          watches: 0,
          upNext: false,
        })),
        episodesPending: false,
        libraryEntryId: "entry-1",
        titleName: "Show",
        posterPath: null,
        today: TODAY,
      }),
    );

    // *In 3 days* stands where the added row has it. A row with nothing to say there has no
    // slot for it, where the added row keeps an empty one.
    expect(rowsIn(render(list))[1]).toBe(rowsIn(added)[1]);
    expect(rowsIn(render(list))[0]).toBe(
      rowsIn(added)[0]!.replace(/<span class="flex w-20 [^"]*"><\/span>/, ""),
    );
  });
});

describe("what the unowned route does not import", () => {
  /**
   * Every control that answers a question about *you*. The ticket names them: progress,
   * state, up-next marking, remove, unwatch. A refactor that reached for the owned
   * components to save a file would look entirely ordinary in a diff, and would put a
   * watch mark on a title nobody owns.
   *
   * **`rating-control` and `abandon-control` are deliberately not in this list.** Both
   * modules are deleted. An entry naming a file that does not exist passes for ever and
   * checks nothing — a green assertion about a module nobody could import is worse than no
   * assertion, because it reads as coverage. What guards those two now is that there is
   * nothing to import; if either ever returns, it is that ticket's job to add it back here.
   */
  const OWNED = [
    "programme-note-content",
    "programme-note-episodes",
    "use-watch-mark",
    "watch-action",
    "watch-marks",
    "library-state",
  ];

  it.each(OWNED)("imports nothing from %s", (owned) => {
    const importers = routeSources()
      .filter(({ source }) => new RegExp(`from "[^"]*${owned}"`).test(source))
      .map(({ file }) => file);

    expect(importers).toEqual([]);
  });

  it("reads title detail through the unowned path, never through getTitleDetail", () => {
    const owned = routeSources().filter(({ source }) => /getTitleDetail/.test(source));

    // `getTitleDetail` is scoped by library entry and throws when there is no row. This
    // ticket leaves that alone; the way it leaves it alone is by not calling it from a
    // page whose whole premise is that there is no row.
    expect(owned.map(({ file }) => file)).toEqual([]);
    // `cachedUnownedTitleDetail` since issue #225, and `cachedFindUnownedTitleDetail`
    // since this screen started serving titles that are not mirrored at all — the same
    // read, answering `null` for an absent row instead of throwing, so that a missing
    // title stays distinguishable from a database that did not answer. What this asserts
    // is unchanged: one read of the borrowed half, on the unowned path.
    expect(
      routeSources().filter(({ source }) => /cachedFindUnownedTitleDetail/.test(source)).length,
    ).toBe(1);
  });
});

describe("the one control the page carries", () => {
   /**
   * *It carries one add* is the ticket's only criterion about something being present
   * rather than absent, and it is checked at the source rather than in a render for the
   * boundary `tests/programme-note.test.ts` names: the control imports
   * `titles/actions.ts`, which imports `tmdb/catalogue.ts`, which is `server-only` and
   * throws on import outside Next's own build. `catalogue-result.tsx` — the same shape on
   * the search screen — carries no render test either.
   *
   * **One**, not *at least one*: the count is the assertion. A second add offered
   * somewhere further down the page would be two ways into a library from a page whose
   * whole premise is that there is one.
   */
  /**
   * The screen's content, which is no longer `page.tsx`.
   *
   * It moved to `unowned-title-body.tsx` when the dialog that intercepts this route
   * arrived: there are two renders of this URL and there is one screen, so the screen is
   * written once and both render it — the same split `title-detail-body.tsx` and
   * `episode-detail-body.tsx` already use. `page.tsx` is now the route wrapper and
   * nothing else, so a check pointed at it would be checking an empty file and passing.
   */
  const pageSource = () =>
    routeSources().find(({ file }) => file.endsWith("unowned-title-body.tsx"));

  it("renders exactly one AddToLibraryControl, in the shared body", () => {
    const page = pageSource();
    expect(page).toBeDefined();

    const rendered = page?.source.match(/<AddToLibraryControl\b/g) ?? [];
    expect(rendered).toHaveLength(1);

    // And nothing else in the route renders one — the control lives on the page, not
    // inside the episode list or the live facts.
    const everywhere = routeSources().flatMap(
      ({ source }) => source.match(/<AddToLibraryControl\b/g) ?? [],
    );
    expect(everywhere).toHaveLength(1);
  });

  it("hands it the title, so the lost-write toast can name what was lost", () => {
    // `AGENTS.md`: the toast composes its own sentences from a title and takes no message,
    // precisely so there is no parameter an exception could arrive in.
    expect(pageSource()?.source).toMatch(/titleName=\{detail\.name\}/);
  });

  it("says Add, and names the title to a screen reader", () => {
    const control = routeSources().find(({ file }) =>
      file.endsWith("add-to-library-control.tsx"),
    );

    /**
     * Issue #357: the same one word a search result's add says. The page is about one title
     * of one kind already, so the button's job is the verb; the accessible name carries the
     * title for anybody without the page around it.
     */
    expect(control?.source).toMatch(/>\s*Add\s*</);
    expect(control?.source).toContain("aria-label={`Add ${titleName} to your library`}");
    expect(control?.source).not.toContain("Add to My Shows");
  });
});

describe("where a list row goes", () => {
  it("links an unowned row to the unowned page and an owned one to the library entry", () => {
    const row = readFileSync(
      path.join(REPOSITORY_ROOT, "app/(signed-in)/lists/[listId]/list-title-row.tsx"),
      "utf8",
    );

    // The one line issue #147 said would change when this ticket shipped. A list is not a
    // wall of dead posters any more: every row is a link.
    expect(row).toContain("`/catalogue/${title.kind}/${title.tmdbId}`");
    // An owned row goes through `PosterLink`, which carries its poster to the title page
    // (UI overhaul) and is the one place that spells the address.
    expect(row).toContain("libraryEntryId={title.libraryEntryId}");
    expect(
      readFileSync(path.join(REPOSITORY_ROOT, "app/(signed-in)/library/poster-link.tsx"), "utf8"),
    ).toContain("`/titles/${libraryEntryId}`");
  });
});
