"use client";

import { useLayoutEffect, useRef } from "react";

import { ChipButton } from "./chip";
import { seasonHeading } from "./season-grouping";
import { seasonCountWords, type SeasonCount } from "./title-page";

/**
 * The season selector — issue #224. `chip.tsx`'s register exactly, chosen over a
 * treatment of its own for the reason the spec (issue #215) gives: "a second selector
 * vocabulary on an adjacent surface is what the design system's one-register rule exists
 * to prevent." That is the spec's own reasoning, quoted — no rule is documented
 * under that name (`chip.tsx`'s own docblock says so too, at the point it's first cited).
 *
 * `groupBySeason` already places season 0 after every real season, and `seasons` here is
 * that same order handed straight through — `SeasonList` is the one caller, and it is
 * also the one place that owns the live episode list this is grouped from, so there is no
 * second place a specials-last rule could drift from the row that renders it.
 *
 * `py-1 -my-1` (and `mt-3` for the `mt-4` it was) is room for a chip's focus ring, which a
 * sideways scroller would otherwise clip, and it moves nothing.
 */
const SEASON_CHIP_ROW =
  "-mx-gutter -my-1 mt-3 flex items-center gap-2 overflow-x-auto px-gutter py-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

export function SeasonChips({
  seasons,
  counts,
  selected,
  onSelect,
  libraryEntryId,
}: {
  seasons: readonly number[];
  /** How far you are in each, printed on its button. */
  counts: ReadonlyMap<number, SeasonCount>;
  selected: number;
  onSelect: (seasonNo: number) => void;
  /** Namespaces the travelling fill's `layoutId` (`chip.tsx`) to this title, so the
   *  desktop pane and a phone route open on a different show at the same time never
   *  share a shared-layout group. */
  libraryEntryId: string;
}) {
  const row = useRef<HTMLDivElement>(null);

  /* With many seasons the picked one can be off the side when the page opens. The row alone
     moves: `scrollIntoView` would scroll the page too. */
  useLayoutEffect(() => {
    const view = row.current!.getBoundingClientRect();
    const picked = row.current!.querySelector('[aria-pressed="true"]')!.getBoundingClientRect();
    if (picked.left >= view.left && picked.right <= view.right) return;
    row.current!.scrollLeft += picked.left + picked.width / 2 - (view.left + view.width / 2);
  }, []);

  return (
    <div
      ref={row}
      className={SEASON_CHIP_ROW}
      role="group"
      aria-label="Choose a season"
    >
      {seasons.map((seasonNo) => {
        const words = seasonCountWords(counts.get(seasonNo)!);
        return (
          <ChipButton
            key={seasonNo}
            selected={seasonNo === selected}
            onClick={() => onSelect(seasonNo)}
            layoutId={`season-chip-selected-${libraryEntryId}`}
          >
            {seasonHeading(seasonNo)}
            {words === null ? null : (
              <>
                <span
                  aria-hidden="true"
                  className={`font-normal${seasonNo === selected ? " opacity-70" : ""}`}
                  data-numeric
                >
                  {words.shown}
                </span>
                <span className="sr-only">, {words.spoken}</span>
              </>
            )}
          </ChipButton>
        );
      })}
    </div>
  );
}
