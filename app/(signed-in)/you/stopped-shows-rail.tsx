"use client";

import { useState } from "react";

import { watchMarks } from "@/app/(signed-in)/library/watch-marks";
import { PILL_TARGET, SECONDARY_PILL } from "@/app/buttons";
import type { LibraryStateGroupEntry } from "@/db/access";
import { startAgain } from "./start-again";
import { YouRail } from "./you-rail";
import { YouTitleTile } from "./you-title-tile";

/**
 * You's *Shows you stopped* rail — issue #373. `YouRail`'s shell and `YouTitleTile`'s tile,
 * unchanged, with *Start again* beneath each. The press is `start-again.ts`: optimistic,
 * through the watch store, and a lost write puts the tile back with one toast.
 *
 * Absent when there is nothing to show, `YouRail`'s own rule — including the moment the
 * last tile leaves on a press.
 */
export function StoppedShowsRail({ entries }: { readonly entries: readonly LibraryStateGroupEntry[] }) {
  const [gone, setGone] = useState<ReadonlySet<string>>(() => new Set());

  const deps = {
    store: watchMarks,
    hide: (id: string) => setGone((before) => new Set(before).add(id)),
    restore: (id: string) =>
      setGone((before) => {
        const after = new Set(before);
        after.delete(id);
        return after;
      }),
  };

  return (
    <YouRail
      label="Shows you stopped"
      entries={entries.filter((entry) => !gone.has(entry.libraryEntryId))}
      keyFor={(entry) => entry.libraryEntryId}
      renderItem={(entry, aboveFold) => (
        // `96` by `144` with the pill under it — handoff §6's rail, You's stopped form.
        <div className="flex w-[96px] flex-col">
          <YouTitleTile entry={entry} kind="show" aboveFold={aboveFold} compact />
          <button
            type="button"
            onClick={() => void startAgain(entry, deps)}
            aria-label={`Start ${entry.titleName} again`}
            // The quiet pill (handoff §6): `32px` drawn, `44px` to press.
            className={`${PILL_TARGET} self-start`}
          >
            {/* One line, always: at the pill's one size (`14px`, weight 600) *Start again*
                is a few pixels wider than the `96px` tile, and runs into the gap rather than
                wrapping under itself. */}
            <span className={`${SECONDARY_PILL} whitespace-nowrap`}>Start again</span>
          </button>
        </div>
      )}
    />
  );
}
