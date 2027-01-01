"use client";

import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
} from "react";

import type { DestinationHref } from "../destinations";
import { awaitOwnLoading } from "../loading-wait";
import { announceScreenChange, runningScreenChange } from "../screen-change";
import { useTabMoves, type TabMove } from "../tab-moves";
import ComingUpLoading from "./coming-up/loading";
import { DrawnByApp } from "./held-loading";
import LibraryLoading from "./library/loading";
import { NavTransition } from "./nav-transition";
import SearchLoading from "./search/loading";
import UpNextLoading from "./up-next/loading";
import YouLoading from "./you/loading";

const LOADING: Readonly<Record<DestinationHref, ComponentType>> = {
  "/up-next": UpNextLoading,
  "/coming-up": ComingUpLoading,
  "/search": SearchLoading,
  "/library": LibraryLoading,
  "/you": YouLoading,
};

/** The pressed tab's link, on whichever bar is shown. */
function pressedTab(href: DestinationHref): HTMLAnchorElement | undefined {
  const links = document.querySelectorAll<HTMLAnchorElement>(
    `nav[aria-label="Primary"] a[href="${href}"]`,
  );
  return [...links].find((link) => link.getClientRects().length > 0);
}

/**
 * The signed-in screen, and over it the loading screen of a tab the router has drawn nothing
 * for (`app/loading-wait.ts` has the wait).
 *
 * It covers and doesn't replace: the screen being left stays mounted underneath, `inert` and
 * unseen, and the window isn't scrolled, so Back returns to the place the reader left. Nothing
 * takes the loading screen away but the end of the move: `going` turns `null` in the change
 * that brings the page, the failed screen or sign-in, and at once on a press on the tab the
 * reader is on, on another tab, or on the browser's Back.
 */
export function TabScreen({ children }: { readonly children: React.ReactNode }) {
  const { going } = useTabMoves();
  const [due, setDue] = useState<TabMove | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  const loading = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (going === null) return;
    return awaitOwnLoading(going.href, () => {
      // A transition, so that it slides or fades in as the screens do.
      startTransition(() => {
        announceScreenChange(going.href, "push");
        setDue(going);
      });
    });
  }, [going]);

  const drawn = going !== null && due === going ? going.href : null;

  useLayoutEffect(() => {
    if (drawn === null) return;
    const covered = screen.current!;
    // Before `inert`, which would drop focus from a field in there onto the page.
    if (covered.contains(document.activeElement)) {
      pressedTab(drawn)?.focus({ preventScroll: true });
    }
    covered.inert = true;

    // Unseen once the loading screen is wholly over it, so that it is what slides in over.
    let over = false;
    const hide = () => {
      if (!over) covered.style.visibility = "hidden";
    };
    const change = runningScreenChange();
    if (change === null) hide();
    else change.finished.then(hide, hide);

    // A wheel over it would scroll the screen underneath, out of sight. `touch-none` does the
    // same for a finger.
    const cover = loading.current!;
    const stay = (event: Event) => event.preventDefault();
    cover.addEventListener("wheel", stay, { passive: false });

    return () => {
      over = true;
      covered.inert = false;
      covered.style.visibility = "";
      cover.removeEventListener("wheel", stay);
    };
  }, [drawn]);

  const Loading = drawn === null ? null : LOADING[drawn];

  return (
    <div className={`flex min-w-0 flex-1 flex-col ${Loading ? "relative" : ""}`}>
      <div ref={screen} className="flex min-w-0 flex-1 flex-col pt-3 lg:pt-0">
        {children}
      </div>
      {Loading ? (
        <DrawnByApp value={true}>
          <NavTransition>
            {/* As long as the screen underneath, so that the window's height of it can stay
                with the window however far that screen is scrolled. */}
            <div data-own-loading="" className="absolute inset-0">
              <div
                ref={loading}
                className="sticky top-0 flex h-svh touch-none flex-col overflow-hidden bg-ground pt-3 lg:pt-0"
              >
                <Loading />
              </div>
            </div>
          </NavTransition>
        </DrawnByApp>
      ) : null}
    </div>
  );
}
