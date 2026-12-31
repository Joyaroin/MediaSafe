"use client";

import { AnimatePresence } from "motion/react";

import { Chevron } from "@/app/(signed-in)/library/library-sections";
import type { TonightShow } from "@/db/access";
import { useFocusHandedOn } from "./kept-focus";
import { ROW_LIST } from "./up-next-card-styles";
import { UpNextEpisodeRow } from "./up-next-episode-row";
import { useSectionOpen } from "./use-section-open";

/**
 * Tonight's **Been a while** — issue #766, spec #722 §6: the watching shows past the twelve
 * most recently watched, under a heading with their count, which opens and closes the list
 * (#778). It is the disclosure of Library's *Dropped*, but remembered (`useBeenAWhileOpen`).
 *
 * ── Closed, it draws no rows ─────────────────────────────────────────────────────────
 *
 * So they load no posters and take no focus. A row ends its own hold, so the holds of the
 * rows it folds are ended for them (`endHolds`).
 */
export function TonightBeenAWhile({
  entries,
  above,
  open,
  onToggle,
}: {
  entries: readonly TonightShow[];
  /** Rows listed over these, for which posters load at once. */
  above: number;
  open: boolean;
  onToggle: () => void;
}) {
  const section = useSectionOpen(entries.length, !open);
  /* With the last row the whole part goes, and keyboard focus that was in it moves up. */
  const focus = useFocusHandedOn(
    !section.open,
    () =>
      document.getElementById("tonight-list-title") ??
      document.querySelector<HTMLElement>("main h1"),
  );

  if (!section.open) return null;

  return (
    <section
      aria-labelledby="tonight-been-a-while-title"
      className="px-gutter pt-5 lg:px-0"
      {...focus}
    >
      <h2 id="tonight-been-a-while-title">
        <button
          type="button"
          aria-expanded={open}
          aria-controls="tonight-been-a-while-rows"
          onClick={onToggle}
          className="flex min-h-11 w-full items-center gap-2 text-left"
        >
          <Chevron
            className={`h-4 w-4 shrink-0 text-dim transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`}
          />
          <span className="bill-title text-bill-lg text-text">Been a while</span>{" "}
          {/* No count rather than a 0 while the last row closes. */}
          {entries.length === 0 ? null : (
            <span className="text-meta text-dim" data-numeric>
              {entries.length}
            </span>
          )}
        </button>
      </h2>
      <div id="tonight-been-a-while-rows">
        {open ? (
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
        ) : null}
      </div>
    </section>
  );
}
