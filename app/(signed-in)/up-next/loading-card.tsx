import { Block } from "@/app/skeleton";

/**
 * The pick's card's place and size, on the screen and on the loading screen: inset like the
 * rows below `lg:`, and `100svh - 262px` high, between 340 and 500px. From `lg:` it is
 * `54svh`, between 360 and 480px. A card grows past that only if its words need more
 * (spec #722 §3).
 */
export const PICK_CARD_SHAPE =
  "mx-gutter flex min-h-[clamp(340px,calc(100svh-262px),500px)] flex-col justify-end rounded-[var(--radius-6)] lg:mx-0 lg:min-h-[clamp(360px,54svh,480px)]";

/** The pick's card on the loading screen: its words' and buttons' places. */
export function LoadingCard() {
  return (
    <div className={`pending-card gap-3 px-5 pt-6 pb-5 lg:px-8 lg:pb-8 ${PICK_CARD_SHAPE}`}>
      <Block className="h-3 w-16" />
      <Block className="h-11 w-[70%] lg:h-16 lg:w-[40%]" />
      <Block className="h-4 w-[45%] lg:w-[25%]" />
      <div className="grid grid-cols-2 gap-2.5 lg:w-[362px]">
        <Block className="h-12 rounded-[var(--radius-5)]" />
        <Block className="h-12 rounded-[var(--radius-5)]" />
      </div>
    </div>
  );
}
