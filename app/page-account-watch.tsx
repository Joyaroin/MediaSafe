"use client";

import { useLayoutEffect } from "react";

import { openPageFor } from "./page-account";

/** Draws nothing. */
export function PageAccountWatch({ account }: { readonly account: string }) {
  useLayoutEffect(() => openPageFor(account), [account]);
  return null;
}
