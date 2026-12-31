"use client";

import { useCallback, useRef, useSyncExternalStore, type ReactNode } from "react";

import { BackBar } from "@/app/(signed-in)/back-bar";
import type { TitleDetailRow } from "@/db/access";
import { ProgrammeNoteEpisodes } from "./programme-note-episodes";
import { seasonWatchProgress } from "./progress-remaining";
import { HeroState, TitleActions } from "./title-actions";
import { WatchCredit } from "./title-credits";
import { TitleHero } from "./title-hero";
import { titlePageMetaLine } from "./title-meta-line";
import { nextToWatch } from "./title-page";
import { useLiveEpisodes } from "./use-live-episodes";
import { useOpenAtFragment } from "./use-open-at-fragment";
import { watchMarks } from "./watch-marks";

/**
 * An owned title's page — issue #357.
 *
 * ── The reading order ────────────────────────────────────────────────────────────────
 *
 * The head (poster, name, where the title stands) with the one main button under it, then
 * where to watch, how far through you are and the synopsis (issue #709); then the
 * episodes, with cast after them, beside them on a desktop. *Remove from library* is in the
 * state's menu.
 *
 * ── The main button reads the live marks ─────────────────────────────────────────────
 *
 * The next episode is not the server's `upNext` flag but `nextToWatch` over the season
 * list's live marks, so marking an episode — from the button or from its row — moves the
 * button on to the following one without a round trip.
 *
 * ── The live facts are nodes ─────────────────────────────────────────────────────────
 *
 * `synopsis`, `watchProviders` and `cast` arrive already rendered — streamed Server
 * Components from `title-detail-body.tsx` — so this component knows only where they sit.
 */
export function ProgrammeNoteContent({
  detail,
  fromSearch,
  synopsis,
  watchProviders,
  cast,
  posterTransitionName,
  today,
}: {
  detail: TitleDetailRow;
  /**
   * Arrived from Search's "Pick an episode" (`?from=search`, #553): one hint line above
   * the episodes, and nothing else on the page changes.
   */
  fromSearch: boolean;
  synopsis: ReactNode;
  watchProviders: ReactNode;
  cast: ReactNode;
  posterTransitionName: string;
  /** The reader's calendar day, `YYYY-MM-DD`, for what has aired. */
  today: string;
}) {
  const { libraryEntryId } = detail;
  const subscribe = useCallback(
    (onChange: () => void) => watchMarks.subscribeTitle(libraryEntryId, onChange),
    [libraryEntryId],
  );
  const state = useSyncExternalStore(
    subscribe,
    () => watchMarks.readTitleState(libraryEntryId, detail),
    () => detail.state,
  );
  const saving = useSyncExternalStore(subscribe, () => watchMarks.saving(libraryEntryId), () => false);
  const live = useLiveEpisodes(detail.libraryEntryId, detail.episodes);
  const episodesRef = useRef<HTMLElement>(null);
  useOpenAtFragment("episodes", episodesRef);
  const isShow = detail.kind === "show";

  const nextEpisode = isShow ? nextToWatch(live, today) : null;
  const progress = isShow ? seasonWatchProgress(live, nextEpisode, today) : null;

  return (
    <div className="pb-10">
      <TitleHero
        name={detail.name}
        posterPath={detail.posterPath}
        backdropPath={detail.backdropPath}
        posterColour={detail.posterColour}
        posterTransitionName={posterTransitionName}
        libraryEntryId={detail.libraryEntryId}
        status={
          <HeroState
            libraryEntryId={libraryEntryId}
            titleName={detail.name}
            kind={detail.kind}
            state={state}
            saving={saving}
          />
        }
        meta={titlePageMetaLine(detail)}
        back={<BackBar overArtwork />}
        whereToWatch={watchProviders}
        progress={progress}
        synopsis={synopsis}
        actions={
          <TitleActions
            libraryEntryId={detail.libraryEntryId}
            titleId={detail.titleId}
            titleName={detail.name}
            kind={detail.kind}
            posterPath={detail.posterPath}
            state={state}
            nextEpisode={nextEpisode}
            filmWatchTargets={detail.filmWatchTargets}
            saving={saving}
          />
        }
      />

      <div
        className={`arrive-panel mt-3 grid gap-8 px-gutter lg:px-10 ${
          isShow ? "lg:grid-cols-[minmax(0,1fr)_340px]" : ""
        }`}
      >
        {isShow ? (
          <section ref={episodesRef} id="episodes" aria-labelledby="episodes-h" className="min-w-0">
            {/* Named for assistive technology only: the board goes straight from the
                synopsis to the season chips (Charcoal §8.6), and the chips say what this is. */}
            <h2 id="episodes-h" className="sr-only">
              Episodes
            </h2>
            {/* Only over a list there is to tick in: a pending or empty one has nothing to
                point at. */}
            {fromSearch && !detail.episodesPending && detail.episodes.length > 0 ? (
              <p className="mt-7 text-item text-dim">
                Tick the last episode you&apos;ve seen, then use Also mark earlier.
              </p>
            ) : null}
            <ProgrammeNoteEpisodes
              kind={detail.kind}
              episodes={detail.episodes}
              episodesPending={detail.episodesPending}
              libraryEntryId={detail.libraryEntryId}
              titleName={detail.name}
              posterPath={detail.posterPath}
              today={today}
            />
          </section>
        ) : null}

        <div className="flex min-w-0 flex-col gap-2">
          {cast}
          <WatchCredit />
        </div>
      </div>
    </div>
  );
}
