import { readWhereToWatch } from "@/app/(signed-in)/library/live-facts";
import { cachedLibraryEntryIdForTitle } from "@/cache/tags";
import { currentUserId } from "@/lib/session";
import type { WatchProvider } from "@/tmdb/live-facts";
import type { CatalogueKey } from "@/tmdb/mirror";

/**
 * Where to watch one title in the reader's library — issue #780.
 * `GET /api/where-to-watch/<film|show>/<tmdbId>`.
 *
 * A route rather than a Server Action or part of a page's render: Next sends actions one
 * after another, so a slow answer would hold up a mark, and a render would ask all over
 * again after every mark while TMDB is down.
 *
 * ── The answers ──────────────────────────────────────────────────────────────────────
 *
 * - 200 and a `TitleWhereToWatch`.
 * - 401 with no body: no session, or one that has ended. A request with no session cookie at
 *   all never gets here: `proxy.ts` redirects it to sign-in.
 * - 404 with no body: a kind or an id that isn't one, or a title that isn't in this reader's
 *   library. It doesn't say which.
 * - 500 with no body: a read failed. **Never an empty list of services.** A TMDB read's
 *   failure is reported as the title page's is (`readWhereToWatch`); a session or library
 *   read's is thrown, and Next answers and reports that one.
 *
 * Each is checked in that order, so TMDB is asked only for a title the reader holds.
 */

/** What the 200 holds: what draws each service, and whether it can be rented or bought. */
export interface TitleWhereToWatch {
  readonly services: readonly Pick<WatchProvider, "name" | "logoPath">[];
  readonly rentOrBuy: boolean;
}

/**
 * What keeps the browser and Cloudflare from storing an answer, on every one this file
 * returns. The 500 Next writes for a thrown read has no `Cache-Control`.
 */
const HEADERS = { "Cache-Control": "private, no-store" };

const bare = (status: number) => new Response(null, { status, headers: HEADERS });

/** The largest a `title.tmdb_id` can be: Postgres refuses to compare the column with more. */
const LARGEST_ID = 2_147_483_647;

/**
 * The title the path names, or `null`. Stricter than `catalogueKeyFrom`, which reads
 * through `Number` and so takes ` 12 ` and `1e3` for ids.
 */
function titleKeyFrom(kind: string, tmdbId: string): CatalogueKey | null {
  if (kind !== "film" && kind !== "show") return null;
  if (!/^[1-9][0-9]{0,9}$/.test(tmdbId)) return null;

  const id = Number(tmdbId);
  return id > LARGEST_ID ? null : { kind, tmdbId: id };
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ kind: string; tmdbId: string }> },
): Promise<Response> {
  const userId = await currentUserId();
  if (userId === null) return bare(401);

  const params = await context.params;
  const key = titleKeyFrom(params.kind, params.tmdbId);
  if (key === null) return bare(404);

  const { kind, tmdbId } = key;
  if ((await cachedLibraryEntryIdForTitle(userId, kind, tmdbId)) === null) return bare(404);

  const read = await readWhereToWatch(userId, kind, tmdbId);
  if (!read.ok) return bare(500);

  const answer: TitleWhereToWatch = {
    services: read.value.services.map(({ name, logoPath }) => ({ name, logoPath })),
    rentOrBuy: read.value.rentOrBuy,
  };
  return Response.json(answer, { headers: HEADERS });
}
