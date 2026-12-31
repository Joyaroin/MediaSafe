"use client";

import { AnimatePresence } from "motion/react";

import {
  isEpisodeEntry,
  isPendingEntry,
  type TonightShow,
  type UpNextPendingEntry,
} from "@/db/access";
import { ROW_LIST } from "./up-next-card-styles";
import { UpNextEpisodeRow, UpNextPendingRow } from "./up-next-episode-row";
import { useSectionOpen } from "./use-section-open";

/**
 * Tonight's **Keep watching** — issue #766, spec #722 §6: every title of it but the pick, in
 * the order `tonight-pick.ts` gives, titles still arriving first.
 *
 * ── A row leaving closes the list over it — issue #407 ───────────────────────────────
 *
 * An episode row leaves through `AnimatePresence` in `popLayout`: the leaving row is lifted
 * out of the flow where it stands and fades while the rows below take its place by their
 * own layout animation, on `smooth` — the row closing, without animating a height.
 */
export function TonightList({ entries }: { entries: readonly (TonightShow | UpNextPendingEntry)[] }) {
  const pending = entries.filter(isPendingEntry);
  const episodes = entries.filter(isEpisodeEntry);
  /* Its episode rows only: they alone close through `AnimatePresence`, and an arriving row goes at
     once. */
  const section = useSectionOpen(episodes.length);

  if (!section.open && pending.length === 0) return null;

  return (
    <section aria-labelledby="tonight-list-title" className="px-gutter pt-5 lg:px-0">
      {/* `tabIndex`, so focus can be put on it when *Been a while* goes; in no tab order. */}
      <h2
        id="tonight-list-title"
        tabIndex={-1}
        className="bill-title flex min-h-11 items-center text-bill-lg text-text"
      >
        Keep watching
      </h2>
      <ul className={`relative ${ROW_LIST}`}>
        {pending.map((entry, index) => (
          <UpNextPendingRow key={entry.libraryEntryId} entry={entry} aboveFold={index < FIRST_PAINT} />
        ))}
        {/* `initial={false}`: rows on the first paint arrive with the list's own stagger,
            not a second entrance. */}
        <AnimatePresence initial={false} mode="popLayout" onExitComplete={section.closed}>
          {episodes.map((entry, index) => (
            <UpNextEpisodeRow
              key={entry.libraryEntryId}
              entry={entry}
              aboveFold={pending.length + index < FIRST_PAINT}
              service
            />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}

/** The first paint's rows load their posters at once. */
const FIRST_PAINT = 5;
