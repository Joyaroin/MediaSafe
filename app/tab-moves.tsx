"use client";

import { usePathname } from "next/navigation";
import { createContext, startTransition, use, useEffect, useOptimistic, useRef } from "react";

import type { DestinationHref } from "./destinations";
import { isCurrentRoute, isTabRepress } from "./nav-route";
import { useUpNextRepress } from "./use-up-next-repress";

/** One press's move to a tab: a new object each time, so that one press is told from the last. */
export interface TabMove {
  readonly href: DestinationHref;
}

interface TabMoves {
  isShown: (href: DestinationHref) => boolean;
  navigate: (href: DestinationHref, event: { preventDefault: () => void }) => void;
  /** The move under way to a screen the reader isn't on, or `null`. */
  going: TabMove | null;
}

/** Opens a tab as a new page, past the router. */
function loadTab(href: DestinationHref): void {
  window.location.assign(href);
}

const TabMovesContext = createContext<TabMoves | null>(null);

export function TabMovesProvider({ children }: { readonly children: React.ReactNode }) {
  const pathname = usePathname();
  /* Set inside the move, so React takes it back to `null` when the move ends, whichever way. */
  const [pressed, setPressed] = useOptimistic<TabMove | null>(null);
  const shown = pressed?.href ?? pathname;
  const going = pressed !== null && pressed.href !== pathname ? pressed : null;
  const startTonightOver = useUpNextRepress();

  /* A request with no answer makes the router load the tab's address as a page of its own. Where
     that load fails too and the browser stays on this page, the move never ends, and the router
     won't load the same address again. So the app does: once the connection is back, and at a
     press on that tab after the connection was away or the router gave up (`beforeunload`). */
  const lost = useRef(false);
  useEffect(() => {
    if (going === null) return;
    lost.current = !navigator.onLine;
    const onLost = () => {
      lost.current = true;
    };
    const onOnline = () => loadTab(going.href);
    window.addEventListener("offline", onLost);
    window.addEventListener("beforeunload", onLost);
    window.addEventListener("online", onOnline);
    return () => {
      lost.current = false;
      window.removeEventListener("offline", onLost);
      window.removeEventListener("beforeunload", onLost);
      window.removeEventListener("online", onOnline);
    };
  }, [going]);

  function isShown(href: DestinationHref): boolean {
    return isCurrentRoute(shown, href);
  }

  function navigate(href: DestinationHref, event: { preventDefault: () => void }): void {
    if (isShown(href)) {
      const loading = document.querySelector(`[data-tab-loading="${href}"]:not([hidden] *)`);
      if (shown !== pathname || loading !== null) {
        event.preventDefault();
        if (lost.current) loadTab(href);
        return;
      }
      if (href === "/up-next" && isTabRepress(pathname, href)) {
        event.preventDefault();
        startTonightOver();
        return;
      }
    }
    if (shown === href) return;

    // Link calls onNavigate before starting its own transition in the same event.
    startTransition(() => setPressed({ href }));
  }

  return (
    <TabMovesContext value={{ isShown, navigate, going }}>
      {children}
    </TabMovesContext>
  );
}

export function useTabMoves(): TabMoves {
  const moves = use(TabMovesContext);
  if (moves === null) throw new Error("The bars and the screen need TabMovesProvider.");
  return moves;
}
