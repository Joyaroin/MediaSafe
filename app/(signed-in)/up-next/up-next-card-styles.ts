/**
 * The class strings Tonight's episode rows and pending rows share, and the loading screen's
 * rows, so the three are one height. Plain strings in a plain module, so a server component
 * can import them too.
 *
 * ── A row, at spec #722 §6's measure — issue #769 ────────────────────────────────────
 *
 * At least `92px` high: a `48px` poster with `10px` over and under it, and beside it the
 * title, the episode's line and the season's bar. It grows with the browser's font. A
 * hairline between rows.
 *
 * A row under `16rem` wide, which a phone's is with a large font, stacks *Undo* over the
 * tick while it holds, so the line beside them keeps room for its length. The control is
 * the row's one `div` child.
 *
 * `relative overflow-hidden` is the hold's: `watch-hold` washes the row itself and its
 * `::before` wash must not escape it. The hairline is a `border-b` in `hair`, the rule
 * between rows, not a frame — the last row has none.
 */
export const ROW =
  "@container relative flex min-h-[92px] items-center gap-3 overflow-hidden border-b border-hair py-2.5 last:border-b-0 @max-[16rem]:[&>div]:flex-col";

/** The list the rows sit in. */
export const ROW_LIST = "stagger-rise flex flex-col";

export const ROW_POSTER_WIDTH = 48;

export const ROW_POSTER = "w-[48px] shrink-0 [--poster-radius:var(--radius-1)]";

/** The title, the first of a row's three lines. */
export const ROW_NAME = "text-row font-semibold leading-tight";

/** The second: one line's height, so the title above doesn't move when another line rolls in.
 *  It is taller only where the length alone is wider than the row's words, and wraps. */
export const ROW_LINE = "mt-0.5 min-h-5";

/** The third: the season's bar, its count and the logo's place (`row-season-bar.tsx`). The
 *  logo's `22px` is kept with nothing in it, so a row is this high either way. */
export const ROW_PROGRESS = "mt-1 flex min-h-[22px] items-center gap-[8px] text-meta leading-5";
