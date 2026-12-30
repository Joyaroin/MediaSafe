"use client";

import { useState } from "react";

import type { UnownedEpisodeDetail } from "@/db/access";
import type { TitleKind } from "@/tmdb/mirror";
import { EpisodeRow, SeasonRows } from "@/app/(signed-in)/library/episode-row";
import { PROGRAMME_NOTE_SECTION } from "@/app/(signed-in)/library/programme-note-section";
import { SeasonChips } from "@/app/(signed-in)/library/season-chips";
import { groupBySeason } from "@/app/(signed-in)/library/season-grouping";

/**
 * The season/episode list for a title you do not own — issue #148, and as an added title's
 * since issue #717: its season buttons (`season-chips.tsx`) and its rows
 * (`episode-row.tsx`), one season at a time.
 *
 * ── Why this is a second list and not a prop on the first ─────────────────────────────
 *
 * Every control on the added title's list (`programme-note-episodes.tsx`) answers *where
 * are you in this*: the tick, the counts, *Mark season*, *Up next*, the hold and the watch
 * menu. There is no honest answer for a title you have never added, so this list gives the
 * buttons and rows nothing to say it with. `UnownedEpisodeDetail` has no `watched` and no
 * `upNext` to read (`db/access.ts`), and nothing here records anything.
 */
export function UnownedEpisodes({
  kind,
  episodes,
  titleKey,
  today,
}: {
  readonly kind: TitleKind;
  readonly episodes: readonly UnownedEpisodeDetail[];
  /** Which title this is, for `SeasonChips`. */
  readonly titleKey: string;
  /** The reader's day, `YYYY-MM-DD`, for how soon an episode airs. */
  readonly today: string;
}) {
  /**
   * A film has no episode list. On the owned page this slot holds the film recording
   * control (issue #90); here it holds nothing, for this file's whole reason — recording
   * a watch is something you do to a title you have. The page's *Add to library* is the
   * only thing a film offers, and it is already on screen above.
   */
  if (kind === "film") return null;

  if (episodes.length === 0) {
    return (
      <div className={PROGRAMME_NOTE_SECTION}>
        <p className="text-item text-dim">
          {/* Missing and empty stay distinct, exactly as they do on the
              owned list: this is TMDB not having handed the mirror anything, not a season
              with nothing in it. */}
          No episode data yet.
        </p>
      </div>
    );
  }

  return <Seasons episodes={episodes} titleKey={titleKey} today={today} />;
}

function Seasons({
  episodes,
  titleKey,
  today,
}: {
  readonly episodes: readonly UnownedEpisodeDetail[];
  readonly titleKey: string;
  readonly today: string;
}) {
  const seasons = groupBySeason(episodes);
  // Opens on the first regular season, or on Specials when there is nothing else:
  // `groupBySeason` puts Specials last.
  const [selected, setSelected] = useState(() => seasons[0][0]);
  const [currentSeason, currentEpisodes] =
    seasons.find(([seasonNo]) => seasonNo === selected) ?? seasons[0];

  return (
    <>
      <SeasonChips
        seasons={seasons.map(([seasonNo]) => seasonNo)}
        selected={currentSeason}
        onSelect={setSelected}
        titleKey={titleKey}
      />
      <SeasonRows seasonNo={currentSeason}>
        {currentEpisodes.map((one) => (
          <EpisodeRow
            key={one.id}
            // A copy of the read cached before issue #717 has neither field.
            episode={{ ...one, airDate: one.airDate ?? null, runtimeMins: one.runtimeMins ?? null }}
            today={today}
          />
        ))}
      </SeasonRows>
    </>
  );
}
