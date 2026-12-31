import { WatchCredit } from "@/app/(signed-in)/library/title-credits";

/**
 * Where to watch's credit to JustWatch, at the foot (spec #722 §1), in the title page's words.
 *
 * **Shown whenever the pick or a row can show a service**, which is whenever their place is on
 * the screen: the parent is asked, in CSS, whether it holds one. So it is right on the first
 * paint, and goes with the last place.
 */
export function TonightCredit() {
  return (
    <div
      data-tonight-credit=""
      className="hidden px-gutter lg:px-0 [:has([data-pick-service],[data-row-service])>&]:block"
    >
      <WatchCredit />
    </div>
  );
}
