import { HOW_FAR_YOU_ARE } from "@/app/accent-meaning";
import type { SeasonProgress } from "./up-next-mark";

/** The least of the bar that shows, watched or left, and its height. */
const LEAST_FILL = 4;

/**
 * The fill is as wide as the bar and slid out to the left, so it moves by `transform`. Once
 * one episode is watched at least 4px of it shows, and while one is left at least 4px of the
 * rest does. A season with nothing aired has nothing to show.
 */
function fillTransform({ watched, released }: SeasonProgress): string {
  if (watched <= 0 || released <= 0) return "translateX(-100%)";
  if (watched >= released) return "translateX(0%)";
  const share = (watched / released) * 100;
  return `translateX(calc(clamp(${LEAST_FILL}px, ${share}%, 100% - ${LEAST_FILL}px) - 100%))`;
}

/**
 * A Tonight row's season — spec #722 §6, issue #769: one bar, *How far you are*, with
 * "1 of 10" beside it. **Both are drawn from the one `progress`**, so they cannot disagree
 * through a mark, a rewind or a move to the next season. The bar slides on `--dur-roll`,
 * which under reduced motion it does not.
 *
 * The bar is decoration: the row's link says the count in words (`up-next-episode-row.tsx`).
 */
export function RowSeasonBar({ progress }: { readonly progress: SeasonProgress }) {
  return (
    <>
      <span
        aria-hidden="true"
        data-row-bar=""
        className="segment-rest block h-1 w-18 min-w-0 shrink overflow-hidden rounded-[var(--radius-full)]"
      >
        <span
          data-row-fill=""
          className={`block h-full rounded-[var(--radius-full)] transition-transform duration-[var(--dur-roll)] motion-reduce:transition-none ${HOW_FAR_YOU_ARE.fill}`}
          style={{ transform: fillTransform(progress) }}
        />
      </span>
      <span data-row-count="" data-numeric className="shrink-0 whitespace-nowrap text-dim">
        {progress.watched} of {progress.released}
      </span>
    </>
  );
}
