import { Block, PosterBlock } from "@/app/skeleton";

/** Rows of dates on a loading screen, in the shape `ComingUpRow` draws: one for each width the
 *  title's line is given. */
export function LoadingDateRows({ widths }: { widths: readonly string[] }) {
  return (
    <ul>
      {widths.map((width) => (
        <li
          key={width}
          className="flex items-center gap-3 py-3 not-last:border-b not-last:border-hair"
        >
          <span className="flex w-9 shrink-0 flex-col items-center gap-1.5">
            <Block className="h-5 w-6" />
            <Block className="h-3 w-7" />
          </span>
          <PosterBlock className="w-12 shrink-0" />
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <Block className={`h-4 ${width}`} />
            <Block className="h-3 w-[34%]" />
          </span>
        </li>
      ))}
    </ul>
  );
}

/** *Coming up* on Tonight's loading screen: its heading's line and five rows, whatever the
 *  library holds. */
export function LoadingDates() {
  return (
    <div className="px-gutter pt-5 lg:px-0 xl:pt-0">
      <div className="flex min-h-11 items-center">
        <Block className="h-6 w-40" />
      </div>
      <LoadingDateRows widths={WIDTHS} />
    </div>
  );
}

const WIDTHS = ["w-[58%]", "w-[44%]", "w-[66%]", "w-[50%]", "w-[61%]"];
