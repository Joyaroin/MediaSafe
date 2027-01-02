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
  readonly episodeId: string | null;
  readonly source: "app" | "import";
  readonly sourceKey: string;
  /** `null` for an undated watch, which only an import writes. */
  readonly watchedAt: number | null;
}

export interface FakeServer {
  rows: FakeWatch[];
  /** The next app watch's `watched_at`. */
  now: number;
  /** The entries that are stopped. A watch written by `recordWatch` starts one again. */
  stopped: Set<string>;
}

export function createServer(): FakeServer {
  return { rows: [], now: 1000, stopped: new Set() };
}

export function copyOf(server: FakeServer): FakeServer {
  return { rows: [...server.rows], now: server.now, stopped: new Set(server.stopped) };
}

export function countOf(server: FakeServer, libraryEntryId: string, episodeId: string | null): number {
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
  episodeId: string | null,
  sourceKey: string,
  onlyIfUnwatched = false,
): void {
  if (onlyIfUnwatched && countOf(server, libraryEntryId, episodeId) > 0) return;
  const before = server.rows.length;
  insert(server, {
    libraryEntryId,
    episodeId,
    source: "app",
    sourceKey,
    watchedAt: (server.now += 1),
  });
  if (server.rows.length > before) server.stopped.delete(libraryEntryId);
}

export function setStopped(server: FakeServer, libraryEntryId: string, stopped: boolean): void {
  if (stopped) server.stopped.add(libraryEntryId);
  else server.stopped.delete(libraryEntryId);
}

export type WatchTarget = `app:${string}` | `id:${string}`;

export function targetOf(row: FakeWatch): WatchTarget {
  return row.source === "app" ? `app:${row.sourceKey}` : `id:${row.sourceKey}`;
}

export function episodeReading<Subject extends string | null>(
  server: FakeServer, libraryEntryId: string, episodeId: Subject,
) {
  const rows = server.rows
    .filter((row) => row.libraryEntryId === libraryEntryId && row.episodeId === episodeId)
    .sort((one, other) => (one.watchedAt ?? -1) - (other.watchedAt ?? -1) ||
      one.sourceKey.localeCompare(other.sourceKey));
  return {
    episodeId,
    watches: rows.length,
    appKeys: rows.map((row) => row.source === "app" ? row.sourceKey : null),
    watchTargets: rows.map(targetOf),
  };
}

export function undoWatch(
  server: FakeServer, libraryEntryId: string, episodeId: string | null, target?: WatchTarget,
): void {
  target ??= episodeReading(server, libraryEntryId, episodeId).watchTargets.at(-1);
  server.rows = server.rows.filter((row) => row.libraryEntryId !== libraryEntryId ||
    row.episodeId !== episodeId || targetOf(row) !== target);
}

export function unwatch(server: FakeServer, libraryEntryId: string, episodeId: string | null): void {
  server.rows = server.rows.filter(
    (row) => row.libraryEntryId !== libraryEntryId || row.episodeId !== episodeId,
  );
}

/** Every regular episode up to and including the one named that has no watch. */
export function episodesThrough(episodes: readonly FakeEpisode[], upToEpisodeId: string): string[] {
  const through = episodes.find((one) => one.id === upToEpisodeId)!;
  return episodes.filter((one) => one.seasonNo > 0 && (
    one.seasonNo < through.seasonNo ||
    (one.seasonNo === through.seasonNo && one.episodeNo <= through.episodeNo)
  )).map((one) => one.id);
}

export function markWatchedUpTo(
  server: FakeServer,
  episodes: readonly FakeEpisode[],
  libraryEntryId: string,
  upToEpisodeId: string,
  sourceKey: string,
): void {
  const watched = new Set(
    server.rows.filter((row) => row.libraryEntryId === libraryEntryId).map((row) => row.episodeId),
  );
  const at = (server.now += 1);
  for (const episodeId of episodesThrough(episodes, upToEpisodeId)) {
    if (watched.has(episodeId)) continue;
    insert(server, {
      libraryEntryId,
      episodeId,
      source: "app",
      sourceKey: `${sourceKey}:${episodeId}`,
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
