import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { shelfTitles, TonightShelf } from "@/app/(signed-in)/up-next/tonight-shelf";
import { asUserId, listNotStartedShows, type TonightFilm } from "@/db/access";
import type { Transaction } from "@/db/client";
import { episode, libraryEntry, title, user } from "@/db/schema";
import { inTransaction, setUpTestDatabase } from "./support/database";

/**
 * A show not started on *Start something new*, rendered from what the read returns — issue
 * #767, and #603's starting episode.
 *
 * A show whose lowest season has no episode 1 starts from its earliest aired episode
 * (`tests/not-started.test.ts` holds that rule). This holds the other half: the length under
 * its poster is that episode's. The shelf is rendered with `renderToStaticMarkup` (vitest
 * runs in `node`, no DOM, as `tests/upcoming-surface.test.ts` does).
 */

setUpTestDatabase("mediasafe_not_started_row_test");

const RELEASED = "2020-01-01";

async function seedShow(
  tx: Transaction,
  name: string,
  episodes: { episodeNo: number; runtimeMins: number | null }[],
) {
  const id = `row-reader-${name}`;
  await tx.insert(user).values({ id, name: id, email: `${id}@example.test` });
  const [row] = await tx
    .insert(title)
    .values({ kind: "show", tmdbId: 9000 + name.length, name, releaseYear: 2022 })
    .returning({ id: title.id });
  let tmdbEpisodeId = 70000 + name.length * 100;
  for (const one of episodes) {
    await tx.insert(episode).values({
      titleId: row.id,
      tmdbEpisodeId: tmdbEpisodeId++,
      seasonNo: 1,
      episodeNo: one.episodeNo,
      name: `Episode ${one.episodeNo}`,
      airDate: RELEASED,
      runtimeMins: one.runtimeMins,
    });
  }
  await tx.insert(libraryEntry).values({ userId: id, titleId: row.id });
  return asUserId(id);
}

function film(runtimeMins: number | null): TonightFilm {
  return {
    kind: "film",
    tmdbId: 1,
    backdropPath: null,
    addedAt: "2026-01-01T00:00:00.000Z",
    libraryEntryId: `film-${runtimeMins}`,
    titleId: "title",
    titleName: "A film",
    releaseYear: 2024,
    posterPath: null,
    posterColour: null,
    runtimeMins,
  };
}

const textOf = (markup: string) => markup.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|");

describe("a poster on the shelf", () => {
  it("says the starting episode's length for a show whose first season starts at episode 2", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedShow(tx, "Missing pilot", [
        { episodeNo: 2, runtimeMins: 54 },
        { episodeNo: 3, runtimeMins: 31 },
      ]);

      const shows = await listNotStartedShows(reader, 10, tx);
      // The read must have produced the episode-2 start, or the line below proves nothing.
      expect([shows[0].seasonNo, shows[0].episodeNo]).toEqual([1, 2]);

      const titles = [...shelfTitles(shows, []).values()];
      const markup = renderToStaticMarkup(
        createElement(TonightShelf, { heading: "Start something new", time: "any", titles }),
      );

      expect(textOf(markup)).toContain("|Missing pilot|Show · 54 min|");
      expect(markup).toContain(`href="/titles/${shows[0].libraryEntryId}"`);
      expect(markup).not.toContain("<button");
    });
  });

  it("names the kind, and leaves an unknown length out", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedShow(tx, "Untimed", [{ episodeNo: 1, runtimeMins: null }]);
      const shows = await listNotStartedShows(reader, 10, tx);

      const lines = [...shelfTitles(shows, [film(139), film(null), film(0)]).values()].map(
        (one) => one.line,
      );

      expect(lines).toEqual(["Show", "Film · 2 h 19 min", "Film", "Film"]);
    });
  });

  it("is not there with nothing to start", () => {
    expect(
      renderToStaticMarkup(
        createElement(TonightShelf, { heading: "Start something new", time: "any", titles: [] }),
      ),
    ).toBe("");
  });
});
