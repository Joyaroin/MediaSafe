"use client";

import { useState } from "react";

/**
 * Whether a list's section is still drawn: while it has rows, and while its last row is
 * closing. A section taken away with its last row would take the row's close and its
 * poster's flight with it. `closed` is the list's `AnimatePresence`'s `onExitComplete`.
 */
export function useSectionOpen(rows: number): {
  readonly open: boolean;
  closed(): void;
} {
  const [open, setOpen] = useState(rows > 0);
  if (rows > 0 && !open) setOpen(true);
  return {
    open: open || rows > 0,
    closed() {
      if (rows === 0) setOpen(false);
    },
  };
}
