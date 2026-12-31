import { Block, SkeletonRegion } from "@/app/skeleton";
import { LoadingDateRows } from "../up-next/loading-dates";
import { CalendarButtonsLoading } from "./calendar-shape";
import { ComingUpHeading } from "./coming-up-heading";
import { WeekDaysLoading } from "./week-days";
import { HeldLoading } from "../held-loading";
import { NavTransition } from "../nav-transition";

/**
 * Coming up, reading — its heading, the two calendar buttons' shapes, the 7 days' frames, one list heading and a screen of rows
 * in the shape `ComingUpRow` draws, so the wait is the page it becomes (`app/skeleton.tsx` has
 * the reasoning). Six rows whatever the reader holds: the layout's count, never the data's.
 */
export default function ComingUpLoading() {
  return (
    <HeldLoading tab="/coming-up">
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
              <LoadingDateRows widths={ROWS} />
            </SkeletonRegion>
          </div>
        </main>
      </NavTransition>
    </HeldLoading>
  );
}

/** The title's width per row, so six rows do not read as one stamped six times. */
const ROWS = ["w-[52%]", "w-[40%]", "w-[61%]", "w-[46%]", "w-[56%]", "w-[44%]"];
