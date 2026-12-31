import { SECONDARY_BUTTON_COMPACT } from "@/app/buttons";

export const ALL_PUT_AWAY_TITLE = "That's everything for tonight";

/** The put-away line goes under the all-away panel when there's no pick. */
export function TonightPutAway({ count, bringBack }: { count: number; bringBack: () => void }) {
  if (count === 0) return null;
  return (
    <div className="mx-gutter mt-5 flex flex-wrap items-center gap-x-3 gap-y-1 lg:mx-0">
      <p className="text-note text-dim">{count} put away until tomorrow</p>
      <button data-bring-back="" type="button" onClick={bringBack} className={SECONDARY_BUTTON_COMPACT}>
        Bring back
      </button>
    </div>
  );
}
