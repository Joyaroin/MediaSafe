import { Block, PosterBlock, SkeletonRegion } from "@/app/skeleton";
import { CalendarButtonsLoading } from "./calendar-shape";
import { ComingUpHeading } from "./coming-up-heading";
import { WeekDaysLoading } from "./week-days";
import { NavTransition } from "../nav-transition";

/**
 * Coming up, reading — its heading, the two calendar buttons' shapes, the 7 days' frames, one list heading and a screen of rows
 * in the shape `ComingUpRow` draws, so the wait is the page it becomes (`app/skeleton.tsx` has
 * the reasoning). Six rows whatever the reader holds: the layout's count, never the data's.
 */
export default function ComingUpLoading() {
  return (
    <NavTransition>
      <main className="flex w-full flex-1 flex-col">
        <ComingUpHeading />
        <CalendarButtonsLoading />
        <WeekDaysLoading />
        <div className="w-full lg:max-w-6xl">
          <SkeletonRegion className="gap-0 px-gutter lg:max-w-3xl">
            <div className="pt-3.5 pb-1.5">
              <Block className="h-6 w-28" />
            </div>
            <ul>
              {ROWS.map((width) => (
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
          </SkeletonRegion>
        </div>
      </main>
    </NavTransition>
  );
}

/** The title's width per row, so six rows do not read as one stamped six times. */
const ROWS = ["w-[52%]", "w-[40%]", "w-[61%]", "w-[46%]", "w-[56%]", "w-[44%]"];
