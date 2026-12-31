import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  TonightFeatured,
  TonightFeaturedFilm,
} from "@/app/(signed-in)/up-next/tonight-featured";
import type { TonightEpisode, TonightFilm, TonightShow } from "@/db/access";

/**
 * What the pick's card draws when something isn't known or there is nothing to mark (#768,
 * spec #722 §3). A card with an empty queue can't be seeded in a browser, so it is rendered
 * here; that nothing moves in a browser is `tests/e2e/tonight-card.spec.ts`'s.
 */

const episode: TonightEpisode = {
  episodeId: "episode-4",
  seasonNo: 2,
  episodeNo: 4,
  episodeName: "Woe's Hollow",
  runtimeMins: 54,
  lastAiredInSeason: false,
  seasonAiring: false,
  lastOfShow: false,
  seasonReleased: 10,
  stillPath: "/still.jpg",
};

const show = (episodes: readonly TonightEpisode[], runtimeMins: number | null): TonightShow => ({
  kind: "show",
  libraryEntryId: "entry-1",
  titleId: "title-1",
  tmdbId: 95396,
  titleName: "Severance",
  releaseYear: 2022,
  posterPath: "/poster.jpg",
  posterColour: null,
  backdropPath: null,
  episodeId: episode.episodeId,
  episodeName: episode.episodeName,
  seasonNo: 2,
  episodeNo: 4,
  airDate: "2025-01-01",
  runtimeMins,
  stillPath: "/still.jpg",
  inProduction: true,
  seasonWatched: 3,
  seasonReleased: 10,
  queue: { episodes, more: episodes.length === 0 },
});

const film = (runtimeMins: number | null): TonightFilm => ({
  kind: "film",
  libraryEntryId: "entry-2",
  titleId: "title-2",
  tmdbId: 1064213,
  titleName: "Anora",
  releaseYear: 2024,
  posterPath: null,
  posterColour: null,
  backdropPath: "/wide.jpg",
  runtimeMins,
  addedAt: "2026-01-01T00:00:00.000Z",
});

const drawShow = (entry: TonightShow) =>
  renderToStaticMarkup(createElement(TonightFeatured, { entry, kind: "show", putAway: () => {}, puttingAway: false }));
const drawFilm = (of: TonightFilm) =>
  renderToStaticMarkup(createElement(TonightFeaturedFilm, { film: of, putAway: () => {}, puttingAway: false }));

const words = (markup: string) => markup.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");
/** The buttons' row, from its own tag to the end of the card. */
const row = (markup: string) => markup.slice(markup.indexOf("data-pick-actions"));

describe("the pick's card", () => {
  it("keeps Not tonight in the same row when there is nothing to mark", () => {
    const markable = drawShow(show([episode], 54));
    const empty = drawShow(show([], 54));

    expect(row(markable)).toContain("Mark watched");
    expect(row(markable)).toContain("Not tonight");
    for (const markup of [markable, empty]) {
      expect(markup.match(/data-pick-actions/g)).toHaveLength(1);
      expect(markup).toMatch(/data-pick-actions="" class="[^"]*\bh-12\b/);
    }
    expect(row(empty)).not.toContain("Mark watched");
    expect(row(empty)).toContain("Not tonight");
    /* What it knows of the episode it was on is still there. */
    expect(words(empty)).toContain("S2 E4 · Woe&#x27;s Hollow");
    expect(words(empty)).toContain("54 min · 3 of 10");
  });

  it("leaves out a length nobody has, and keeps the line's place", () => {
    const unknown = drawShow(show([{ ...episode, runtimeMins: null }], null));
    expect(words(unknown)).toContain("|3 of 10|");
    expect(words(unknown)).not.toContain("min");

    const zero = drawFilm(film(0));
    expect(words(zero)).toContain("|Film · 2024|");
    expect(words(zero)).not.toContain("min");
    expect(zero).toContain("data-pick-line");
    expect(zero).toContain('data-pick-service="film/1064213"');
  });

  it("gives a film its length alone", () => {
    const markup = drawFilm(film(139));

    expect(words(markup)).toContain("|2 h 19 min|");
    expect(words(markup)).toContain("Ready to watch");
    expect(markup).not.toMatch(/this season|role="img"/);
  });

  const files = (markup: string) => [
    ...new Set(
      [...markup.matchAll(/https:\/\/image\.tmdb\.org\/t\/p\/[^"\s]+/g)].map(([url]) => url),
    ),
  ];
  const tmdb = (file: string) => `https://image.tmdb.org/t/p/${file}`;

  it("asks for the wide picture alone, one file for each width, and never the poster beside it", () => {
    const markup = drawFilm({ ...film(139), posterPath: "/poster.jpg" });

    expect(files(markup)).toEqual([tmdb("w1280/wide.jpg"), tmdb("w780/wide.jpg")]);
    expect(markup).not.toContain('loading="lazy"');
  });

  it("offers the poster's sizes with no wide picture, and never a still", () => {
    const markup = drawShow(show([episode], 54));

    expect(files(markup)).toEqual([
      tmdb("w342/poster.jpg"),
      tmdb("w500/poster.jpg"),
      tmdb("w780/poster.jpg"),
    ]);
    expect(markup).not.toContain('loading="lazy"');
  });

  it("draws no picture with neither", () => {
    const markup = drawShow({ ...show([episode], 54), posterPath: null });

    expect(files(markup)).toEqual([]);
    expect(markup).not.toContain("<img");
  });
});
