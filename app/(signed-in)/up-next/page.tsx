import { headers } from "next/headers";

import {
  cachedLibrarySections,
  cachedNotStartedShows,
  cachedUpcomingEpisodes,
  cachedUpcomingFilms,
  cachedUpNextRails,
  cachedWatchlistFilms,
} from "@/cache/tags";
import { requireTimezone, requireUserId } from "@/lib/session";
import { TonightComingUp } from "./tonight-coming-up";
import { readPutAway } from "./put-away-cookie";
import { NOT_STARTED_POOL_SIZE } from "./not-started";
import { headingDate } from "./up-next-heading";
import { readerDay, tonightDates } from "./upcoming-grouping";
import { UpNextWatching } from "./up-next-rails";
import { HoldOver } from "./hold-over";
import { WhereToWatchVisit } from "./where-to-watch";
import { NavTransition } from "../nav-transition";

/**
 * Tonight — the screen the app opens on, at `/up-next`. One surface on every screen size
 * (`tonight-surface.tsx`): the pick, then *Keep watching*, *Been a while* and *Start something
 * new*, then *Coming up*, the next dates, which from `xl:` is a column beside the rest.
 *
 * ── What it reads ────────────────────────────────────────────────────────────────────
 *
 * - `cachedUpNextRails`: the shows being watched, in two groups, and titles still arriving.
 * - `cachedWatchlistFilms`: the films to watch.
 * - `cachedNotStartedShows` (#540): `NOT_STARTED_POOL_SIZE` shows (#765). The pick is chosen
 *   from all of them when nothing is being watched, and the shelf takes its shows from them.
 * - `cachedUpcomingEpisodes` and `cachedUpcomingFilms`: the same cached reads `/coming-up`
 *   makes, for *Coming up*.
 * - The reader's timezone, to know which day *today* is.
 *
 * The five cached reads are keyed by this account and tagged `up-next` (`cache/tags.ts`), and
 * every write that can change what they answer busts that tag inside its own action.
 *
 * Every read here is unguarded, and still is through the cache: `unstable_cache` stores a
 * resolved value only, so a failure throws into `error.tsx`, which draws the read-failure
 * treatment with a reference id under this page's own heading. **This is the surface
 * `AGENTS.md`'s rule bites hardest on**: *nothing queued for tonight* is a plausible lie, and
 * a list that is absent because the database is down would read as a life well managed.
 *
 * ── One empty state, and an empty list is not it ─────────────────────────────────────
 *
 * An empty list is absent — no heading over nothing. **Nothing to watch or start at all** is
 * a different fact, answered by `up-next-rails.tsx`, the component holding those reads;
 * `up-next-nothing.tsx` is the sentence. It is reachable only from reads that succeeded.
 */
export const dynamic = "force-dynamic";

export default async function UpNextPage() {
  const userId = await requireUserId();

  /**
   * Concurrent, not sequential: neither takes any part of the other's result, and awaiting
   * them in turn would put an extra round trip to Neon in front of the first byte.
   * `Promise.all` rejects on the first rejection, which is what this page's error
   * discipline asks for — either failing throws into `error.tsx`. Nothing here catches.
   */
  const [rails, films, notStarted, upcoming, upcomingFilms, zone, requestHeaders] = await Promise.all([
    cachedUpNextRails(userId),
    cachedWatchlistFilms(userId),
    cachedNotStartedShows(userId, NOT_STARTED_POOL_SIZE),
    cachedUpcomingEpisodes(userId),
    cachedUpcomingFilms(userId),
    requireTimezone(),
    headers(),
  ]);

  /**
   * Whether the library holds no title at all — the empty state's *Bring your library in*
   * (#556). A function, not a read made here: it runs only if the empty state renders. The
   * sections' counts cover every entry (each state is in one section), and a failed read
   * throws into `error.tsx` rather than answering *empty*.
   */
  const readLibraryIsEmpty = async () =>
    (await cachedLibrarySections(userId)).every((section) => section.count === 0);

  /* Awaited here rather than rendered as a component. A component under `HoldOver` is first
     drawn when a hold lets go, and the empty screen's own read is then still on the way if the
     write was slow: the route would fall back to its loading screen, over the card being
     tossed (#648). */
  const now = new Date();
  const today = readerDay(zone, now);
  const dates = tonightDates(upcoming, upcomingFilms, today);
  const watching = await UpNextWatching({
    date: headingDate(today),
    rails,
    films,
    notStarted,
    comingUp: dates.length === 0 ? null : <TonightComingUp rows={dates} />,
    readLibraryIsEmpty,
    initialPutAway: readPutAway(requestHeaders.get("cookie"), now),
  });

  return (
    <NavTransition>
      <main className="flex w-full flex-1 flex-col">
        {/* One structure, drawn once, on every screen size. It used to be drawn twice — a
            phone copy and a desktop copy, one hidden by CSS — which mounted every card
            twice: two marks stores' worth of subscriptions, and two `ViewTransition`s per
            poster sharing a name, which breaks the poster morph on both. The `h1` is drawn
            inside it, above the pick's card. */}
        <div data-toss-stage="" className="relative w-full lg:max-w-6xl">
          {/* Tonight opened, for where to watch: outside `HoldOver`, so a hold never
              touches it. */}
          <WhereToWatchVisit reader={userId} />
          <HoldOver>{watching}</HoldOver>
        </div>
      </main>
    </NavTransition>
  );
}
