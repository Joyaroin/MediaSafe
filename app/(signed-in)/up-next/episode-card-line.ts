import { seasonHeading } from "@/app/(signed-in)/library/season-grouping";
import { lengthInWords } from "@/app/(signed-in)/library/title-meta-line";

/**
 * The two strings an episode card prints beside its still — issue #250, narrowed by #321,
 * and no React in either of them.
 *
 * They are here rather than inside the card for `up-next-mark.ts`'s reason, held one file
 * further out: `vitest.config.mts` runs in `node` with no DOM, and a rule that only exists
 * inside a component is a rule nothing can assert. Every one of these is a pure function
 * of facts the read already carries, and `tests/up-next-episode-card-line.test.ts` drives
 * both directly.
 *
 * **No air date — issue #321.** A Tonight row says the episode's length again (#769), so
 * that a reader can see what fits the evening; the date stays off it.
 */

/**
 * `S2 E4`, and `Specials E3` for season 0: the one way an episode's code is written
 * (issue #711).
 *
 * **Season 0 is `Specials`, not `S0`.** `season-grouping.ts`'s `seasonHeading` is the one
 * place this codebase answers *what is season zero called*, and it is asked here rather
 * than a third spelling being minted beside its heading and its spoken name.
 */
export function episodeCode(seasonNo: number, episodeNo: number): string {
  const season = seasonNo === 0 ? seasonHeading(seasonNo) : `S${seasonNo}`;
  return `${season} E${episodeNo}`;
}

/**
 * `+8 remaining` — how many further episodes of the show are already announced beyond the
 * one a Coming up row is offering, or `null` when there are none (#250, narrowed by the UI
 * overhaul).
 *
 * The number is not derived here, and no `UpNextEntry` carries one (#602): it is Coming up's
 * `more` (`nextPerTitle` in `upcoming-grouping.ts`), the count of the other rows
 * `listUpcomingEpisodes` returned for the same library entry. That read keeps episodes dated
 * yesterday or later (`air_date >= current_date - 1`), so these are mostly unaired ones the
 * schedule already names. It is not `library_entry_remaining`, which counts every unwatched
 * episode, unaired ones too.
 *
 * **Zero is withheld.** `more` is `0` when the offered episode is the only one dated, and the
 * row already names it; a `+0` beside it would be noise on most rows.
 */
export function remainingInWords(remainingAfter: number): string | null {
  return remainingAfter > 0 ? `+${remainingAfter} remaining` : null;
}

/**
 * `S2 E2 · Pasta · 31 min` — a Tonight row's line (spec #722 §6), in the two parts the row
 * draws: `episode`, which is cut when the room runs out, and `length`, which never is. Any
 * part may be missing, and a separator stands only between two that are there: `length`
 * carries its own when something comes before it. A name of spaces alone is no name, and a
 * length that is unknown or 0 is none (`lengthInWords`).
 */
export function rowLine(
  code: string | null,
  episodeName: string | null,
  runtimeMins: number | null,
): { readonly episode: string; readonly length: string | null } {
  const episode = [code, episodeName?.trim()].filter(Boolean).join(" · ");
  const length = lengthInWords(runtimeMins);
  return {
    episode,
    length: length === null || episode === "" ? length : ` · ${length}`,
  };
}

/**
 * `1 of 10 this season` — how far through its season the episode on a Tonight row is, as a
 * screen reader hears it (the row prints "1 of 10" beside its bar), in the unit the pick's
 * card prints (`tonight-featured.tsx`, `seasonProgress`). `watched` is what
 * is watched *before* the episode on show, so the first episode of a new season reads
 * `0 of 8 this season` and a season's last one reads `9 of 10 this season`.
 *
 * Tonight's rows only: Coming up's rows keep `remainingInWords`.
 */
export function seasonCountInWords(progress: {
  readonly watched: number;
  readonly released: number;
}): string {
  return `${progress.watched} of ${progress.released} this season`;
}

/**
 * `Start with S1 E1 · Pilot` — the line on a Not started row (issue #551): where a show the
 * reader has not begun starts (the code is the starting episode's own, #603). No season count:
 * a row with nothing watched has no progress to report, and the line says what to do, not how
 * far along it is. A starting episode TMDB has no name for reads `Start with S1 E1`.
 */
export function startWithInWords(
  seasonNo: number,
  episodeNo: number,
  episodeName: string | null,
): string {
  const code = episodeCode(seasonNo, episodeNo);
  return episodeName === null ? `Start with ${code}` : `Start with ${code} · ${episodeName}`;
}
