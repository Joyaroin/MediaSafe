"use client";

import { Poster } from "@/app/poster";
import { carriedShownFor } from "@/app/poster-handoff-memory";
import { HERO_POSTER_MEASURE, HERO_POSTER_WIDTH } from "./hero-poster-measure";

/**
 * The title hero's poster — drawn by the hero (`title-hero.tsx`) **and** by its pending
 * frame (`titles/[entryId]/pending-poster.tsx`), so the two are the same element in every
 * respect: size, image file, radius and shadow (UI overhaul).
 *
 * After a press that carries the poster, both request the same file and draw the image the
 * pressed poster was already showing (`carriedShownFor`) underneath it until it arrives, so
 * the swap from the loading screen to the hero changes nothing.
 */
export function HeroPoster({
  libraryEntryId,
  posterPath,
  name,
}: {
  /** The entry whose carried image to draw underneath; absent on the catalogue page. */
  readonly libraryEntryId?: string;
  readonly posterPath: string | null;
  readonly name?: string;
}) {
  return (
    <div className={HERO_POSTER_MEASURE}>
      <Poster
        posterPath={posterPath}
        name={name}
        width={HERO_POSTER_WIDTH}
        className="w-full shadow-[0_24px_48px_rgb(0_0_0/0.35)] [--poster-radius:var(--radius-4)]"
        placeholderSrc={libraryEntryId === undefined ? null : carriedShownFor(libraryEntryId)}
        aboveFold
        holdsScreenChange
      />
    </div>
  );
}
