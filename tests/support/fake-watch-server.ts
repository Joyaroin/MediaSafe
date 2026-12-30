/**
 * The watch writes of `db/access.ts`, over rows in memory: one row per watch, with the key it
 * was written under. For `tests/watch-marks-random.test.ts`.
 */

export interface FakeEpisode {
  readonly id: string;
  readonly seasonNo: number;
  readonly episodeNo: number;
}

export interface FakeWatch {
  readonly libraryEntryId: string;
  readonly episodeId: string;
  readonly source: "app" | "import";
  readonly sourceKey: string;
  /** `null` for an undated watch, which only an import writes. */
  readonly watchedAt: number | null;
}

export interface FakeServer {
  rows: FakeWatch[];
  /** The next app watch's `watched_at`. */
  now: number;
}

export function createServer(): FakeServer {
  return { rows: [], now: 1000 };
}

export function copyOf(server: FakeServer): FakeServer {
  return { rows: [...server.rows], now: server.now };
}

export function countOf(server: FakeServer, libraryEntryId: string, episodeId: string): number {
  return server.rows.filter(
    (row) => row.libraryEntryId === libraryEntryId && row.episodeId === episodeId,
  ).length;
}

/** `UNIQUE (user_id, source, source_key)`: the same key twice is one row. */
function insert(server: FakeServer, row: FakeWatch): void {
  if (server.rows.some((one) => one.source === row.source && one.sourceKey === row.sourceKey)) return;
  server.rows.push(row);
}

export function recordWatch(
  server: FakeServer,
  libraryEntryId: string,
  episodeId: string,
  sourceKey: string,
): void {
  insert(server, {
    libraryEntryId,
    episodeId,
    source: "app",
    sourceKey,
    watchedAt: (server.now += 1),
  });
}

/** Removes the newest watch of the episode, `watched_at desc nulls last`. */
export function undoWatch(server: FakeServer, libraryEntryId: string, episodeId: string): void {
  let newest: FakeWatch | undefined;
  for (const row of server.rows) {
    if (row.libraryEntryId !== libraryEntryId || row.episodeId !== episodeId) continue;
    if (newest === undefined || (row.watchedAt ?? -1) >= (newest.watchedAt ?? -1)) newest = row;
  }
  server.rows = server.rows.filter((row) => row !== newest);
}

export function unwatch(server: FakeServer, libraryEntryId: string, episodeId: string): void {
  server.rows = server.rows.filter(
    (row) => row.libraryEntryId !== libraryEntryId || row.episodeId !== episodeId,
  );
}

/** Every regular episode up to and including the one named that has no watch. */
export function markWatchedUpTo(
  server: FakeServer,
  episodes: readonly FakeEpisode[],
  libraryEntryId: string,
  upToEpisodeId: string,
  sourceKey: string,
): void {
  const through = episodes.find((one) => one.id === upToEpisodeId)!;
  const watched = new Set(
    server.rows.filter((row) => row.libraryEntryId === libraryEntryId).map((row) => row.episodeId),
  );
  const at = (server.now += 1);
  for (const one of episodes) {
    const upTo =
      one.seasonNo < through.seasonNo ||
      (one.seasonNo === through.seasonNo && one.episodeNo <= through.episodeNo);
    if (one.seasonNo <= 0 || !upTo || watched.has(one.id)) continue;
    insert(server, {
      libraryEntryId,
      episodeId: one.id,
      source: "app",
      sourceKey: `${sourceKey}:${one.id}`,
      watchedAt: at,
    });
  }
}

/** Takes back the app rows one `markWatchedUpTo` key wrote. */
export function undoMarkWatchedUpTo(
  server: FakeServer,
  libraryEntryId: string,
  sourceKey: string,
): void {
  server.rows = server.rows.filter(
    (row) =>
      row.libraryEntryId !== libraryEntryId ||
      row.source !== "app" ||
      !row.sourceKey.startsWith(`${sourceKey}:`),
  );
}
