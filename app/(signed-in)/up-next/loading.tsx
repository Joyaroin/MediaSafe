import { Block, SkeletonRegion } from "@/app/skeleton";
import { LoadingCard } from "./loading-card";
import { LoadingChoice, TONIGHT_HEAD, TONIGHT_HEAD_WORDS } from "./loading-choice";
import { LoadingDates } from "./loading-dates";
import { LoadingRows } from "./loading-rows";
import { LoadingShelf } from "./loading-shelf";
import { BESIDE_DATES } from "./tonight-coming-up";
import { UpNextHeading } from "./up-next-heading";
import { HeldLoading } from "../held-loading";
import { NavTransition } from "../nav-transition";

/**
 * Tonight, reading — the page it becomes (`app/skeleton.tsx` has the reasoning): the
 * heading where the page draws it, a line's room for the date, then each part from a file of
 * its own. The layout's shape, never the data's.
 */
export default function UpNextLoading() {
  return (
    <NavTransition>
      <HeldLoading tab="/up-next">
        <main className="flex w-full flex-1 flex-col">
          <div className="w-full pb-8 lg:max-w-6xl lg:px-10 lg:pt-8">
            <div className={TONIGHT_HEAD}>
              <div className={TONIGHT_HEAD_WORDS}>
                <UpNextHeading />
                {/* `text-meta`'s own line box, as the page's date has. */}
                <div className="mt-1 flex h-[1lh] items-center text-meta" aria-hidden="true">
                  <Block className="h-3 w-40" />
                </div>
              </div>
              <LoadingChoice />
            </div>
            <SkeletonRegion className="gap-0">
              <div className={BESIDE_DATES}>
                <div className="min-w-0">
                  <LoadingCard />
                  <LoadingRows />
                  <LoadingShelf />
                </div>
                <LoadingDates />
              </div>
            </SkeletonRegion>
          </div>
        </main>
      </HeldLoading>
    </NavTransition>
  );
}
