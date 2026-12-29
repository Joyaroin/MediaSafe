/**
 * The `view-transition-name` of a title's poster: `rail-poster-{id}`. The title's loading
 * screen (`titles/[entryId]/pending-poster.tsx`) and its loaded page
 * (`titles/[entryId]/title-detail-view.tsx`) both mint it here, so the two pair. A pressed
 * poster that grows into the title's does it as a copy instead (`app/poster-flight.ts`).
 */
export function railPosterTransitionName(libraryEntryId: string): string {
  return `rail-poster-${libraryEntryId}`;
}
