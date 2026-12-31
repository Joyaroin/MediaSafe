import { Block } from "@/app/skeleton";
import { TIME_CHOICE_NAMES } from "./tonight-pick";

/**
 * The top of Tonight, on the screen and on the loading screen, so nothing moves when the one
 * becomes the other: the heading and its date, then *How long have you got?*'s words and its
 * four choices.
 *
 * Below `lg:` they are one under another. From `lg:` they are one line, the choices at its
 * right end: in the narrowest window there, 1024px, the longest date is still 56px short of
 * the words.
 */
export const TONIGHT_HEAD = "lg:flex lg:items-end lg:justify-between lg:gap-x-8 lg:pb-4";
export const TONIGHT_HEAD_WORDS = "px-gutter pt-5 pb-4 lg:shrink-0 lg:p-0";

export const CHOICE_QUESTION = "How long have you got?";
/** A choice is a `36px` pill in a `44px` target, and it is the pill's foot that stands level with
 *  the date's. */
export const CHOICE_BOX =
  "pb-4 lg:-mb-1 lg:flex lg:min-w-0 lg:items-center lg:gap-x-3 lg:pb-0";
export const CHOICE_WORDS = "px-gutter text-meta leading-5 text-dim lg:shrink-0 lg:px-0";
/** The choices scroll sideways where they don't fit. The padding, taken back by the margins, is
 *  room for a pill's focus ring, which a scroller would clip. */
export const CHOICE_SCROLLER =
  "-mt-0.5 -mb-1 overflow-x-auto py-1 [scrollbar-width:none] lg:-mx-1.5 lg:-mt-1 lg:min-w-0";
export const CHOICE_ROW = "flex w-max gap-1.5 px-gutter lg:gap-2 lg:px-1.5";
/** A pill is as wide as it is when picked, its words at 600, so a press moves none of the others.
 *  Below `lg:` its sides are `10px`, where a chip's are `14px`: the four fit a 390px window. */
export const CHOICE_LABEL =
  "max-lg:-mx-1 flex flex-col items-center whitespace-nowrap after:invisible after:h-0 after:overflow-hidden after:font-semibold after:content-[attr(data-label)]";

/** The time choice's place on the loading screen: its words, and a block for each pill
 *  (`library/chip.tsx`), as wide as its label makes it. */
export function LoadingChoice() {
  return (
    <div aria-hidden="true" className={`route-pending-hold ${CHOICE_BOX}`}>
      <p className={CHOICE_WORDS}>{CHOICE_QUESTION}</p>
      <div className={CHOICE_SCROLLER}>
        <div data-loading-choice="" className={CHOICE_ROW}>
          {Object.values(TIME_CHOICE_NAMES).map((label) => (
            <span key={label} className="flex h-11 items-center">
              <span className="relative flex h-9 items-center px-3.5 text-item">
                <span data-label={label} className={`invisible ${CHOICE_LABEL}`}>
                  {label}
                </span>
                <Block className="absolute! inset-0 rounded-[var(--radius-full)]" />
              </span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
