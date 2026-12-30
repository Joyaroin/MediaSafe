import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { LIVE_FACT_FAILURE } from "@/app/(signed-in)/library/live-fact-copy";
import type { Outcome } from "@/app/(signed-in)/library/title-detail-actions";
import { synopsisAndGenresFrom, type SynopsisAndGenres } from "@/tmdb/live-facts";

/**
 * The synopsis and the genres line of a title's page, in its server markup (issue #716):
 * from TMDB's one response, through the mapping, to what is drawn.
 */

/** Server actions reach the database and TMDB; nothing drawn here calls one. */
vi.mock("@/app/(signed-in)/library/title-detail-actions", () => ({
  titleCastAndCrewAction: vi.fn(),
  titleSynopsisAction: vi.fn(),
  titleWhereToWatchAction: vi.fn(),
}));

const { SynopsisFactSection } = await import("@/app/(signed-in)/library/live-title-facts");

const draw = (initial: Outcome<SynopsisAndGenres>) =>
  renderToStaticMarkup(createElement(SynopsisFactSection, { kind: "show", tmdbId: 1, initial }));

const NAMES = ["Drama", "Crime", "Mystery", "Thriller", "Western"];

const drawn = (overview: string, genres: number) =>
  draw({
    ok: true,
    value: synopsisAndGenresFrom({
      overview,
      genres: NAMES.slice(0, genres).map((name, id) => ({ id, name })),
    }),
  });

/** What a reader reads, in order: each run of text. */
const texts = (markup: string) =>
  markup
    .split(/<[^>]*>/)
    .filter(Boolean)
    .map((text) => text.replaceAll("&amp;", "&"));

describe("the synopsis and the genres under it", () => {
  it.each([
    [0, []],
    [1, ["Drama"]],
    [3, ["Drama, Crime, Mystery"]],
    [5, ["Drama, Crime, Mystery"]],
  ])("with %i genres", (genres, line) => {
    expect(texts(drawn("A heist.", genres))).toEqual(["Synopsis", "A heist.", ...line]);
  });

  it("draws the genres in one dim line", () => {
    expect(drawn("A heist.", 3)).toMatch(/<p class="[^"]*\btext-dim\b[^"]*">Drama, Crime, Mystery</);
  });

  it("draws the genres alone where there is no synopsis", () => {
    const markup = drawn("", 2);

    expect(texts(markup)).toEqual(["Synopsis", "Drama, Crime"]);
    expect(markup.match(/<p/g)).toHaveLength(1);
  });

  it("draws nothing at all for neither", () => {
    expect(drawn("", 0)).toBe("");
  });

  it("shows a failed read as its failure, with no genres and no synopsis", () => {
    const markup = draw({ ok: false, reference: null });

    expect(texts(markup)).toEqual(["Synopsis", LIVE_FACT_FAILURE, "Try again"]);
  });
});
