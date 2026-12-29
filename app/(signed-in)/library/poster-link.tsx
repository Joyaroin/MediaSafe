"use client";

import Link from "next/link";
import type { ComponentProps } from "react";

import { growPosterIntoTitle } from "@/app/poster-flight";
import { carryPoster } from "@/app/poster-handoff-memory";

/**
 * A link to a title's own page that **carries its poster there**: `carryPoster` hands the
 * path, and the image already on screen, to the title's loading frame
 * (`titles/[entryId]/pending-poster.tsx`), so the poster is on the next screen the instant
 * it appears. There is no morph — see `up-next-episode-row.tsx`'s `RowFrame` for why.
 *
 * A server component can render this: it is the client boundary, and the callers stay on
 * the side of it they were on.
 *
 * With `grows`, a copy of the poster also flies to its place on the title page
 * (`app/poster-flight.ts`, #647). The caller asks: a list's titles only fade.
 */
export function PosterLink({
  libraryEntryId,
  posterPath,
  grows = false,
  ...link
}: {
  readonly libraryEntryId: string;
  readonly posterPath: string | null;
  readonly grows?: boolean;
} & Omit<ComponentProps<typeof Link>, "href" | "onClick">) {
  return (
    <Link
      {...link}
      href={`/titles/${libraryEntryId}`}
      onClick={(event) => {
        carryPoster(libraryEntryId, posterPath, event.currentTarget);
        if (grows) growPosterIntoTitle(event, libraryEntryId);
      }}
    />
  );
}
