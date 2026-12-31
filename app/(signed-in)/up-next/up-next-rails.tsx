import type { ReactNode } from "react";

import type { TonightFilm, TonightNotStartedShow, UpNextRails } from "@/db/access";
import type { PutAwayEntry } from "./put-away-cookie";
import { TonightSurface } from "./tonight-surface";
import { BESIDE_DATES } from "./tonight-coming-up";
import { TonightEmptied, TonightHeading } from "./tonight-arrivals";
import { UpNextNothing } from "./up-next-nothing";

/**
 * Tonight, on every screen size: the empty state, or the surface.
 *
 * ── One empty state here, and it is the server's answer ──────────────────────────────
 *
 * **No episode and no film at all** is a different fact from a list that has been marked
 * empty card by card, and the answer to it is here rather than on `page.tsx` because this
 * component is the one holding both reads. See `up-next-nothing.tsx` for the sentence.
 *
 * The check below is the **server's** answer, taken from the two reads, and it deliberately
 * does not re-ask the client-side question the list asks of the marks store. It counts
 * #272's pending titles as episodes, which they are about to be: a reader whose only title
 * is one still mirroring has a row on the list, not *nothing queued for tonight*, and that
 * sentence is the one thing this surface must never say by mistake. A library marked empty
 * between two loads keeps an absent list and no sentence until the next load: a stale empty
 * state rather than a wrong one, and the alternative is the phrase that must never stand in
 * for a failed read having a second author (`up-next-mark.ts` states this at length).
 *
 * Both branches are reachable only from reads that succeeded. A failure throws past this
 * into the route's `error.tsx`.
 */
export async function UpNextWatching({
  date,
  rails,
  films,
  notStarted,
  comingUp,
  readLibraryIsEmpty,
  initialPutAway,
}: {
  /** The reader's own day in words, under the heading. */
  date: string;
  rails: UpNextRails;
  films: readonly TonightFilm[];
  /** Tonight's Not started shows (#551): a reader with only these has something to start. */
  notStarted: readonly TonightNotStartedShow[];
  /** *Coming up*, or `null` with no dates. The empty screen shows it too. */
  comingUp: ReactNode;
  /** Whether the library holds no title at all (#556), for the empty state's *Bring your
   *  library in*. A function, so the read runs only when the empty state is drawn. */
  readLibraryIsEmpty: () => Promise<boolean>;
  initialPutAway: readonly PutAwayEntry[];
}) {
  const noEpisodes = rails.ongoing.length === 0 && rails.oldFriends.length === 0;

  if (noEpisodes && films.length === 0 && notStarted.length === 0) {
    const nothing = <UpNextNothing libraryEmpty={await readLibraryIsEmpty()} />;

    return (
      <div className="pb-8 lg:px-10 lg:pt-8">
        <div className="px-gutter pt-5 lg:px-0 lg:pt-0">
          <TonightHeading date={date} />
        </div>
        <TonightEmptied>
          {comingUp === null ? (
            nothing
          ) : (
            <div className={BESIDE_DATES}>
              <div className="min-w-0">{nothing}</div>
              <div className="min-w-0 xl:pt-5">{comingUp}</div>
            </div>
          )}
        </TonightEmptied>
      </div>
    );
  }

  return (
    <TonightSurface
      date={date}
      rails={rails}
      films={films}
      notStarted={notStarted}
      comingUp={comingUp}
      initialPutAway={initialPutAway}
    />
  );
}
