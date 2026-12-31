import { Block, PosterBlock } from "@/app/skeleton";
import {
  ROW,
  ROW_LINE,
  ROW_LIST,
  ROW_NAME,
  ROW_POSTER,
  ROW_PROGRESS,
} from "./up-next-card-styles";

/** *Keep watching* on the loading screen: its heading's line and five rows, whatever the
 *  library holds. Each line stands in the box the row's own line has, so it grows with the
 *  browser's font as the page's row does. */
export function LoadingRows() {
  return (
    <div className="px-gutter pt-5 lg:px-0">
      <div className="flex min-h-11 items-center">
        <Block className="h-6 w-40" />
      </div>
      <ul className={ROW_LIST}>
        {WIDTHS.map((width) => (
          <li key={width} className={ROW}>
            <PosterBlock className={ROW_POSTER} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className={`flex h-[1lh] items-center ${ROW_NAME}`}>
                <Block className="h-4 w-[44%]" />
              </span>
              <span className={`${ROW_LINE} flex items-center`}>
                <Block className={`h-3 ${width}`} />
              </span>
              <span className={ROW_PROGRESS}>
                <span className="flex h-5 w-full items-center">
                  <Block className="h-1 w-28 [--poster-radius:var(--radius-full)]" />
                </span>
              </span>
            </span>
            <Block className="mr-2 h-6.5 w-6.5 shrink-0 [--poster-radius:var(--radius-full)]" />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The episode line's width per row, so five rows do not read as one stamped five times. */
const WIDTHS = ["w-[70%]", "w-[54%]", "w-[63%]", "w-[46%]", "w-[66%]"];
