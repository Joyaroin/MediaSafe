import type { EpisodeDetail } from "@/db/access";
import { hasAired } from "./title-page";

/** What the title page's progress bar and the line under it are drawn from. */
export interface SeasonProgress {
  readonly seasonNo: number;
  readonly watched: number;
  readonly total: number;
  /** Aired, unwatched episodes of every regular season. */
  readonly leftInAll: number;
}

/**
 * How far through **one season** you are, and how many episodes are left in all (Charcoal
 * §8.6, issue #716), read from the episodes the page holds rather than a second query.
 *
 * The season is the one the next episode is in; with nothing next (caught up or finished),
 * the last regular season. Specials are never that season: they are mirrored and
 * markable, and they are not part of *caught up* or *finished* (`library_entry_remaining`
 * in `db/views.ts` leaves them out for the same reason). Every episode of the season
 * counts, aired or not, so the fraction reads *how much of this season exists that you
 * have not seen*. `null` for a show with no regular episodes, where there is no season to
 * be part way through.
 */
export function seasonWatchProgress(
  episodes: readonly EpisodeDetail[],
  next: EpisodeDetail | null,
  today: string,
): SeasonProgress | null {
  const regular = episodes.filter((one) => one.seasonNo > 0);
  if (regular.length === 0) return null;
  const seasonNo =
    next !== null && next.seasonNo > 0
      ? next.seasonNo
      : Math.max(...regular.map((one) => one.seasonNo));

  const season = regular.filter((one) => one.seasonNo === seasonNo);
  return {
    seasonNo,
    watched: season.filter((one) => one.watched).length,
    total: season.length,
    leftInAll: regular.filter((one) => !one.watched && hasAired(one, today)).length,
  };
}

/** *3 of 10 in season 2, 7 episodes left in all*; the second half goes when none is left. */
export function progressWords({ seasonNo, watched, total, leftInAll }: SeasonProgress): string {
  const season = `${watched} of ${total} in season ${seasonNo}`;
  if (leftInAll === 0) return season;
  return `${season}, ${leftInAll} ${leftInAll === 1 ? "episode" : "episodes"} left in all`;
}
