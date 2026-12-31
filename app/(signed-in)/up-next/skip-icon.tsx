/**
 * *Not tonight*, drawn: on to the next one. A play mark with a rule after it, stroked like the
 * tick beside it (`library/checkmark-icon.tsx`). It has no label of its own: the button's words
 * say what it does.
 */
export function SkipIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 5.5v13l9-6.5zM18.5 5.5v13" />
    </svg>
  );
}
