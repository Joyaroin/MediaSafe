"use client";

import { CheckmarkIcon } from "./checkmark-icon";
import { ChipButton } from "./chip";
import { seasonHeading } from "./season-grouping";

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
 *
 * ── `-mx-6 px-6`, not the Library filter bar's old `-mx-gutter px-gutter` (gone with its chips, #552) ────────────────
 *
 * Both bleed a scrolling row to the edges of whatever pads their own surface, but the two
 * surfaces pad differently — `programme-note-content.tsx` wraps this in `px-6`, the
 * Library heading bar in `px-gutter` — and Tailwind's own JIT scanner needs the literal
 * class string in source to keep it in the build, which rules out deriving one bleed from
 * the other at runtime with a shared, parameterised class name.
 */
const SEASON_CHIP_ROW =
  "-mx-gutter -my-1 mt-3 flex items-center gap-2 overflow-x-auto px-gutter py-1 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

export function SeasonChips({
  seasons,
  finished,
  selected,
  onSelect,
  libraryEntryId,
}: {
  seasons: readonly number[];
  /** The seasons whose every episode is watched; their chips carry a tick. */
  finished: ReadonlySet<number>;
  selected: number;
  onSelect: (seasonNo: number) => void;
  /** Namespaces the travelling fill's `layoutId` (`chip.tsx`) to this title, so the
   *  desktop pane and a phone route open on a different show at the same time never
   *  share a shared-layout group. */
  libraryEntryId: string;
}) {
  return (
    <div
      className={SEASON_CHIP_ROW}
      role="group"
      aria-label="Choose a season"
    >
      {seasons.map((seasonNo) => (
        <ChipButton
          key={seasonNo}
          selected={seasonNo === selected}
          onClick={() => onSelect(seasonNo)}
          layoutId={`season-chip-selected-${libraryEntryId}`}
        >
          {seasonHeading(seasonNo)}
          {finished.has(seasonNo) ? (
            <>
              <CheckmarkIcon className="h-3 w-3" />
              <span className="sr-only">, watched</span>
            </>
          ) : null}
        </ChipButton>
      ))}
    </div>
  );
}
