import type { ComponentPropsWithoutRef, ReactNode, Ref } from "react";

import {
  EPISODE_FACTS,
  EPISODE_NAME_CELL,
  EPISODE_NUMBER,
  EPISODE_NUMBER_UP_NEXT,
  EPISODE_ROW,
  EPISODE_ROW_UP_NEXT,
  SEASON_LIST,
} from "./episode-line";
import { episodeFactsLine, unairedTag } from "./episode-facts";
import { seasonHeading } from "./season-grouping";

/**
 * A season's heading and rows, and the row itself — one of each, for a title you have
 * (`programme-note-episodes.tsx`) and one you haven't (`unowned-episodes.tsx`, issue #717).
 * Where the two pages differ, it is by what these are given: the unowned list passes no
 * tick, no mark-season button and nothing about watches. Nothing here records anything.
 */

export function SeasonRows({
  seasonNo,
  action,
  listRef,
  children,
}: {
  readonly seasonNo: number;
  /** Beside the heading: *Mark season*, when there is something to mark. */
  readonly action?: ReactNode;
  readonly listRef?: Ref<HTMLOListElement>;
  readonly children: ReactNode;
}) {
  return (
    <div className="arrive mt-1">
      {/* The height is the button's, so the rows don't move when it goes. With a large font
          the button goes under the heading instead of off the side. */}
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
        <h3 className="bill-title text-bill-lg text-text">{seasonHeading(seasonNo)}</h3>
        {action}
      </div>
      <ol ref={listRef} className={SEASON_LIST}>
        {children}
      </ol>
    </div>
  );
}

/**
 * The tick's slot, `80px` wide — `programme-note-episodes.tsx`'s docblock has how it got
 * that measure.
 */
const TRAILING = "flex w-20 shrink-0 items-center justify-end gap-2";

/**
 * The Episode Line: the number as a dim numeral; the episode **name** at `16/500`
 * as the actual content, its date and length under it; in the trailing slot, the tick it is
 * given, or how soon an unaired episode airs (`unairedTag`). The up-next episode's row is
 * raised and lined, its numeral in `text`, and says *Up next* to a screen reader alone.
 */
export function EpisodeRow({
  episode,
  today,
  watched = false,
  nameClass,
  upNext = false,
  className = "",
  children,
  ...item
}: Omit<ComponentPropsWithoutRef<"li">, "children"> & {
  readonly episode: {
    readonly episodeNo: number;
    readonly name: string | null;
    readonly airDate: string | null;
    readonly runtimeMins: number | null;
  };
  /** The reader's day, `YYYY-MM-DD`. */
  readonly today: string;
  /** A watched row keeps its tick, whatever its date says. */
  readonly watched?: boolean;
  /** The dimmed name is what says *watched* (`WATCHED_NAME`). */
  readonly nameClass?: string;
  readonly upNext?: boolean;
  /** The tick. A row given none has nothing to press, and no empty slot for it. */
  readonly children?: ReactNode;
}) {
  const facts = episodeFactsLine(episode.airDate, episode.runtimeMins, today);
  const unaired = watched ? null : unairedTag(episode.airDate, today);
  // Not aired yet, so there is nothing to have watched: how soon stands where the tick
  // would be, and nothing when it is over two weeks off.
  const trailing =
    unaired === null ? (
      children
    ) : unaired.words === null ? null : (
      <span className="whitespace-nowrap text-meta text-dim" data-numeric>
        {unaired.words}
      </span>
    );

  return (
    <li
      className={`${EPISODE_ROW}${upNext ? ` ${EPISODE_ROW_UP_NEXT}` : ""}${className === "" ? "" : ` ${className}`}`}
      {...item}
    >
      <span className="flex min-w-0 flex-1 items-center gap-3">
        <span className={upNext ? EPISODE_NUMBER_UP_NEXT : EPISODE_NUMBER} data-numeric>
          {episode.episodeNo}
        </span>

        {/* The Named Episode Rule: an episode is always its name. `null` is TMDB not having
            named it yet — not a licence to print the number a second time in its place. */}
        <span className={EPISODE_NAME_CELL}>
          <span
            className={`block line-clamp-2 break-words ${
              nameClass ?? (upNext ? "font-semibold" : "")
            }`}
          >
            {episode.name === null ? "Not yet named" : episode.name}
          </span>
          {facts === null ? null : (
            <span className={EPISODE_FACTS} data-numeric>
              {facts}
            </span>
          )}
          {upNext ? <span className="sr-only">Up next</span> : null}
        </span>
      </span>

      {children === undefined && !trailing ? null : <span className={TRAILING}>{trailing}</span>}
    </li>
  );
}
