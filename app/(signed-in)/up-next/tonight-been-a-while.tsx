"use client";

import { AnimatePresence } from "motion/react";

import type { UpNextEntry } from "@/db/access";
import { ROW_LIST } from "./up-next-card-styles";
import { UpNextEpisodeRow } from "./up-next-episode-row";
import { useSectionOpen } from "./use-section-open";

/**
 * Tonight's **Been a while** — issue #766, spec #722 §6: the watching shows past the twelve
 * most recently watched, under a heading with their count. It doesn't open or close yet
 * (#778).
 */
export function TonightBeenAWhile({
  entries,
  above,
}: {
  entries: readonly UpNextEntry[];
  /** Rows listed over these, for which posters load at once. */
  above: number;
}) {
  const section = useSectionOpen(entries.length);

  if (!section.open) return null;

  return (
    <section aria-labelledby="tonight-been-a-while-title" className="px-gutter pt-5 lg:px-0">
      <h2 id="tonight-been-a-while-title" className="flex min-h-11 items-center gap-2">
        <span className="bill-title text-bill-lg text-text">Been a while</span>{" "}
        <span className="text-meta text-dim" data-numeric>
          {entries.length}
        </span>
      </h2>
      <ul className={`relative ${ROW_LIST}`}>
        <AnimatePresence initial={false} mode="popLayout" onExitComplete={section.closed}>
          {entries.map((entry, index) => (
            <UpNextEpisodeRow
              key={entry.libraryEntryId}
              entry={entry}
              aboveFold={above + index < 5}
            />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}
