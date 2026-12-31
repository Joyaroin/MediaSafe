import { Block } from "@/app/skeleton";

/** *How long have you got?*'s words and the box they and its choices stand in, on the screen
 *  and on the loading screen, so nothing moves when the one becomes the other. */
export const CHOICE_QUESTION = "How long have you got?";
export const CHOICE_BOX = "pb-4";
/* A whole-pixel line, so the card under it stands on a whole pixel: `keep-off-the-pick.ts`
   measures the card's buttons in whole pixels. */
export const CHOICE_WORDS = "px-gutter text-meta leading-5 text-dim lg:px-0";
/** The track's place: as wide as the screen's words on a phone, `28rem` at most from `lg:`. */
export const CHOICE_TRACK = "px-gutter lg:max-w-[28rem] lg:px-0";

/** The time choice's place on the loading screen: the track is `44px` choices and `4px`
 *  round them (`app/segmented.tsx`). */
export function LoadingChoice() {
  return (
    <div className={CHOICE_BOX}>
      <p className={CHOICE_WORDS}>{CHOICE_QUESTION}</p>
      <div className={`mt-1.5 ${CHOICE_TRACK}`}>
        <Block className="h-13 w-full rounded-[var(--radius-5)]" />
      </div>
    </div>
  );
}
