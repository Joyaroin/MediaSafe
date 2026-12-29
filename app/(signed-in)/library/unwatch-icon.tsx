/**
 * Two crossed bars: *this takes something away*. It is the mark of a destructive menu item —
 * *Unwatch* (issue #315), *Remove from library* and *Delete list* — and its callers colour it
 * with `fill-danger`, so the words beside it stay `text` (spec #638, section 3).
 *
 * On *Unwatch* it is also the second signal issue #315 exists to add: `Undo` and `Unwatch`
 * used to differ by one word only.
 *
 * It carries no title and no label of its own — the control that holds it already says what
 * it does, so a screen reader is told the same thing twice at most, never instead of once.
 */
export function UnwatchIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor">
      <rect x="2" y="10.5" width="20" height="3" transform="rotate(45 12 12)" />
      <rect x="2" y="10.5" width="20" height="3" transform="rotate(-45 12 12)" />
    </svg>
  );
}
