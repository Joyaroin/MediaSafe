import Link from "next/link";

import type { TimelineRow } from "./upcoming-grouping";
import { ComingUpRow } from "./upcoming-row";

/** Tonight's two columns from `xl:`, the dates in the second (spec #722 §1). The column is kept
 *  with no dates in it, so dates that arrive move nothing beside them. */
export const BESIDE_DATES =
  "xl:grid xl:grid-cols-[minmax(0,1fr)_380px] xl:items-start xl:gap-x-10";

/**
 * *Coming up* on Tonight (spec #722 §1 and §10, #776): the rows `tonightDates` gives, drawn as
 * the Coming up screen draws them, and *All dates* to that screen. No rows is no heading.
 */
export function TonightComingUp({ rows }: { rows: readonly TimelineRow[] }) {
  if (rows.length === 0) return null;

  return (
    <section aria-labelledby="tonight-coming-up-title" className="px-gutter pt-5 lg:px-0 xl:pt-0">
      <div className="-mr-3 flex min-h-11 items-center justify-between gap-3">
        <h2 id="tonight-coming-up-title" className="bill-title text-bill-lg text-text">
          Coming up
        </h2>
        <Link
          href="/coming-up"
          className="flex min-h-11 items-center px-3 text-item font-medium text-text hover:text-dim"
        >
          All dates
        </Link>
      </div>
      <ul className="stagger-rise">
        {rows.map((row) => (
          <ComingUpRow key={row.key} row={row} />
        ))}
      </ul>
    </section>
  );
}
