"use client";

import { PosterLink } from "@/app/(signed-in)/library/poster-link";
import { lengthInWords } from "@/app/(signed-in)/library/title-meta-line";
import { Poster } from "@/app/poster";
import type { TonightFilm, TonightNotStartedShow } from "@/db/access";
import { RememberedTrack } from "./remembered-rail";
import type { TimeChoice } from "./tonight-pick";

/** One poster on the shelf. */
export interface ShelfTitle {
  readonly libraryEntryId: string;
  readonly titleName: string;
  readonly posterPath: string | null;
  /** "Show · 54 min" or "Film · 2 h 19 min", with the length left out when unknown. */
  readonly line: string;
}

/**
 * What the shelf can draw, by entry id. A show's length is its starting episode's, which is
 * the one a show not started carries.
 */
export function shelfTitles(
  shows: readonly TonightNotStartedShow[],
  films: readonly TonightFilm[],
): ReadonlyMap<string, ShelfTitle> {
  return new Map(
    [...shows, ...films].map(({ libraryEntryId, titleName, posterPath, runtimeMins, kind }) => {
      const length = lengthInWords(runtimeMins);
      const what = kind === "film" ? "Film" : "Show";
      const line = length === null ? what : `${what} · ${length}`;
      return [libraryEntryId, { libraryEntryId, titleName, posterPath, line }];
    }),
  );
}

/** What the shelf's place is remembered under: its own, since its heading changes (#771). */
const PLACE = "tonight-shelf";

/**
 * *Start something new* — issue #767, spec #722 §7: films and shows on one sideways shelf.
 * Which, and in what order, is `tonight-pick.ts`'s answer. It has no ticks: a press opens
 * the title, whose poster grows into place. With nothing to start, it isn't there.
 */
export function TonightShelf({
  heading,
  time,
  titles,
}: {
  heading: string;
  /** The time choice the titles were chosen under. */
  time: TimeChoice;
  titles: readonly ShelfTitle[];
}) {
  if (titles.length === 0) return null;

  return (
    <section aria-labelledby="tonight-shelf-title" className="pt-5">
      <h2
        id="tonight-shelf-title"
        className="bill-title relative flex min-h-11 items-center px-gutter text-bill-lg text-text lg:px-0"
      >
        {heading}
      </h2>
      {/* `py-6 -my-6` is drawing room above and below the posters, for a ring, a shadow and a
          lift, which a sideways scroller would otherwise clip. It moves nothing, and the
          heading is `relative` so it stays above the overlap. On a phone the track runs to the
          screen's edges; from `lg` it reaches into the page's padding, and `6px` past the
          column at its end, for the ring. */}
      <RememberedTrack
        rail={PLACE}
        choice={time}
        contents={titles.map((title) => title.libraryEntryId).join()}
        aria-labelledby="tonight-shelf-title"
        className="stagger-rise -my-6 flex snap-x snap-mandatory items-start gap-3 overflow-x-auto scroll-px-gutter px-gutter py-6 [-ms-overflow-style:none] [scrollbar-width:none] lg:-mr-1.5 lg:-ml-6 lg:scroll-pr-1.5 lg:scroll-pl-6 lg:pr-1.5 lg:pl-6 [&::-webkit-scrollbar]:hidden"
      >
        {titles.map((title) => (
          <li key={title.libraryEntryId} className="w-32 shrink-0 snap-start">
            <PosterLink
              libraryEntryId={title.libraryEntryId}
              posterPath={title.posterPath}
              grows
              className="pressable lift-tile group block"
            >
              <div className="poster-lift">
                <Poster
                  posterPath={title.posterPath}
                  name={title.titleName}
                  width={POSTER_WIDTH}
                  className="w-full transition duration-[var(--dur-fast)] group-hover:brightness-110 [--poster-radius:var(--radius-1)]"
                />
              </div>
              <p className="mt-1.5 truncate text-item font-medium text-text">{title.titleName}</p>
              <p className="mt-0.5 truncate text-label text-dim" data-numeric>
                {title.line}
              </p>
            </PosterLink>
          </li>
        ))}
      </RememberedTrack>
    </section>
  );
}

const POSTER_WIDTH = 128;
