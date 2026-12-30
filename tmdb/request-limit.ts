/**
 * How long any one TMDB request may take before it is a failure.
 *
 * Vercel Hobby allows a function 300 seconds, which is the wrong bound for a person
 * watching a search field. A request that has not answered in eight seconds has failed as
 * far as this screen is concerned, and the screen has a state that says so.
 *
 * In a module of its own, with no imports, because `tmdb/catalogue.ts` is server-only and
 * the browser's limit on a *Try again* is worked out from this one (`retry-answer.ts`).
 */
export const TMDB_REQUEST_TIMEOUT_MS = 8_000;
