import type { WatchMarks } from "@/app/(signed-in)/library/watch-marks";

/**
 * *Start again* on a stopped show — issue #373, as a function of its collaborators so
 * `tests/start-again.test.ts` can hold the error discipline without a browser.
 *
 * Optimistic: the tile leaves the rail on the press. The save, and its message, are the watch
 * store's `setStopped`, the same as the title page's *Pick it up again*, so that a newer
 * press on either takes the other's message away (#862). A lost save puts the tile back, and
 * the message's *Try again* repeats the press.
 */
export interface StartAgainDeps {
  readonly store: Pick<WatchMarks, "setStopped">;
  readonly hide: (libraryEntryId: string) => void;
  readonly restore: (libraryEntryId: string) => void;
}

export async function startAgain(
  show: { readonly libraryEntryId: string; readonly titleName: string },
  deps: StartAgainDeps,
): Promise<void> {
  const id = show.libraryEntryId;
  deps.hide(id);

  const started = await deps.store.setStopped(id, { title: show.titleName }, false, () =>
    void startAgain(show, deps),
  );
  if (!started) deps.restore(id);
}
