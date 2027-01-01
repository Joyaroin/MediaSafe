import { readFileSync } from "node:fs";

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  announceScreenChange,
  APP_BACK_LIMIT_MS,
  holdScreensStill,
  keepScreenChange,
  runningScreenChange,
  takeOwnPopstate,
  walkBack,
} from "@/app/screen-change";

/**
 * How a navigation gets its movement (issue #649): the transition type a link's or the
 * router's is given as it starts, and the transition the app's back button runs round its
 * own walk through history, with every way that walk can end. Also the hold a growing poster
 * puts on view transitions (#699), and which change of screen is under way (#813).
 */

const addTransitionType = vi.hoisted(() => vi.fn());
vi.mock("react", async () => ({
  ...(await vi.importActual<typeof React>("react")),
  addTransitionType,
}));

const given = () => addTransitionType.mock.calls.map(([type]) => type as string);
const types = () => given().filter((type) => !type.startsWith("turn-"));

/** A window `width` wide that answers the app's one question about it. `lg:` is 1024. */
function at(pathname: string, width = 390): void {
  vi.stubGlobal("window", {
    location: new URL(pathname, "http://app.test"),
    matchMedia: (query: string) => ({ matches: query === "(width < 64rem)" && width < 1024 }),
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  addTransitionType.mockClear();
});

describe("a navigation by a link or the router", () => {
  it("is typed from the address it is on and the one it goes to", () => {
    at("/up-next");
    announceScreenChange("/library", "push");
    at("/library");
    announceScreenChange("/coming-up", "replace");

    expect(types()).toEqual(["slide-forward", "slide-back"]);
  });

  it("reads past a query to the screen itself", () => {
    at("/lists/list-1");
    announceScreenChange("/library?view=lists", "push");

    expect(types()).toEqual(["slide-back"]);
  });

  it("is given no type from `lg:`, where every change fades", () => {
    at("/up-next", 1024);
    announceScreenChange("/library", "push");
    at("/library", 1360);
    announceScreenChange("/coming-up", "replace");

    expect(types()).toEqual([]);
  });

  it("is given no type where the screen fades", () => {
    at("/library");
    announceScreenChange("/titles/entry-1", "push");

    expect(types()).toEqual([]);
  });

  it("is given no type for a walk through history, whoever started it", () => {
    at("/settings");
    announceScreenChange("http://app.test/you", "traverse");

    expect(types()).toEqual([]);
  });
});

describe("a slide kept for a move that waits", () => {
  it("is given again after everything drawn, until it is there or stopped", () => {
    at("/up-next");
    let drawn!: () => void;
    const body = {};
    vi.stubGlobal("document", { body });
    const observe = vi.fn();
    vi.stubGlobal(
      "MutationObserver",
      class {
        constructor(callback: () => void) {
          drawn = callback;
        }
        observe = observe;
        disconnect() {
          drawn = () => {};
        }
      },
    );
    const { again, stop } = keepScreenChange("/library", "push");
    expect(observe).toHaveBeenCalledWith(body, expect.objectContaining({ subtree: true }));
    expect(types()).toEqual([]);
    drawn();
    again();
    expect(types()).toEqual(["slide-forward", "slide-forward"]);
    // One move, so one turn however often its type is given.
    expect(new Set(given()).size).toBe(2);

    // Library is drawn, and more of it after that: that doesn't slide.
    at("/library");
    drawn();
    again();
    expect(types()).toHaveLength(2);
    at("/up-next");
    stop();
    drawn();
    expect(types()).toHaveLength(2);
  });
});

describe("holding the screens still while a poster grows", () => {
  /** A browser with view transitions, which are its prototype's and not the page's own. */
  function browser() {
    const native = vi.fn();
    const document = Object.create({ startViewTransition: native }) as Partial<Document>;
    vi.stubGlobal("document", document);
    return { document, native };
  }

  it("takes view transitions away below `lg:`, and gives them back", () => {
    at("/library");
    const { document, native } = browser();
    const release = holdScreensStill();

    expect(document.startViewTransition).toBeUndefined();
    release!();
    expect(document.startViewTransition).toBe(native);
    expect(Object.hasOwn(document, "startViewTransition")).toBe(false);
  });

  it("leaves them alone from `lg:`, where the screen still fades", () => {
    at("/library", 1024);
    const { document, native } = browser();

    expect(holdScreensStill()).toBeNull();
    expect(document.startViewTransition).toBe(native);
  });
});

describe("the change of screen under way", () => {
  const change = {} as ViewTransition;

  it("is the browser's `activeViewTransition`", () => {
    vi.stubGlobal("document", { activeViewTransition: change });
    expect(runningScreenChange()).toBe(change);
  });

  it("is React's own, where the browser has no `activeViewTransition`", () => {
    vi.stubGlobal("document", { __reactViewTransition: change });
    expect(runningScreenChange()).toBe(change);
  });

  it("is none where nothing has started one, and once React's is over", () => {
    vi.stubGlobal("document", {});
    expect(runningScreenChange()).toBeNull();
    vi.stubGlobal("document", { activeViewTransition: null, __reactViewTransition: null });
    expect(runningScreenChange()).toBeNull();
  });

  /* The name is React's own. If an upgrade renames it, a browser with no
     `activeViewTransition` stops waiting for a screen's fade, and nothing throws. */
  it("is noted by the React that Next puts in the app", () => {
    const react = readFileSync(
      "node_modules/next/dist/compiled/react-dom/cjs/react-dom-client.production.js",
      "utf8",
    );
    expect(react).toContain("ownerDocument.__reactViewTransition = transition;");
  });
});

describe("the app's back button", () => {
  /** A document and a history that record, with a screen that a walk can replace. */
  function browser({ transitions = true } = {}) {
    let screen: object = {};
    let redrawn: () => void = () => {};
    let finish!: () => void;
    const dataset: Record<string, string> = {};
    const seen: string[] = [];
    const skipTransition = vi.fn(() => finish());
    const back = vi.fn();
    const startViewTransition = vi.fn((update: () => Promise<void>) => {
      seen.push(dataset.appBack);
      const finished = new Promise<void>((resolve) => (finish = resolve));
      void update();
      return { ready: Promise.resolve(), finished, skipTransition };
    });
    vi.stubGlobal("history", { back });
    vi.stubGlobal("document", {
      documentElement: { dataset },
      body: {},
      querySelector: () => screen,
      startViewTransition: transitions ? startViewTransition : undefined,
    });
    vi.stubGlobal(
      "MutationObserver",
      class {
        constructor(callback: () => void) {
          redrawn = callback;
        }
        observe() {}
        disconnect() {
          redrawn = () => {};
        }
      },
    );
    return {
      dataset,
      seen,
      back,
      skipTransition,
      startViewTransition,
      /** The walk draws the screen gone back to. */
      arrive() {
        screen = {};
        redrawn();
      },
      /** The transition's animations end. */
      async end() {
        finish();
        await vi.advanceTimersByTimeAsync(0);
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    at("/settings");
  });

  afterEach(async () => {
    await vi.advanceTimersByTimeAsync(APP_BACK_LIMIT_MS);
    takeOwnPopstate();
    vi.useRealTimers();
  });

  it("walks inside a transition that slides back, and clears its mark at the end", async () => {
    const page = browser();
    walkBack("back");

    expect(page.back).toHaveBeenCalledTimes(1);
    expect(page.seen).toEqual(["slide-back"]);
    // Not until the walk has drawn: the screen left and the one gone back to are named apart.
    expect(page.dataset.appDrawn).toBeUndefined();
    page.arrive();
    expect(page.dataset.appBack).toBe("slide-back");
    expect(page.dataset.appDrawn).toBe("");
    await page.end();
    expect(page.dataset).toEqual({});
    expect(page.skipTransition).not.toHaveBeenCalled();
  });

  it("is the change under way until it ends, in a browser with no `activeViewTransition`", async () => {
    const page = browser();
    walkBack("back");

    expect(runningScreenChange()).toBe(page.startViewTransition.mock.results[0]!.value);
    page.arrive();
    expect(runningScreenChange()).not.toBeNull();
    await page.end();
    expect(runningScreenChange()).toBeNull();
  });

  it("fades from `lg:`, where nothing slides, and still walks", async () => {
    at("/settings", 1024);
    const page = browser();
    walkBack("back");

    expect(page.back).toHaveBeenCalledTimes(1);
    expect(page.seen).toEqual(["screen-fade"]);
    page.arrive();
    await page.end();
    expect(page.dataset).toEqual({});
  });

  it("fades where the direction is a fade", async () => {
    const page = browser();
    walkBack("fade");

    expect(page.seen).toEqual(["screen-fade"]);
    page.arrive();
    await page.end();
  });

  it("claims its own walk's popstate, once", async () => {
    const page = browser();
    walkBack("back");

    expect(takeOwnPopstate()).toBe(true);
    expect(takeOwnPopstate()).toBe(false);
    page.arrive();
    await page.end();
  });

  it("walks once for a double press", async () => {
    const page = browser();
    walkBack("back");
    walkBack("back");

    expect(page.back).toHaveBeenCalledTimes(1);
    page.arrive();
    await page.end();
  });

  it("moves nothing and lets go when the walk never happens", async () => {
    const page = browser();
    walkBack("back");

    await vi.advanceTimersByTimeAsync(APP_BACK_LIMIT_MS - 1);
    expect(page.skipTransition).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    expect(page.skipTransition).toHaveBeenCalledTimes(1);
    expect(page.dataset).toEqual({});
    expect(runningScreenChange()).toBeNull();
    // The browser's next back is not taken for the button's, and the button works again.
    expect(takeOwnPopstate()).toBe(false);
    walkBack("back");
    expect(page.back).toHaveBeenCalledTimes(2);
    page.arrive();
    await page.end();
  });

  it("just walks where the browser has no view transitions", () => {
    const page = browser({ transitions: false });
    walkBack("back");

    expect(page.back).toHaveBeenCalledTimes(1);
    expect(page.dataset).toEqual({});
  });
});
