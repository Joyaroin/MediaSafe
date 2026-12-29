/**
 * The warning sign every error carries, in `danger` (spec #638, section 3). The words beside
 * it say what happened, so it is hidden from screen readers.
 *
 * `stroke-danger` and not a text colour: **no text is set in `danger`**
 * (`tests/danger-sweep.test.ts`).
 */
export function WarningSign({ className = "mt-0.5 h-5 w-5" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      data-warning-sign=""
      className={`shrink-0 stroke-danger ${className}`}
      fill="none"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3.5 22 20.5H2z" />
      <path d="M12 10v4.5M12 17.6v.1" />
    </svg>
  );
}
