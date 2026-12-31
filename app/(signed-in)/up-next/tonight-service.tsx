import type { TitleKind } from "@/tmdb/mirror";

/**
 * Where to watch the pick (spec #722 §9): its place on the card's line, after the length and
 * the count. The place is all there is until #773, so nothing on the card moves when the
 * service arrives. It takes the room the length and the count leave, and only what is in it
 * is ever cut.
 *
 * `kind` and `tmdbId` name the title to ask about.
 */
export function TonightPickService({
  kind,
  tmdbId,
}: {
  readonly kind: TitleKind;
  readonly tmdbId: number;
}) {
  return <div data-pick-service={`${kind}/${tmdbId}`} className="h-8 min-w-0 flex-1 truncate" />;
}
