/**
 * *Picked is a fill* — spec #638, section 5 (#642). A segment (`app/segmented.tsx`) and the
 * sidebar's current destination are filled with `sunk`, the label in `text` at weight 600; a
 * chip (`library/chip.tsx`, `search/where-up-to.tsx`) is filled with `text` and its words are
 * `ground`. Unpicked is the label in `dim` at weight 500, brightening under a pointer.
 *
 * One set of strings for every selection in the app, so selection cannot look one way in the
 * Library and another in Settings. Selection is never colour alone: it is the fill plus the
 * weight, and every caller also sets `aria-pressed`, `aria-checked` or `aria-current`.
 *
 * The fill is its own element (`SELECTED_MARKER`, `SELECTED_CHIP_MARKER`) rather than the
 * option's background, so that it can travel between options under a `layoutId`. The label
 * sits over it (`OVER_MARKER`), the fill's own stacking level being below it, so a fill on its
 * way past another option runs under that option's words. The caller gives the fill its
 * radius, because it takes the shape of what it marks.
 *
 * A picked poster is none of these: it keeps an outline, because a fill would hide the
 * artwork (`library/use-hold-to-select.ts`).
 */
const COLOUR_CHANGE = "transition-colors duration-[var(--dur-fast)]";

export const SELECTED = `font-semibold text-text ${COLOUR_CHANGE}`;

export const UNSELECTED = `font-medium text-dim ${COLOUR_CHANGE} hover:text-text`;

export const SELECTED_CHIP = `font-semibold text-ground ${COLOUR_CHANGE}`;

export const SELECTED_MARKER = "pointer-events-none absolute inset-0 z-[1] bg-sunk";

export const SELECTED_CHIP_MARKER = "pointer-events-none absolute inset-0 z-[1] bg-text";

/** The words and icons of an option, drawn over a fill. */
export const OVER_MARKER = "relative z-[2]";
