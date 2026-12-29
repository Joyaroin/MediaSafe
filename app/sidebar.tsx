import { currentDisplayName } from "@/lib/session";
import { DisplayNameCell } from "./display-name-cell";
import { SidebarNav } from "./sidebar-nav";
import { Wordmark } from "./press-mark";

/**
 * The desktop sidebar — issue #136, merged against issue #146 rather than after it, and
 * replacing the masthead's nav cells (three by the time #146 landed *Lists* on them) and
 * its Settings entrance with one always-visible rail.
 * `.impeccable/mocks/catalogue-wall.html`'s `.side` is the approved mock this is built
 * from: wordmark at the top, its three destinations, a rule, Settings, and the display
 * name pinned to the foot — the mock predates #146, so *Lists* is a fourth item in
 * `sidebar-nav.tsx`'s own `PRIMARY` array rather than in the mock, at the same measures.
 *
 * `196px` (`w-[196px]`) is the mock's own measure, taken rather than re-derived. #136 called it
 * a placeholder
 * width, on the grounds that the desktop Up next page it lands on was *"wide, until the rails
 * land"*; the rails landed in #137 and the measure held, so it is the mock's number and not
 * a placeholder any more. What it leaves room for is a rails column and a `420px` programme
 * note beside it (`up-next/page.tsx`).
 *
 * ── `lg:sticky lg:top-0 lg:h-screen` ──────────────────────────────────────────────────
 *
 * *Visible at all times on desktop* is the acceptance criterion. The page has no scroll
 * container of its own — `(signed-in)/layout.tsx` scrolls at the document level, the same
 * way it always has — so pinning this to the viewport rather than to the document is a
 * sticky element at `top: 0` spanning the full viewport height, the same device
 * `programme-note.tsx`'s pane already uses for its own right-hand rail.
 *
 * ── Frosted, and why that costs nothing extra here ───────────────────────────────────
 *
 * The `frosted` utility, read rather than spelled out. This rail used to carry
 * `bg-ground/95 backdrop-blur-[2px]` by hand while the phone's chrome carried turn 9's
 * heavier `78%`/`22px` under the same name — which is precisely the drift issue #136's
 * Glass section forbids, because frosting is a performance rule and not a taste one: a
 * backdrop filter repaints everything behind it, at its own radius, every frame it is
 * composited over moving content. The utility is now the single radius, and every piece
 * of frosted chrome in the build — this rail, the phone masthead, the phone tab bar —
 * pays the same small cost by construction rather than by everyone remembering to.
 *
 * Hidden below `lg` — the phone reaches the same five destinations through `tab-bar.tsx`,
 * from the one list in `destinations.ts`, and *Settings* through You.
 */
export async function Sidebar() {
  const displayName = await currentDisplayName();

  return (
    // `viewTransitionName` takes the sidebar out of the `root` snapshot, so it holds still
    // through a screen change as the phone bar does (issue #651, `app/globals.css`).
    <aside
      className="frosted hidden w-[196px] shrink-0 flex-col border-r border-hair lg:sticky lg:top-0 lg:flex lg:h-screen"
      style={{ viewTransitionName: "sidebar" }}
    >
      <div className="border-b border-hair px-4 py-4">
        <Wordmark markClassName="h-5 w-5" />
      </div>

      <SidebarNav />

      {/* Pinned to the foot with `mt-auto`, the rail's own equivalent of the masthead's
          trailing cell. Inert — a `span`, not a `Link` or a `button`. The Phone
          register states the rule this rail is held to as well: *never an avatar, and
          never an entrance.* `truncate` is the guard against the acceptance criterion
          that a name at the full 24 characters must not stretch or wrap this rail — the
          rail's own fixed `196px` width already bounds it without a second `max-w-*`.

          The name goes through `DisplayNameCell` for the reason `display-name.ts` states at
          length (issue #179): this rail is in the layout, the client Router Cache keeps
          layouts across navigations, and a name saved in Settings therefore has no route
          back here without re-rendering the whole page. */}
      {displayName === null ? null : (
        <div className="mt-auto min-w-0 border-t border-hair px-4 py-4">
          <span className="code-line block truncate text-dim">
            <DisplayNameCell name={displayName} />
          </span>
        </div>
      )}
    </aside>
  );
}
