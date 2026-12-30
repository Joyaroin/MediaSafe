"use server";

import { invalidateFor } from "@/cache/tags";
import {
  markWatchedUpTo,
  readTitleState,
  recordWatch,
  undoMarkWatchedUpTo,
  undoWatch,
  unwatch,
  writeWithTitleState,
  type MarkWatchedUpToParams,
  type RecordWatchParams,
  type TitleStateReading,
  type UndoMarkWatchedUpToParams,
  type UnwatchParams,
  type TitleStateMutation,
} from "@/db/access";
import { referenceFor } from "@/errors/reference";
import { requireUserId } from "@/lib/session";

export type TitleWriteOutcome =
  | ({ readonly ok: true } & TitleStateReading)
  | { readonly ok: false; readonly reference: string | null };

async function save(
  libraryEntryId: string,
  invalidates: Parameters<typeof invalidateFor>[0],
  surface: string,
  write: TitleStateMutation,
): Promise<TitleWriteOutcome> {
  const userId = await requireUserId();

  let reading: TitleStateReading;
  try {
    reading = await writeWithTitleState(userId, libraryEntryId, write);
  } catch (error) {
    return { ok: false, reference: referenceFor(error, { surface }) };
  }

  invalidateFor(invalidates, userId);
  return { ok: true, ...reading };
}

export async function recordWatchAction(params: RecordWatchParams): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "recordWatch", "record-watch", (userId, tx) =>
    recordWatch(userId, params, tx),
  );
}

export async function unwatchAction(params: UnwatchParams): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "unwatch", "unwatch", (userId, tx) =>
    unwatch(userId, params, tx),
  );
}

export async function undoWatchAction(params: UnwatchParams): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "unwatch", "undo", (userId, tx) =>
    undoWatch(userId, params, tx),
  );
}

export async function markWatchedUpToAction(
  params: MarkWatchedUpToParams,
): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "markWatchedUpTo", "mark-watched-up-to", (userId, tx) =>
    markWatchedUpTo(userId, params, tx),
  );
}

export async function undoMarkWatchedUpToAction(
  params: UndoMarkWatchedUpToParams,
): Promise<TitleWriteOutcome> {
  return save(params.libraryEntryId, "undoMarkWatchedUpTo", "undo-mark-watched-up-to", (userId, tx) =>
    undoMarkWatchedUpTo(userId, params, tx),
  );
}

/** A transport error can lose the answer after the transaction has committed. */
export async function readTitleStateAction(libraryEntryId: string): Promise<TitleStateReading> {
  return readTitleState(await requireUserId(), libraryEntryId);
}
