"use client";

import { useRef } from "react";

/**
 * One of the 7 days as a button: a press brings that day's first row to just under the top
 * of the screen, or as near as the page scrolls, and gives the focus to the row's link.
 *
 * It is a form's button rather than an `onClick` so that a press made before the page has
 * hydrated is not lost: React keeps a form's submit and runs `action` once it can.
 */
export function DayPress({
  day,
  label,
  className,
  children,
}: {
  /** `YYYY-MM-DD`, the `data-day` of the rows it goes to (`upcoming-row.tsx`). */
  day: string;
  label: string;
  className: string;
  children: React.ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);

  return (
    <form ref={form} className="h-full" action={() => showDay(form.current, day)}>
      <button type="submit" aria-label={label} className={className}>
        {children}
      </button>
    </form>
  );
}

function showDay(from: Element | null, day: string): void {
  // The first in the list's order. Looked for in this screen's own `main`, since React can
  // hold another while a page streams.
  const row = from?.closest("main")?.querySelector<HTMLElement>(`li[data-day="${day}"]`);
  const link = row?.querySelector("a");
  if (!row || !link) return;

  // A row still rising is drawn below its place.
  for (const rise of row.getAnimations()) rise.finish();

  // The offline banner sticks to the top of the screen. It has no height while online.
  const banner = document.querySelector(".offline-banner-transition");
  const covered = banner?.getBoundingClientRect().height ?? 0;
  row.style.scrollMarginTop = `calc(${covered}px + 0.75rem)`;

  link.focus({ preventScroll: true });
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  row.scrollIntoView({ block: "start", behavior: still ? "instant" : "smooth" });
}
