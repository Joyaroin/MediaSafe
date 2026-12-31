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

  return (
    <div className="contents" data-tab-loading={tab} data-tab-loading-waited={wait ? "" : undefined}>
      {children}
    </div>
  );
}
