import { BackBar } from "@/app/(signed-in)/back-bar";
import { TitleHeroSkeleton } from "@/app/(signed-in)/library/title-hero-skeleton";
import { PendingTitlePoster } from "./pending-poster";
import { NavTransition } from "../../nav-transition";

/**
 * A title's own page, pending — the hero's own layout (`title-hero-skeleton.tsx`), with the
 * carried poster already in its final place.
 *
 * The poster is **outside** the held region, deliberately: it is where a growing copy lands
 * (`app/poster-flight.ts`), while the blocks beside it wait out `--dur-pending-hold` like
 * every route's (#301). A fast read never shows them.
 */
export default function TitleDetailLoading() {
  return (
    <NavTransition>
      <main className="relative -mt-3 flex w-full flex-1 flex-col lg:mt-0">
        <BackBar overArtwork />
        <TitleHeroSkeleton poster={<PendingTitlePoster />} />
      </main>
    </NavTransition>
  );
}
