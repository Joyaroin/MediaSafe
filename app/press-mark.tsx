/**
 * The mark and the name together, at the one size the type ramp gives the wordmark
 * (`text-bill-xs` — the type table: *the wordmark, the four compact phone deck
 * titles, and the phone hero's episode name*).
 *
 * Two surfaces carry it, and only one of them has a masthead: the signed-in shell, and the
 * sign-in route, which has none because the masthead's only control is a Settings entrance
 * leading somewhere a signed-out reader cannot go (reserve no space, no
 * placeholder destinations). Written once so those two cannot drift into two wordmarks.
 *
 * The mark's size is the caller's, because the masthead sets it smaller than the sign-in
 * page does — and since the linen redesign the name's register is the caller's too, for
 * the same reason and no more: turn 9 sets the phone masthead's wordmark in the label
 * register, and it did not redraw the sign-in surface, which keeps the bill's own cut.
 * Defaulted rather than required so that the caller turn 9 never touched did not have to
 * be edited to stay exactly as it was.
 */
export function Wordmark({
  markClassName,
  nameClassName = "text-bill-xs font-semibold leading-none",
}: {
  markClassName: string;
  /** The name's type register. Defaults to Instrument Sans 600 — never the serif, which
   *  is for titles (handoff §4, issue #396). */
  nameClassName?: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <PressMark className={`${markClassName} shrink-0`} />
      <span className={nameClassName}>MediaSafe</span>
    </div>
  );
}

/**
 * The press mark: the safe dial (spec #638, section 6), coral on a near-black tile.
 *
 * The same shapes as `app/icon.svg`, written out a second time because the favicon is a
 * standalone document and this is drawn inside a page. `app/apple-icon.tsx` draws this
 * component into the touch icon, with `corner={0}`. The colours are fixed hex values, not
 * tokens, so the mark is the same in dark and light. `tests/manifest.test.ts` holds both
 * copies to one drawing.
 *
 * `aria-hidden` because the wordmark beside it says *MediaSafe* in text. A mark that
 * announced itself as well would have every screen reader read the name twice.
 */
export function PressMark({
  className,
  size,
  corner = 7.5,
}: {
  className?: string;
  /** Width and height in pixels, for the touch icon. A page sizes it by `className`. */
  size?: number;
  /** The tile's corner radius, on the drawing's 32 grid. */
  corner?: number;
}) {
  return (
    <svg viewBox="0 0 32 32" width={size} height={size} className={className} aria-hidden="true">
      <rect width="32" height="32" rx={corner} fill="#090909" />
      <g stroke="#ff978f" strokeWidth="3.2" strokeLinecap="round" fill="none">
        <circle cx="16" cy="16" r="8.8" />
        <path d="M16 7.2V3.8M23.6 20.4l3 1.7M8.4 20.4l-3 1.7" />
      </g>
      <path d="M13.3 11.6v8.8l7.2-4.4z" fill="#ff978f" />
    </svg>
  );
}
