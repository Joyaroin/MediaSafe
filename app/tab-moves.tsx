"use client";

import { usePathname } from "next/navigation";
import { createContext, startTransition, use, useOptimistic } from "react";

import type { DestinationHref } from "./destinations";
import { isCurrentRoute, isTabRepress } from "./nav-route";
import { useUpNextRepress } from "./use-up-next-repress";

interface TabMoves {
  isShown: (href: DestinationHref) => boolean;
  navigate: (href: DestinationHref, event: { preventDefault: () => void }) => void;
}

const TabMovesContext = createContext<TabMoves | null>(null);

export function TabMovesProvider({ children }: { readonly children: React.ReactNode }) {
  const pathname = usePathname();
  const [shown, setShown] = useOptimistic(pathname);
  const startTonightOver = useUpNextRepress();

  function navigate(href: DestinationHref, event: { preventDefault: () => void }): void {
    if (shown === href) {
      const loading = document.querySelector(`[data-tab-loading="${href}"]:not([hidden] *)`);
      if (pathname !== href || loading !== null) {
        event.preventDefault();
        return;
      }
      if (href === "/up-next" && isTabRepress(pathname, href)) {
        event.preventDefault();
        startTonightOver();
      }
      return;
    }
    // Link calls onNavigate before starting its own transition in the same event.
    startTransition(() => setShown(href));
  }

  return (
    <TabMovesContext value={{ isShown: (href) => isCurrentRoute(shown, href), navigate }}>
      {children}
    </TabMovesContext>
  );
}

export function useTabMoves(): TabMoves {
  const moves = use(TabMovesContext);
  if (moves === null) throw new Error("The navigation bars need TabMovesProvider.");
  return moves;
}
