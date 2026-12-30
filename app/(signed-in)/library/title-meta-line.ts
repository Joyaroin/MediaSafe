import type { TitleKind } from "@/tmdb/mirror";

/**
 * `54 min`, `2 h`, `2 h 34 min`: the one way a length is written (issue #711), whatever
 * it is the length of. `null` for one that is unknown or 0, so nothing is printed.
 */
export function lengthInWords(minutes: number | null): string | null {
  if (minutes === null || minutes <= 0) return null;

  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/**
 * Title detail's one line of borrowed metadata: the year, and for a film its runtime.
 *
 * Extracted for issue #148 from `programme-note-content.tsx`, which held it privately
 * while there was one title-detail surface. There are two now — the owned page and the
 * page for a title you have not added — and the ticket's own words are that the borrowed
 * half is *unchanged* between them. Two copies of this function is the shape in which
 * "unchanged" quietly stops being true: one of them gains a network, or drops the runtime,
 * and the two pages start describing the same title differently.
 *
 * **Never a network.** `library-entry-cell.tsx` already explains the absence: `title`
 * mirrors no network column, so a line drawing one would be inventing a fact
 * this application does not have.
 *
 * `null` rather than an empty string, so the caller renders no `<p>` at all instead of an
 * empty one taking up the space a real meta line would have.
 */
export function titleMetaLine(facts: {
  readonly kind: TitleKind;
  readonly releaseYear: number | null;
  readonly runtimeMins: number | null;
}): string | null {
  const parts: string[] = [];
  if (facts.releaseYear !== null) parts.push(String(facts.releaseYear));
  const length = facts.kind === "film" ? lengthInWords(facts.runtimeMins) : null;
  if (length !== null) parts.push(length);
  return parts.length > 0 ? parts.join(" · ") : null;
}

/**
 * The title page's own meta line — *Series · 2 seasons · 2022*, *Film · 1994 · 2 h 34 min*
 * (Charcoal §8.6, §8.7). The kind leads here and nowhere else: a title page is the one
 * place the line stands alone under a name with nothing else saying which kind it is,
 * while Tonight's rail and You's tiles already sit under a heading that does.
 *
 * The seasons are the regular ones among the episodes handed in, so Specials are not
 * counted, and nothing is said when there are none.
 */
export function titlePageMetaLine(facts: {
  readonly kind: TitleKind;
  readonly releaseYear: number | null;
  readonly runtimeMins: number | null;
  readonly episodes: readonly { readonly seasonNo: number }[];
}): string {
  const kind = facts.kind === "film" ? "Film" : "Series";
  const seasons = new Set(facts.episodes.map((one) => one.seasonNo).filter((no) => no > 0)).size;
  const count = seasons === 0 ? null : seasons === 1 ? "1 season" : `${seasons} seasons`;

  return [kind, count, titleMetaLine(facts)].filter((part) => part !== null).join(" · ");
}
