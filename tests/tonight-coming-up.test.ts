import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import * as cache from "@/cache/tags";
import UpNextPage from "@/app/(signed-in)/up-next/page";
import { TonightComingUp } from "@/app/(signed-in)/up-next/tonight-coming-up";
import { tonightDates } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { UpNextWatching } from "@/app/(signed-in)/up-next/up-next-rails";

/**
 * What Tonight's page does with its dates (#776): a failed read is the failed screen, and the
 * empty screen gains them. The rows themselves are `tests/upcoming-grouping.test.ts`'s, and
 * their markup `tests/upcoming-surface.test.ts`'s.
 */

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireUserId: async () => "reader",
  requireTimezone: async () => "UTC",
}));
vi.mock("@/cache/tags", () => ({
  cachedLibrarySections: vi.fn(),
  cachedNotStartedShows: vi.fn(),
  cachedUpcomingEpisodes: vi.fn(),
  cachedUpcomingFilms: vi.fn(),
  cachedUpNextRails: vi.fn(),
  cachedWatchlistFilms: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(cache.cachedLibrarySections).mockResolvedValue([]);
  vi.mocked(cache.cachedNotStartedShows).mockResolvedValue([]);
  vi.mocked(cache.cachedUpcomingEpisodes).mockResolvedValue([]);
  vi.mocked(cache.cachedUpcomingFilms).mockResolvedValue([]);
  vi.mocked(cache.cachedUpNextRails).mockResolvedValue({ ongoing: [], oldFriends: [] });
  vi.mocked(cache.cachedWatchlistFilms).mockResolvedValue([]);
});

describe("a failed read of the dates", () => {
  /** The setup of the two below: with every read answered, the page is drawn. */
  it("draws the page when both reads answer", async () => {
    await expect(UpNextPage()).resolves.toBeTruthy();
  });

  it.each(["cachedUpcomingEpisodes", "cachedUpcomingFilms"] as const)(
    "throws to the failed screen when %s fails, never a Tonight without dates",
    async (read) => {
      const failure = new Error("the database is down");
      vi.mocked(cache[read]).mockRejectedValue(failure);

      await expect(UpNextPage()).rejects.toBe(failure);
      expect(cache[read]).toHaveBeenCalledWith("reader");
    },
  );
});

describe("the empty Tonight", () => {
  const today = "2026-12-30";

  async function emptied(releaseDate: string | null): Promise<string> {
    const films = releaseDate === null ? [] : [
      { libraryEntryId: "film", titleName: "Anora", posterPath: null, releaseDate },
    ];
    const rows = tonightDates([], films, today);
    return renderToStaticMarkup(
      (await UpNextWatching({
        date: "Wednesday 30 December",
        rails: { ongoing: [], oldFriends: [] },
        films: [],
        notStarted: [],
        comingUp: rows.length === 0 ? null : createElement(TonightComingUp, { rows }),
        readLibraryIsEmpty: async () => true,
        initialPutAway: [],
      })) as ReactElement,
    );
  }

  const words = (markup: string) => markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  it("shows the dates after its own words, which don't change", async () => {
    const without = words(await emptied(null));
    const withDates = words(await emptied("2027-01-02"));

    expect(without).toContain("Nothing queued for tonight");
    expect(without).not.toContain("Coming up");
    expect(withDates).toBe(`${without} Coming up All dates 2 Jan A Anora Film · in 3 days`);
  });

  it("is as it was with no dates: no heading, and no column", async () => {
    const markup = await emptied(null);

    expect(markup).not.toContain("tonight-coming-up-title");
    expect(markup).not.toContain("xl:grid");
  });
});
