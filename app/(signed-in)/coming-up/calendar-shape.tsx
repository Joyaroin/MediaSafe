import { SECONDARY_BUTTON_COMPACT } from "@/app/buttons";
import { Block } from "@/app/skeleton";

/**
 * The room *Add to my calendar* and *Copy link* take under Coming up's heading, shared by
 * the buttons (`calendar-buttons.tsx`) and the loading screen, so the 7 days do not move
 * when the page arrives.
 */

/** As wide as the 7 days under it. The two wrap where they can't stand side by side. */
export const CALENDAR_ROW = "flex flex-wrap gap-2 px-gutter pt-2 lg:max-w-3xl";

/** A quiet button that shares a phone's width and grows taller where its words wrap. */
export const CALENDAR_BUTTON = `${SECONDARY_BUTTON_COMPACT} h-auto! min-h-11 min-w-0 shrink! flex-auto py-2 text-center lg:flex-none`;

export const ADD_LABEL = "Add to my calendar";
export const COPY_LABEL = "Copy link";

/** The two buttons' shapes: each holds its own words unseen, so it is as big as the button. */
export function CalendarButtonsLoading() {
  return (
    <div aria-hidden="true" className={`route-pending-hold ${CALENDAR_ROW}`}>
      {[ADD_LABEL, COPY_LABEL].map((label) => (
        <span key={label} data-calendar-button className={`relative ${CALENDAR_BUTTON} bg-transparent!`}>
          <span className="invisible">{label}</span>
          <Block className="absolute! inset-0 [--poster-radius:var(--radius-5)]" />
        </span>
      ))}
    </div>
  );
}
