"use client";

import { useCallback, useEffect, useState } from "react";

import { keepBeenAWhile, onUpNextRestart, rememberedBeenAWhile } from "@/app/restoration-memory";

/**
 * Whether a list's section is still drawn: while it has rows, and while its last row is
 * closing. A section taken away with its last row would take the row's close and its
 * poster's flight with it. `closed` is the list's `AnimatePresence`'s `onExitComplete`.
 *
 * A `folded` list draws no rows, so none is closing: with none standing its section goes at
 * once.
 */
export function useSectionOpen(
  rows: number,
  folded = false,
): {
  readonly open: boolean;
  closed(): void;
} {
  const [open, setOpen] = useState(rows > 0);
  if (rows > 0 && !open) setOpen(true);
  if (rows === 0 && folded && open) setOpen(false);
  return {
    open: rows > 0 || (open && !folded),
    closed() {
      if (rows === 0) setOpen(false);
    },
  };
}

/**
 * Whether the reader has *Been a while* open (#778): closed on a fresh load and the server's
 * render, as it was left after a title and Back (`app/restoration.ts`), and closed again by
 * *Tonight*'s own tab.
 */
export function useBeenAWhileOpen(): readonly [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(rememberedBeenAWhile);
  useEffect(() => onUpNextRestart(() => setOpen(false)), []);
  const keep = useCallback((next: boolean) => {
    keepBeenAWhile(next);
    setOpen(next);
  }, []);
  return [open, keep];
}
