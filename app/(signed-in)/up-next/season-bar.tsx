import * as m from "motion/react-m";

import { HOW_FAR_YOU_ARE } from "@/app/accent-meaning";
import { join } from "@/app/motion";
import type { SeasonProgress } from "./up-next-mark";

/** A segment's least width, which is the bar's height, and the space between two. */
const LEAST_SEGMENT = 4;
const SEGMENT_GAP = 4;

/** Half the `4px` height — a pill until a finished season squares it. */
const SEGMENT_RADIUS = 2;

/**
 * The rule (#674): the narrowest row that draws a season of this many episodes as segments,
 * each then exactly 4px wide. Segments only while (row − (n − 1) × 4) / n is at least 4px;
 * on any narrower row, one bar.
 */
export function narrowestForSegments(episodes: number): number {
  return episodes * LEAST_SEGMENT + (episodes - 1) * SEGMENT_GAP;
}

/**
 * The rule as CSS, asked of the row's own width. The server cannot know that width, so the
 * markup carries both drawings and this picks one before the first paint.
 */
function oneBarBelow(episodes: number): string {
  const row = `[data-episodes="${episodes}"]`;
  return `@container season-row (width < ${narrowestForSegments(episodes)}px) {
  ${row} > span { display: none }
  ${row} > [data-season-bar] { display: block }
}`;
}

/**
 * The bar's fill is as wide as the bar and slid out to the left, so it grows by `transform`.
 * Once one episode is watched at least 4px of it shows, and while one is left at least 4px of
 * the rest does.
 */
function fillTransform({ watched, released }: SeasonProgress): string {
  if (watched <= 0) return "translateX(-100%)";
  if (watched >= released) return "translateX(0%)";
  const share = (watched / released) * 100;
  return `translateX(calc(clamp(${LEAST_SEGMENT}px, ${share}%, 100% - ${LEAST_SEGMENT}px) - 100%))`;
}

/**
 * The season's progress on Tonight's card — handoff §6: one `4px` segment per aired episode,
 * `4px` apart, watched in coral (`HOW_FAR_YOU_ARE.fill`) and the rest in `segment-rest`. A
 * season too long for that on this row is one bar in the same colours, filled to watched ÷
 * aired (`narrowestForSegments`). Either moves as the mark lands, because `progress` is
 * derived from the episode on show, on `--dur-roll`, the count's beat: a segment changes
 * colour and the bar's fill slides, which under reduced motion it does not.
 *
 * `joined` is a season's finish (issue #407): the gaps close and the segments become one
 * bar for the hold. Each segment is a Motion `layout` element, so closing the gap is their
 * positions and sizes animating on `join`, over `--dur-travel` — the `gap` itself is never
 * animated. The long season's bar is already whole. Then a light runs once along either
 * (`season-light`, #648). The light sits beside the row, not in it.
 */
export function SeasonBar({
  progress,
  joined,
}: {
  progress: SeasonProgress;
  joined: boolean;
}) {
  const radius = joined ? 0 : SEGMENT_RADIUS;

  return (
    <div className="@container/season-row relative mt-2.5">
      <style>{oneBarBelow(progress.released)}</style>
      <div
        role="img"
        aria-label={`${progress.watched} of ${progress.released} episodes this season watched`}
        data-episodes={progress.released}
        data-joined={joined ? "" : undefined}
        className={`flex ${joined ? "gap-0" : "gap-1"}`}
      >
        {Array.from({ length: progress.released }, (_, index) => (
          <m.span
            key={index}
            layout
            transition={join}
            data-watched={index < progress.watched ? "" : undefined}
            className={`h-1 flex-1 transition-colors duration-[var(--dur-roll)] ${
              index < progress.watched ? HOW_FAR_YOU_ARE.fill : "segment-rest"
            }`}
            style={{ borderRadius: radius }}
          />
        ))}
        <div
          data-season-bar=""
          className="segment-rest hidden h-1 flex-1 overflow-hidden"
          style={{ borderRadius: radius }}
        >
          <div
            data-season-fill=""
            className={`h-full transition-transform duration-[var(--dur-roll)] motion-reduce:transition-none ${HOW_FAR_YOU_ARE.fill}`}
            style={{ borderRadius: radius, transform: fillTransform(progress) }}
          />
        </div>
      </div>
      {joined ? (
        <span aria-hidden="true" data-season-light="" className="season-light-track">
          <span className="season-light" />
        </span>
      ) : null}
    </div>
  );
}
