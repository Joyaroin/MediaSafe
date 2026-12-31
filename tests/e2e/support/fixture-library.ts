import { randomUUID } from "node:crypto";

import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

/**
 * Seeds one title the poster-morph specs (issue #305) open, directly through the driver —
 * `fixture-session.ts`'s own reasoning applies unchanged: nothing here is reachable from
 * application code, and it has to write rows no application write path would, for an
 * account no read here ever pretends is real user data.
 *
 * ── A show, watched partway, rather than a film or an unwatched one ─────────────────────
 *
 * One
 * seed answers both: two aired episodes, the first watched and the second not, is the
 * minimum shape that state requires. Seeding one show once and opening it from both
 * surfaces, in two separate tests, is what proves the morph pairs on both entry paths —
 * a single seed that only one test ever opened would leave the other path unproven.
 */
export interface SeededTitle {
  readonly libraryEntryId: string;
  readonly titleName: string;
  readonly posterPath: string;
}

export async function seedWatchingShow(userId: string): Promise<SeededTitle> {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });

  try {
    const unique = randomUUID();
    const titleName = `E2E Fixture Show ${unique}`;
    const posterPath = `/e2e-fixture-${unique}.jpg`;
    // `tmdb_id` is unique per `kind`, not globally — a random value collides with an
    // existing row only by coincidence this run's throwaway database never has to survive.
    // Capped well under `integer`'s 2^31-1 ceiling because the two episode ids below are
    // derived from it (`tmdbId * 10 + 1/2`) and still have to fit the same column.
    const tmdbId = Math.floor(Math.random() * 200_000_000);

    const [titleRow] = await db
      .insert(schema.title)
      .values({
        kind: "show",
        tmdbId,
        name: titleName,
        releaseYear: 2024,
        posterPath,
        inProduction: true,
      })
      .returning({ id: schema.title.id });

    const airedYesterday = new Date(Date.now() - 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);

    const [watchedEpisode] = await db
      .insert(schema.episode)
      .values({
        titleId: titleRow.id,
        tmdbEpisodeId: tmdbId * 10 + 1,
        seasonNo: 1,
        episodeNo: 1,
        name: "Pilot",
        airDate: airedYesterday,
      })
      .returning({ id: schema.episode.id });

    // The second, unwatched episode — without it the title reads as *caught up*, not
    // *watching*, and never queues on Up next at all.
    await db.insert(schema.episode).values({
      titleId: titleRow.id,
      tmdbEpisodeId: tmdbId * 10 + 2,
      seasonNo: 1,
      episodeNo: 2,
      name: "The Second One",
      airDate: airedYesterday,
    });

    const [entryRow] = await db
      .insert(schema.libraryEntry)
      .values({ userId, titleId: titleRow.id })
      .returning({ id: schema.libraryEntry.id });

    await db.insert(schema.watch).values({
      userId,
      libraryEntryId: entryRow.id,
      titleId: titleRow.id,
      episodeId: watchedEpisode.id,
      watchedAt: new Date(),
      source: "e2e-fixture",
      sourceKey: randomUUID(),
    });

    return { libraryEntryId: entryRow.id, titleName, posterPath };
  } finally {
    await pool.end();
  }
}

/**
 * Seeds `count` films on the watchlist, each dated a day further into the future than the
 * last — Coming up's films (`db/access.ts`'s `listUpcomingFilms`: *standing at Watchlist, a
 * film, and a release date not before yesterday*). A library entry with no `watch` row is
 * watchlist by construction (`db/views.ts`'s `library_entry_state`), so this writes no
 * fourth table — a title, and a library entry, and nothing else.
 */
export async function seedWatchlistFilms(
  userId: string,
  count: number,
): Promise<readonly string[]> {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });

  try {
    const names: string[] = [];

    for (let day = 1; day <= count; day += 1) {
      const unique = randomUUID();
      const titleName = `E2E Fixture Film ${unique}`;
      const releaseDate = new Date(Date.now() + day * 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10);

      const [titleRow] = await db
        .insert(schema.title)
        .values({
          kind: "film",
          tmdbId: Math.floor(Math.random() * 200_000_000),
          name: titleName,
          releaseYear: new Date(releaseDate).getUTCFullYear(),
          releaseDate,
          posterPath: `/e2e-fixture-${unique}.jpg`,
        })
        .returning({ id: schema.title.id });

      await db.insert(schema.libraryEntry).values({ userId, titleId: titleRow.id });

      names.push(titleName);
    }

    return names;
  } finally {
    await pool.end();
  }
}

/**
 * A made-up TMDB id nobody holds yet: the database keeps the titles of earlier runs. Draws
 * until no `kind` title has the id and no episode has one of the ids `episodeIds` derives
 * from it. Without a `kind` the title's id is the caller's own, so only the episodes' count.
 */
export async function drawFreeId(
  db: ReturnType<typeof drizzle<typeof schema>>,
  draw: () => number,
  { kind, episodeIds }: { kind?: "show" | "film"; episodeIds: (tmdbId: number) => number[] },
): Promise<number> {
  for (;;) {
    const tmdbId = draw();
    const titles = kind
      ? await db
          .select({ id: schema.title.id })
          .from(schema.title)
          .where(and(eq(schema.title.kind, kind), eq(schema.title.tmdbId, tmdbId)))
      : [];
    const episodes = await db
      .select({ id: schema.episode.id })
      .from(schema.episode)
      .where(inArray(schema.episode.tmdbEpisodeId, episodeIds(tmdbId)));
    if (titles.length === 0 && episodes.length === 0) return tmdbId;
  }
}

