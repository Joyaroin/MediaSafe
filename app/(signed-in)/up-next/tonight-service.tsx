"use client";

import { SERVICES_FAILURE } from "@/app/(signed-in)/library/live-fact-copy";
import type { TitleKind } from "@/tmdb/mirror";
import { WATCH_PROVIDER_REGION_NAME } from "@/tmdb/region";
import { ServiceLogo, useWhereToWatch } from "./where-to-watch";
import type { Answer } from "./where-to-watch-asking";

/**
 * Where to watch the pick (spec #722 §9), on the card's line after the length and the count:
 * the first service's logo and name, *Rent or buy only*, *Not streaming in Canada*, or, when
 * the read failed, *Services did not load*. Empty while it loads.
 *
 * The place has its height before the answer and takes only the room the length and the count
 * leave, so nothing on the card moves when the service arrives, and only what is in it is ever
 * cut.
 */
export function TonightPickService({
  kind,
  tmdbId,
}: {
  readonly kind: TitleKind;
  readonly tmdbId: number;
}) {
  const answer = useWhereToWatch(kind, tmdbId, "pick");
  const first = answer === undefined || answer === "failed" ? undefined : answer.services[0];

  return (
    <div data-pick-service={`${kind}/${tmdbId}`} className="flex h-8 min-w-0 flex-1 items-center gap-2">
      {first === undefined ? null : <ServiceLogo logoPath={first.logoPath} className="size-7" />}
      {answer === undefined ? null : (
        <span
          data-pick-service-words=""
          className={`truncate text-meta ${first === undefined ? "text-dim" : "font-medium text-text"}`}
        >
          {first?.name ?? noService(answer)}
        </span>
      )}
    </div>
  );
}

/** What is said with no service to name. A failed read is never *not streaming*. */
function noService(answer: Answer): string {
  if (answer === "failed") return SERVICES_FAILURE;
  return answer.rentOrBuy ? "Rent or buy only" : `Not streaming in ${WATCH_PROVIDER_REGION_NAME}`;
}
