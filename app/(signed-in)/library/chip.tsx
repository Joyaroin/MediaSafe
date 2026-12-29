"use client";

import * as m from "motion/react-m";
import type { ReactNode } from "react";

import { snappy } from "@/app/motion";
import {
  OVER_MARKER,
  SELECTED_CHIP,
  SELECTED_CHIP_MARKER,
  UNSELECTED,
} from "@/app/selection";

/**
 * The chip — first built for the Library filter bar (whose chips went when Library became
 * sections, #552; the season selector still uses it) and pulled
 * out from under it for issue #224, whose spec (issue #215) requires the season selector
 * to reuse *the chip register the Library filter bar already uses*: "a second selector
 * vocabulary on an adjacent surface is what the design system's one-register rule exists
 * to prevent."
 *
 * ── The look, spec #638 (#642) ───────────────────────────────────────────────────────
 *
 * A `36px` pill. Unpicked it is `raised` with a `hair` line and its label `dim`; picked it is
 * filled with `text`, the label in `ground` at 600 (`app/selection.ts`).
 *
 * The pill draws `36px` inside a `44px` target, so it is two elements: the `<button>` is
 * the target, the face is a `<span>` inside it. That is also why this is a component now
 * rather than a class string — two callers each wrapping a face in a target is the drift
 * this file was extracted to stop. The keyboard's ring is drawn round the face, the thing a
 * reader sees, and not round the target (`CHIP_TARGET`, `CHIP_FACE`).
 *
 * The fill **travels**: one `layoutId` marker slides to the pressed chip on `snappy`, the
 * spring for a thing a finger just let go of. `layoutId` is the caller's own, so two chip rows
 * mounted at once never slide into each other.
 */
export const CHIP_FACE =
  "relative flex h-9 items-center gap-1.5 rounded-[var(--radius-full)] bg-raised px-3.5 text-item group-focus-visible/chip:outline-2 group-focus-visible/chip:outline-offset-3 group-focus-visible/chip:outline-text";

/** The unpicked face's line and words. */
export const CHIP_UNPICKED = `hair-line ${UNSELECTED}`;

/** The `44px` target around a face. It draws no ring of its own: the face does. */
export const CHIP_TARGET = "group/chip flex h-11 shrink-0 items-center focus-visible:outline-none";

export function ChipButton({
  selected,
  onClick,
  layoutId,
  children,
}: {
  readonly selected: boolean;
  readonly onClick: () => void;
  readonly layoutId: string;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onClick}
      className={CHIP_TARGET}
    >
      <span className={`${CHIP_FACE} ${selected ? SELECTED_CHIP : CHIP_UNPICKED}`}>
        {selected ? (
          <m.span
            data-selection-fill=""
            layoutId={layoutId}
            className={`${SELECTED_CHIP_MARKER} rounded-[var(--radius-full)]`}
            transition={snappy}
          />
        ) : null}
        <span className={`${OVER_MARKER} flex items-center gap-1.5`}>{children}</span>
      </span>
    </button>
  );
}
