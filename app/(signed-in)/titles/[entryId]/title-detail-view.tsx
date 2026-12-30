"use client";

import type { ReactNode } from "react";

import { railPosterTransitionName } from "@/app/(signed-in)/library/poster-transition-name";
import { ProgrammeNoteContent } from "@/app/(signed-in)/library/programme-note-content";
import type { TitleDetailRow } from "@/db/access";

/**
 * `posterTransitionName` is `rail-poster-{id}`, the name the loading screen's poster has too
 * (`pending-poster.tsx`). A pressed poster has no name: where it grows into this page's, it
 * is a copy (`app/poster-flight.ts`).
 */
export function TitleDetailView({
  detail,
  fromSearch,
  synopsis,
  watchProviders,
  cast,
  today,
}: {
  detail: TitleDetailRow;
  /** Arrived from Search's "Pick an episode" (`?from=search`, #553). */
  fromSearch: boolean;
  /** The reader's calendar day, for what has aired. */
  today: string;
  /** The synopsis, already streamed on the server — it renders inside the hero's card. */
  synopsis: ReactNode;
  /** The watch providers, streamed separately. */
  watchProviders: ReactNode;
  /** Cast, streamed separately because title detail puts it last. */
  cast: ReactNode;
}) {
  return (
    <ProgrammeNoteContent
      key={detail.libraryEntryId}
      detail={detail}
      fromSearch={fromSearch}
      synopsis={synopsis}
      watchProviders={watchProviders}
      cast={cast}
      posterTransitionName={railPosterTransitionName(detail.libraryEntryId)}
      today={today}
    />
  );
}
