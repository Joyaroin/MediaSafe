import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { announceScreenChange, APP_BACK_MARK_MS, markAppBack } from "@/app/screen-change";

/**
 * Which transition type a navigation is given as it starts (issue #649), above all the app's
 * back button's mark: the browser's own back is the same event, and must never slide.
 */

const addTransitionType = vi.hoisted(() => vi.fn());
vi.mock("react", async () => ({
  ...(await vi.importActual<typeof React>("react")),
  addTransitionType,
}));

/** The address the app is on when a navigation is announced. */
function at(pathname: string): void {
  vi.stubGlobal("window", { location: new URL(pathname, "http://app.test") });
}

/** The types the announced navigations were given. */
const types = () => addTransitionType.mock.calls.map(([type]) => type);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  // Ends any mark a test left standing.
  vi.runAllTimers();
  vi.useRealTimers();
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

  it("is given no type where the screen fades", () => {
    at("/library");
    announceScreenChange("/titles/entry-1", "push");

    expect(types()).toEqual([]);
  });
});

describe("a walk through history", () => {
  it("is given no type when it is the browser's own", () => {
    at("/you");
    announceScreenChange("http://app.test/you", "traverse");

    expect(types()).toEqual([]);
  });

  it("slides back when the app's own button marked it, from where the mark says", () => {
    markAppBack("/settings");
    // The address bar already reads the destination by now.
    at("/you");
    announceScreenChange("http://app.test/you", "traverse");

    expect(types()).toEqual(["slide-back"]);
  });

  it("fades from a title, marked or not", () => {
    markAppBack("/titles/entry-1");
    at("/library");
    announceScreenChange("http://app.test/library", "traverse");

    expect(types()).toEqual([]);
  });

  it("spends the mark once, so the browser's next back doesn't slide", () => {
    markAppBack("/settings");
    at("/you");
    announceScreenChange("http://app.test/you", "traverse");
    announceScreenChange("http://app.test/library", "traverse");

    expect(types()).toEqual(["slide-back"]);
  });

  it("slides once for a double press of the button", () => {
    markAppBack("/settings");
    markAppBack("/settings");
    at("/you");
    announceScreenChange("http://app.test/you", "traverse");

    expect(types()).toEqual(["slide-back"]);
  });

  it("drops the mark when another navigation starts first", () => {
    markAppBack("/settings");
    at("/settings");
    announceScreenChange("/titles/entry-1", "push");
    at("/you");
    announceScreenChange("http://app.test/you", "traverse");

    expect(types()).toEqual([]);
  });

  it("drops the mark when the walk never happens", () => {
    markAppBack("/settings");
    vi.advanceTimersByTime(APP_BACK_MARK_MS);
    at("/you");
    announceScreenChange("http://app.test/you", "traverse");

    expect(types()).toEqual([]);
  });

  it("still holds the mark just before it runs out", () => {
    markAppBack("/settings");
    vi.advanceTimersByTime(APP_BACK_MARK_MS - 1);
    at("/you");
    announceScreenChange("http://app.test/you", "traverse");

    expect(types()).toEqual(["slide-back"]);
  });
});
