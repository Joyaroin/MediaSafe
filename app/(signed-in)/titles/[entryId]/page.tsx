import { NavTransition } from "../../nav-transition";
import { TitleDetailBody } from "./title-detail-body";

/**
 * Title detail — a route you push and pop (issue #58). A route rather than a pane because
 * back should do what back does, and only a real route gives it a history entry to pop.
 *
 * ── A page read, not a Server Action ──────────────────────────────────────────────────
 *
 * `title-detail-body.tsx` calls `cachedTitleDetail` directly and unguarded, so a failure
 * throws into `error.tsx` below — the same shape `app/(signed-in)/library/page.tsx` uses for the grid.
 *
 * ── Cached since #226 ─────────────────────────────────────────────────────────────────
 *
 * `cache/tags.ts` wraps the mirrored read, keyed by this account and tagged `title-detail`.
 * Every write that changes a title's state, rating or watched episodes busts the tag inside
 * its own action.
 *
 * The **day is in the key**, unlike the lists: an episode's `released` flag is read off
 * `air_date <= current_date`, so the season grid grows at midnight with no write behind it
 * (`cache/tags.ts`'s `serverDay`).
 *
 * ── The three live facts stream in behind this render, not after it mounts (issue #218) ──
 *
 * The three streamed slots (`live-title-facts-streamed.tsx`) are Server Components built
 * right here and handed to `TitleDetailView` as already-rendered nodes — this page never
 * awaits them, so the mirrored read above is all that gates this page's own shell. Each of
 * the three live reads runs inside its own `Suspense`, streamed in independently once
 * `getTitleDetail` above has already resolved.
 */
/**
 * ── Wrapped, so that it fades — issue #293 ──────────────────────────────────────────
 *
 * A title is given no transition type, so it never slides (`app/screen-change.ts`). The
 * wrapper is in the page rather than the layout, for the reason `nav-transition.tsx` gives.
 */
export const dynamic = "force-dynamic";

export default async function TitleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ entryId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { entryId } = await params;
  // `?from=search` is Search's "Pick an episode" arrival (#553) and the only value that
  // means anything: any other value, or none, is the page as it always was.
  const { from } = await searchParams;

  return (
    <NavTransition>
      <main className="flex w-full flex-1 flex-col">
        <TitleDetailBody entryId={entryId} fromSearch={from === "search"} />
      </main>
    </NavTransition>
  );
}
