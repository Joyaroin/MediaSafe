"use server";

import { invalidateFor } from "@/cache/tags";
import {
  markWatchedUpTo,
  readEpisodeWatches,
  readTitleState,
  recordWatch,
  undoMarkWatchedUpTo,
  undoWatch,
  unwatch,
  writeWithTitleState,
  type MarkWatchedUpToParams,
  type EpisodeWatchReading,
  type Executor,
  type RecordWatchParams,
  type TitleStateReading,
  type UndoMarkWatchedUpToParams,
  type UndoWatchParams,
  type UnwatchParams,
  type UserId,
} from "@/db/access";
import { referenceFor } from "@/errors/reference";
import { requireUserId } from "@/lib/session";
import { sourceKeyFrom } from "@/lib/source-key";

export type TitleWriteOutcome =
  | ({ readonly ok: true; readonly episodeWatches?: readonly EpisodeWatchReading[] } & TitleStateReading)
  | { readonly ok: false; readonly reference: string | null };

async function save(
  libraryEntryId: string,
  invalidates: Parameters<typeof invalidateFor>[0],
  surface: string,
  write: (userId: UserId, tx: Executor) => Promise<readonly (string | null)[]>,
): Promise<TitleWriteOutcome> {
  const userId = await requireUserId();

  let reading: TitleStateReading;
  let episodeWatches: EpisodeWatchReading[] = [];
  try {
    reading = await writeWithTitleState(userId, libraryEntryId, async (owner, tx) => {
      const episodeIds = await write(owner, tx);
      episodeWatches = await readEpisodeWatches(owner, libraryEntryId, episodeIds, tx);
    });
  } catch (error) {
    return { ok: false, reference: referenceFor(error, { surface }) };
  }

  invalidateFor(invalidates, userId);
  return { ok: true, ...reading, episodeWatches };
}

export async function recordWatchAction(params: RecordWatchParams): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "recordWatch", "record-watch", async (userId, tx) => {
    if (params.onlyIfUnwatched !== undefined && typeof params.onlyIfUnwatched !== "boolean") {
      throw new Error("Invalid onlyIfUnwatched value.");
    }
    sourceKeyFrom(params.sourceKey);
    await recordWatch(userId, params, tx);
    return [params.episodeId];
  });
}

export async function unwatchAction(params: UnwatchParams): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "unwatch", "unwatch", async (userId, tx) => {
    await unwatch(userId, params, tx);
    return [params.episodeId];
  });
}

export async function undoWatchAction(params: UndoWatchParams): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "undoWatch", "undo", async (userId, tx) => {
    await undoWatch(userId, params, tx);
    return [params.episodeId];
  });
}

export async function markWatchedUpToAction(
  params: MarkWatchedUpToParams,
): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "markWatchedUpTo", "mark-watched-up-to", async (userId, tx) => {
    sourceKeyFrom(params.sourceKey);
    return (await markWatchedUpTo(userId, params, tx)).coveredEpisodeIds;
  });
}

export async function undoMarkWatchedUpToAction(
  params: UndoMarkWatchedUpToParams,
): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "undoMarkWatchedUpTo", "undo-mark-watched-up-to", async (userId, tx) => {
    sourceKeyFrom(params.sourceKey);
    return (await undoMarkWatchedUpTo(userId, params, tx)).coveredEpisodeIds;
  });
}

/** A transport error can lose the answer after the transaction has committed. */
export async function readTitleStateAction(libraryEntryId: string): Promise<TitleStateReading> {
  return readTitleState(await requireUserId(), libraryEntryId);
}
