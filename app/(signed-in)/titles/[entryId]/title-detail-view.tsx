"use client";

import type { ReactNode } from "react";
import { useState } from "react";

import { railPosterTransitionName } from "@/app/(signed-in)/library/poster-transition-name";
import { ProgrammeNoteContent } from "@/app/(signed-in)/library/programme-note-content";
import type { TitleDetailRow } from "@/db/access";

/**
 * The title page's thin client shell around `ProgrammeNoteContent` — issue #87 gave that
 * component a way to report a changed `state`, and a server render has nowhere to hold it.
 * It is held here, seeded from the server's read, and a report for another entry is ignored.
 *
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
  /** The watch providers, streamed separately now that the two no longer sit together. */
  watchProviders: ReactNode;
  /** Cast, streamed separately because title detail puts it last. */
  cast: ReactNode;
}) {
  const [current, setCurrent] = useState(detail);

  return (
    <ProgrammeNoteContent
      detail={current}
      fromSearch={fromSearch}
      synopsis={synopsis}
      watchProviders={watchProviders}
      cast={cast}
      posterTransitionName={railPosterTransitionName(current.libraryEntryId)}
      today={today}
      onStateChange={(libraryEntryId, state) =>
        setCurrent((prev) => (prev.libraryEntryId === libraryEntryId ? { ...prev, state } : prev))
      }
    />
  );
}