/**
 * A show with one season of `episodes` aired episodes, the first `watched` of them
 * watched — issue #357's title page needs a season with gaps to mark, where
 * `seedWatchingShow`'s two episodes are one watched and one not.
 */
export async function seedShowWithSeason(
  userId: string,
  {
    episodes,
    watched,
    abandoned = false,
    tmdbId: standInId,
    watchedAt = new Date(),
    inProduction = true,
    nextSeason = 0,
    name,
    episodeName,
  }: {
    readonly episodes: number;
    readonly watched: readonly number[];
    /** A made-up title of the TMDB stand-in's (`fake-title.ts`). */
    readonly tmdbId?: number;
    /** The reader dropped it (`library_entry.abandoned_at`) — issue #551's exclusion. */
    readonly abandoned?: boolean;
    /** When the watches are dated; a later date ranks the show first on Tonight. */
    readonly watchedAt?: Date;
    /** `false` makes a show whose every episode is watched *finished*, not caught up. */
    readonly inProduction?: boolean;
    /** Aired, unwatched episodes of a second season. */
    readonly nextSeason?: number;
    readonly name?: string;
    readonly episodeName?: string;
  },
): Promise<SeededTitle> {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });

  try {
    const unique = randomUUID();
    const titleName = name ?? `E2E Fixture Season ${unique}`;
    const posterPath = `/e2e-fixture-${unique}.jpg`;
    // Capped so `tmdbId * 100 + episode` still fits `integer` (2^31 - 1); at 200M it
    // overflowed about nine runs in ten. From 10M, far above TMDB's own ids: a real show's
    // details load, and the tests that press their *Try again* need them to fail.
    const tmdbId = await drawFreeId(db, () => 10_000_000 + Math.floor(Math.random() * 10_000_000), {
      // A stand-in's id is the title's, so what is drawn here numbers the episodes alone.
      kind: standInId === undefined ? "show" : undefined,
      episodeIds: (id) =>
        Array.from({ length: episodes + nextSeason }, (_, index) => id * 100 + index + 1),
    });

    const [titleRow] = await db
      .insert(schema.title)
      .values({
        kind: "show",
        tmdbId: standInId ?? tmdbId,
        name: titleName,
        releaseYear: 2024,
        posterPath,
        inProduction,
      })
      .returning({ id: schema.title.id });

    const aired = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    const episodeRows = await db
      .insert(schema.episode)
      .values(
        Array.from({ length: episodes }, (_, index) => ({
          titleId: titleRow.id,
          tmdbEpisodeId: tmdbId * 100 + index + 1,
          seasonNo: 1,
          episodeNo: index + 1,
          name: episodeName ?? `Fixture Episode ${index + 1}`,
          airDate: aired,
        })),
      )
      .returning({ id: schema.episode.id, episodeNo: schema.episode.episodeNo });

    if (nextSeason > 0) {
      await db.insert(schema.episode).values(
        Array.from({ length: nextSeason }, (_, index) => ({
          titleId: titleRow.id,
          tmdbEpisodeId: tmdbId * 100 + episodes + index + 1,
          seasonNo: 2,
          episodeNo: index + 1,
          name: `Fixture Episode ${index + 1}`,
          airDate: aired,
        })),
      );
    }

    const [entryRow] = await db
      .insert(schema.libraryEntry)
      .values({ userId, titleId: titleRow.id, abandonedAt: abandoned ? new Date() : null })
      .returning({ id: schema.libraryEntry.id });

    for (const row of episodeRows) {
      if (!watched.includes(row.episodeNo)) continue;
      await db.insert(schema.watch).values({
        userId,
        libraryEntryId: entryRow.id,
        titleId: titleRow.id,
        episodeId: row.id,
        watchedAt,
        source: "e2e-fixture",
        sourceKey: randomUUID(),
      });
    }

    return { libraryEntryId: entryRow.id, titleName, posterPath };
  } finally {
    await pool.end();
  }
}

/**
 * One title in the library with no watch — *Not started* for a show, *To watch* for a film
 * (issue #555's words for the database's `watchlist`). A film's release date is fixed at
 * 2024-01-01, in the past, so it is *To watch* rather than coming soon; a show gets one
 * aired episode so it is a real show.
 */
export async function seedUnwatchedTitle(
  userId: string,
  kind: "show" | "film",
): Promise<SeededTitle> {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });

  try {
    const unique = randomUUID();
    const titleName = `E2E Fixture Unwatched ${kind} ${unique}`;
    const posterPath = `/e2e-fixture-${unique}.jpg`;
    const tmdbId = await drawFreeId(db, () => Math.floor(Math.random() * 20_000_000), {
      kind,
      episodeIds: (id) => (kind === "show" ? [id * 100 + 1] : []),
    });

    const [titleRow] = await db
      .insert(schema.title)
      .values({
        kind,
        tmdbId,
        name: titleName,
        releaseYear: 2024,
        releaseDate: kind === "film" ? "2024-01-01" : undefined,
        posterPath,
        inProduction: kind === "show" ? true : undefined,
      })
      .returning({ id: schema.title.id });

    if (kind === "show") {
      await db.insert(schema.episode).values({
        titleId: titleRow.id,
        tmdbEpisodeId: tmdbId * 100 + 1,
        seasonNo: 1,
        episodeNo: 1,
        name: "Pilot",
        airDate: "2024-01-01",
      });
    }

    const [entryRow] = await db
      .insert(schema.libraryEntry)
      .values({ userId, titleId: titleRow.id })
      .returning({ id: schema.libraryEntry.id });

    return { libraryEntryId: entryRow.id, titleName, posterPath };
  } finally {
    await pool.end();
  }
}
