import { Block, SkeletonRegion } from "@/app/skeleton";
import { HERO_POSTER_PLACE, HERO_WORDS_PLACE } from "./hero-poster-measure";

/**
 * The title page while it reads — laid out as `title-hero.tsx` lays out the hero, with the
 * poster in the same place (`hero-poster-measure.ts`), so the poster a growing copy lands on
 * is already where the hero will put it, and the words arrive into the space its blocks held
 * (UI overhaul).
 *
 * It used to be a poster beside three bars under the back bar, top-aligned, while the hero
 * sits lower over its backdrop — so the poster moved a second time when the read resolved.
 */
export function TitleHeroSkeleton({ poster }: { readonly poster: React.ReactNode }) {
  return (
    <>
      <div className="relative grid">
        <div className={HERO_POSTER_PLACE}>{poster}</div>
        <div className={HERO_WORDS_PLACE}>
          {/* The one live region — *Reading* is said once for the page. */}
          <SkeletonRegion className="gap-2.5 pb-1">
            <Block className="h-12 w-[80%]" />
            <Block className="h-3 w-[45%]" />
            <Block className="h-6 w-20 [--poster-radius:var(--radius-full)]" />
          </SkeletonRegion>
        </div>
      </div>

      <div
        aria-hidden="true"
        className="route-pending-hold mt-4 flex flex-col gap-3.5 px-gutter lg:px-10"
      >
        <div className="flex gap-2 lg:max-w-[480px]">
          <Block className="h-12 flex-1 [--poster-radius:var(--radius-5)]" />
          <Block className="h-12 w-12 [--poster-radius:var(--radius-5)]" />
          <Block className="h-12 w-12 [--poster-radius:var(--radius-5)]" />
        </div>
        {/* Where to watch: its line's height, a logo and a name. */}
        <div className="flex h-11 items-center gap-2.5">
          <Block className="h-10 w-10" />
          <Block className="h-3 w-24" />
        </div>
        <div className="flex max-w-[62ch] flex-col gap-2">
          <Block className="h-3 w-full" />
          <Block className="h-3 w-[92%]" />
          <Block className="h-3 w-[64%]" />
        </div>
      </div>
    </>
  );
}
