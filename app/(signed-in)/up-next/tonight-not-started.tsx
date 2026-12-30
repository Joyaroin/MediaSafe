"use client";

import { AnimatePresence } from "motion/react";
import Link from "next/link";

import type { UpNextEntry } from "@/db/access";
import { sectionHref } from "@/app/(signed-in)/library/library-section";
import { UpNextNotStartedRow } from "./tonight-not-started-row";
import { ROW_LIST } from "./up-next-card-styles";
import { useSectionOpen } from "./use-section-open";

/**
 * Tonight's **Not started** group — issue #551: up to three shows in the library with no
 * watches that have an aired episode to start from (the earliest aired one, #603), under the
 * other lists. The pick is never in it (`tonight-screen.ts`), and #767's shelf takes its
 * place. Its "See all" opens Library's Not started grid (#552).
 *
 * Each row says where the show starts and carries the usual mark ring. A marked row holds,
 * and when every hold is over the show leads *Keep watching* and leaves this group.
 */
export function TonightNotStarted({ entries }: { entries: readonly UpNextEntry[] }) {
  const section = useSectionOpen(entries.length);

  if (!section.open) return null;

  return (
    <section aria-labelledby="tonight-not-started-title" className="px-gutter pt-5 lg:px-0">
      <div className="-mr-3 flex min-h-11 items-center justify-between gap-3">
        <h2 id="tonight-not-started-title" className="bill-title text-bill-lg text-text">
          Not started
        </h2>
        <Link
          href={sectionHref({ kind: "show", slug: "not-started" })}
          className="flex min-h-11 items-center px-3 text-item font-medium text-text hover:text-dim"
        >
          See all
        </Link>
      </div>
      <ul className={`relative ${ROW_LIST}`}>
        <AnimatePresence initial={false} mode="popLayout" onExitComplete={section.closed}>
          {entries.map((entry, index) => (
            <UpNextNotStartedRow key={entry.libraryEntryId} entry={entry} aboveFold={index < 3} />
          ))}
        </AnimatePresence>
      </ul>
    </section>
  );
}
