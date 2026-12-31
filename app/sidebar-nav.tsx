"use client";

import Link from "next/link";

import { WHERE_YOU_ARE_ICON } from "./accent-meaning";
import { OVER_MARKER, SELECTED, SELECTED_MARKER, UNSELECTED } from "./selection";
import { DESTINATIONS } from "./destinations";
import { DESTINATION_ICONS } from "./nav-icons";
import { useTabMoves } from "./tab-moves";

/**
 * The sidebar's destinations, and the one thing about them that needs the browser —
 * issue #136, merged against issue #146 rather than after it. `sidebar.tsx` renders the
 * wordmark and the display name around this; this is only the part that has to know which
 * route the reader is on.
 *
 * ── Lists, arriving already built ────────────────────────────────────────────────────
 *
 * #146 shipped *Lists* onto the masthead's nav cells and the phone tab bar while this
 * sidebar did not exist yet, saying explicitly that whatever #132's eventual sidebar did
 * would inherit the destination rather than re-decide it. It is the fourth
 * item in `PRIMARY` for that reason — not a fresh design decision made here, but the one
 * #146 already made, carried into the nav that finally exists to carry it.
 *
 * ── The current item ─────────────────────────────────────────────────────────────────
 *
 * Spec #638 (#642): the current destination is filled with `sunk`, its label in `text`
 * (`app/selection.ts`), and its icon is coral — *where you are* (`app/accent-meaning.ts`).
 *
 * Both bars use the shown destination from `tab-moves.tsx`.
 *
 * ── The fifth row here, and the sixth destination overall ────────────────────────────
 *
 * **Issue #227 added it, as Stats.** It was added rather than swapped in — the whole
 * difference between this column and the phone's row. `tab-bar.tsx` had a budget of four
 * and had to retire Lists to make room; a column has no such budget, and
 * constraint 6 licenses *two genuinely different layouts, not one that stretches*, so the
 * desktop kept Lists and Stats both. A sidebar that dropped Lists to mirror the phone
 * would have been copying a constraint it does not have.
 *
 * **Issue #249 repoints it at You**, because `/stats` is deleted rather than moved. The
 * row itself does not move and Lists is still the fourth: what changed is the destination
 * behind the fifth, so a reader who reaches for the fourth row of this column has been
 * reaching for it since #136 and still finds Lists there. The desktop keeps six
 * destinations, exactly as it did the day before.
 *
 * **None of that asymmetry survives.** The UI overhaul put both navigations on the one
 * list in `destinations.ts`, Lists moved inside Library, and Charcoal (issue #399) made
 * that list five: Tonight, Coming up, Search, Library, You — the same five, in the same
 * order, here and on the phone.
 */
const PRIMARY = DESTINATIONS.map(({ href, label }) => ({
  href,
  label,
  Icon: DESTINATION_ICONS[href],
}));


/* `44px` high, a `20px` icon and a `15px` label. The current item's fill is
   `<CurrentMarker />`, which jumps to the new destination (spec #638, section 7). */
const ITEM =
  "relative flex h-11 items-center gap-3 rounded-[var(--radius-4)] px-3 text-note focus-visible:z-[3]";
const CURRENT = `${ITEM} ${SELECTED}`;
const NOT_CURRENT = `${ITEM} ${UNSELECTED}`;

function CurrentMarker() {
  return (
    <span
      data-selection-fill=""
      className={`${SELECTED_MARKER} rounded-[var(--radius-4)]`}
    />
  );
}

export function SidebarNav() {
  const { isShown, navigate } = useTabMoves();

  return (
    <>
      <nav aria-label="Primary" className="isolate flex flex-col gap-1 px-2 py-2">
        {PRIMARY.map(({ href, label, Icon }) => {
          const current = isShown(href);

          return (
            <Link
              key={href}
              href={href}
              prefetch={true}
              onNavigate={(event) => navigate(href, event)}
              aria-current={current ? "page" : undefined}
              className={current ? CURRENT : NOT_CURRENT}
            >
              {current ? <CurrentMarker /> : null}
              {/* Where a finished row's poster lands (`poster-flight.ts`, issue #407). */}
              <span data-nav-icon={href} className={`${OVER_MARKER} flex shrink-0`}>
                <Icon className={`h-5 w-5 ${current ? WHERE_YOU_ARE_ICON : ""}`} />
              </span>
              <span className={OVER_MARKER}>{label}</span>
            </Link>
          );
        })}
      </nav>

    </>
  );
}
