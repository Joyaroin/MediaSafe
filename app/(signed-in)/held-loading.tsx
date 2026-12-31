"use client";

import { createContext, use } from "react";

import type { DestinationHref } from "../destinations";
import { giveSlideAgain, loadingWaitFor } from "../loading-wait";

/** Set where the app draws a tab's loading screen itself (`tab-screen.tsx`): it has waited
 *  already, so neither the screen nor its blocks wait again. */
export const DrawnByApp = createContext(false);

export function HeldLoading({
  tab,
  children,
}: {
  readonly tab: DestinationHref;
  readonly children: React.ReactNode;
}) {
  const drawnByApp = use(DrawnByApp);
  const wait = drawnByApp ? null : loadingWaitFor(tab);
  if (wait !== null) {
    use(wait);
    giveSlideAgain(tab);
  }
  const waited = drawnByApp || wait !== null;

  /* No element goes round the screen: React slides or fades a `NavTransition`'s content in by
     the elements directly under it, and not at all where one stands above the `NavTransition`.
     So this marker stands beside the screen. */
  return (
    <>
      <span hidden data-tab-loading={tab} data-tab-loading-waited={waited ? "" : undefined} />
      {children}
    </>
  );
}
