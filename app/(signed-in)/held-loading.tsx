"use client";

import { use } from "react";

import type { DestinationHref } from "../destinations";
import { loadingWaitFor } from "../loading-wait";

export function HeldLoading({
  tab,
  children,
}: {
  readonly tab: DestinationHref;
  readonly children: React.ReactNode;
}) {
  const wait = loadingWaitFor(tab);
  if (wait !== null) use(wait);

  /* No element goes round the screen: React slides or fades a `NavTransition`'s content in by
     the elements directly under it, and not at all where one stands above the `NavTransition`.
     So this marker stands beside the screen. */
  return (
    <>
      <span hidden data-tab-loading={tab} data-tab-loading-waited={wait ? "" : undefined} />
      {children}
    </>
  );
}
