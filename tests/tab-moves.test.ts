import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { DestinationHref } from "@/app/destinations";
import { startLoadingWait } from "@/app/loading-wait";
import { TabMovesProvider, useTabMoves, type TabMove } from "@/app/tab-moves";

/**
 * A press on a tab still on its way (#835's rule 4, #836's lost loads): nothing for the first
 * 5 seconds after the press that started the move, and from then the tab loaded as a new page.
 * The screen and the pressed tab are the test's to say, since React's own half needs a browser:
 * `tests/e2e/tab-loading.spec.ts` presses the same there.
 */

const app = vi.hoisted(() => ({
  pathname: "/up-next",
  pressed: null as TabMove | null,
}));
const startTonightOver = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ usePathname: () => app.pathname }));
vi.mock("@/app/use-up-next-repress", () => ({ useUpNextRepress: () => startTonightOver }));
vi.mock("react", async () => ({
  ...(await vi.importActual<typeof React>("react")),
  startTransition: (run: () => void) => run(),
  useOptimistic: () => [app.pressed, (move: TabMove) => void (app.pressed = move)],
}));

const load = vi.fn();
/** Whether the router's loading screen for the tab is on the screen. */
let reading = false;

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(app, { pathname: "/up-next", pressed: null });
  reading = false;
  vi.stubGlobal("window", { location: { assign: load } });
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("document", { querySelector: () => (reading ? {} : null) });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

/** Presses the tab on a bar just drawn, as Next's `Link` does: the router is told of it only
 *  where the press is let through. Returns whether it was. */
function press(href: DestinationHref): boolean {
  let moves!: ReturnType<typeof useTabMoves>;
  const Bar = () => {
    moves = useTabMoves();
    return null;
  };
  renderToStaticMarkup(createElement(TabMovesProvider, null, createElement(Bar)));
  let through = true;
  moves.navigate(href, { preventDefault: () => void (through = false) });
  if (through) startLoadingWait(app.pathname, href, "push");
  return through;
}

function arrives(href: DestinationHref): void {
  Object.assign(app, { pathname: href, pressed: null });
}

it("does nothing at 4,999 ms, and loads the tab once at 5,001", () => {
  expect(press("/library")).toBe(true);
  vi.advanceTimersByTime(4_999);
  expect(press("/library")).toBe(false);
  expect(load).not.toHaveBeenCalled();

  vi.advanceTimersByTime(2);
  expect(press("/library")).toBe(false);
  expect(load.mock.calls).toEqual([["/library"]]);
});

it.each([
  ["another tab", "/you"],
  ["the same tab, called off between", "/library"],
] as const)("counts the 5 seconds again for a move to %s", (_, next) => {
  press("/library");
  vi.advanceTimersByTime(4_000);
  if (next === "/library") {
    press("/up-next");
    app.pressed = null;
  }
  expect(press(next)).toBe(true);
  vi.advanceTimersByTime(4_999);
  press(next);
  expect(load).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2);
  press(next);
  expect(load.mock.calls).toEqual([[next]]);
});

it("loads nothing once the page is there, however late the press", () => {
  press("/library");
  vi.advanceTimersByTime(3_000);
  arrives("/library");
  vi.advanceTimersByTime(60_000);
  press("/library");
  expect(load).not.toHaveBeenCalled();

  // Tonight's own second press stays its restart.
  press("/up-next");
  arrives("/up-next");
  vi.advanceTimersByTime(60_000);
  expect(press("/up-next")).toBe(false);
  expect(startTonightOver).toHaveBeenCalledOnce();
  expect(load).not.toHaveBeenCalled();
});

it("counts for the router's loading screen too, which ends the move and not the wait", () => {
  press("/library");
  vi.advanceTimersByTime(1_000);
  arrives("/library");
  reading = true;
  vi.advanceTimersByTime(3_999);
  expect(press("/library")).toBe(false);
  expect(load).not.toHaveBeenCalled();
  vi.advanceTimersByTime(2);
  expect(press("/library")).toBe(false);
  expect(load.mock.calls).toEqual([["/library"]]);
});

it("loads nothing with no connection: that would end on the browser's error page", () => {
  press("/library");
  vi.advanceTimersByTime(60_000);
  vi.stubGlobal("navigator", { onLine: false });
  expect(press("/library")).toBe(false);
  expect(load).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { onLine: true });
  press("/library");
  expect(load).toHaveBeenCalledOnce();
});
