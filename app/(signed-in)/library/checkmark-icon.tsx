/**
 * *Mark this episode watched*, drawn — issue #217. A single tick.
 *
 * One round stroke in `currentColor`, so it can be drawn: `pathLength={1}` makes it one unit
 * long at any size (`app/globals.css`'s `tick-draw`). There is no icon set, and the press
 * mark is a drawing of its own: the safe dial (`app/press-mark.tsx`).
 *
 * It carries no title and no label of its own — the button that holds it is what is
 * labelled (`MarkWatchedButton`'s own `aria-label`), so a screen reader is told what the
 * control *does* rather than what the picture is of.
 */
export function CheckmarkIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true">
      <path
        d="m5 12.5 4.5 4.5L19 7.5"
        pathLength={1}
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
