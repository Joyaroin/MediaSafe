"use client";

import {
  startTransition,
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

/** A tab's link, on whichever bar is shown. */
function barLink(which: string): HTMLAnchorElement | undefined {
  const links = document.querySelectorAll<HTMLAnchorElement>(`nav[aria-label="Primary"] a${which}`);
  return [...links].find((link) => link.getClientRects().length > 0);
}

/** What the loading screen never covers (#866): a modal dialog, a menu, a selection in Library. */
const OPEN = "dialog[open], :popover-open, nav[data-open]";

/**
 * The signed-in screen, and over it the loading screen of a tab the router has drawn nothing
 * for (`app/loading-wait.ts` has the wait).
 *
 * It covers and doesn't replace: the screen being left stays mounted underneath, `inert` and
 * unseen, and the window isn't scrolled, so Back returns to the place the reader left. Nothing
 * takes the loading screen away but the end of the move: `going` turns `null` in the change
 * that brings the page, the failed screen or sign-in, and at once on a press on the tab the
 * reader is on, on another tab, or on the browser's Back.
 *
 * Nothing is drawn over something open on the screen: it is drawn once that has closed.
 */
export function TabScreen({ children }: { readonly children: React.ReactNode }) {
  const { going } = useTabMoves();
  const [due, setDue] = useState<TabMove | null>(null);
  const screen = useRef<HTMLDivElement>(null);
  const loading = useRef<HTMLDivElement>(null);
  /** Whether something was open when the loading screen of the latest move was due. */
  const heldBack = useRef(false);

  // A layout effect, so that the watch is over in the change that ends the move, before it
  // can see what was open go.
  useLayoutEffect(() => {
    if (going === null) {
      // A page that takes what was open with it takes the focus too.
      if (heldBack.current && document.activeElement === document.body) {
        barLink('[aria-current="page"]')?.focus({ preventScroll: true });
      }
      return;
    }
    heldBack.current = false;
    let watch: MutationObserver | undefined;
    const stop = awaitOwnLoading(going.href, () => {
      const covered = screen.current!;
      // A transition, so that it slides or fades in as the screens do.
      const draw = () =>
        startTransition(() => {
          announceScreenChange(going.href, "push");
          setDue(going);
        });
      if (covered.querySelector(OPEN) === null) return draw();
      heldBack.current = true;
      // Whatever closes it changes the screen: an attribute, or the element itself.
      watch = new MutationObserver(() => {
        if (covered.querySelector(OPEN) !== null) return;
        watch!.disconnect();
        draw();
      });
      watch.observe(covered, { subtree: true, childList: true, attributes: true });
    });
    return () => {
      stop();
      watch?.disconnect();
    };
  }, [going]);

  const drawn = going !== null && due === going ? going.href : null;

  useLayoutEffect(() => {
    if (drawn === null) return;
    const covered = screen.current!;
    // Before `inert`, which would drop focus from a field in there onto the page. What was
    // open may have left it there already.
    const focused = document.activeElement;
    if (covered.contains(focused) || (heldBack.current && focused === document.body)) {
      barLink(`[href="${drawn}"]`)?.focus({ preventScroll: true });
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
