import { afterEach, describe, expect, it, vi } from "vitest";

import { handlePress } from "@/app/screen-change-presses";

/**
 * A press made while a screen is changing (issue #649): every way the press handler can end.
 * That a real browser lands such a press where this expects it is
 * `tests/e2e/navigation-motion.spec.ts`'s to show.
 */

/**
 * A page holding one bar link, drawn from 0 to 40 both ways, with a screen change under way.
 * `saidBy` is who says so: the browser's `activeViewTransition`, or, in a browser with none,
 * React's note of the one it started.
 */
function page({
  inert = false,
  saidBy = "browser" as "browser" | "react" | "nobody",
  ready = Promise.resolve(),
} = {}) {
  const skip = vi.fn();
  const change = { ready, skipTransition: skip };
  const click = vi.fn();
  const link = {
    click,
    closest: (selector: string) => (selector === "[inert]" ? (inert ? {} : null) : link),
    getBoundingClientRect: () => ({ left: 0, right: 40, top: 0, bottom: 40 }),
  };
  const screen = {};
  vi.stubGlobal("document", {
    querySelectorAll: () => [link],
    querySelector: () => screen,
    activeViewTransition: saidBy === "browser" ? change : undefined,
    __reactViewTransition: saidBy === "react" ? change : null,
  });

  /** An element that isn't a bar link, and holds what it is given. */
  const element = (...holds: unknown[]) => ({
    closest: () => null,
    contains: (other: unknown) => holds.includes(other),
  });
  return { link, screen, click, skip, element };
}

/** Lets what waits on a settled promise run. */
const settled = () => new Promise<void>((resolve) => setTimeout(resolve));

function press(target: unknown, more: Partial<MouseEvent> = {}): MouseEvent {
  return {
    target,
    button: 0,
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    clientX: 20,
    clientY: 20,
    ...more,
  } as unknown as MouseEvent;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a press while a screen is changing", () => {
  it("ends the change for a press on a bar link, which takes it itself", async () => {
    const { link, click, skip } = page();
    handlePress(press(link));
    await settled();

    expect(skip).toHaveBeenCalledTimes(1);
    expect(click).not.toHaveBeenCalled();
  });

  it("gives a press that fell through the bar to the link under it", async () => {
    const { link, click, skip, element } = page();
    handlePress(press(element(link)));
    await settled();

    expect(skip).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("does the same where it fell through to something the screen is inside", () => {
    const { screen, click, element } = page();
    handlePress(press(element(screen)));

    expect(click).toHaveBeenCalledTimes(1);
  });

  it("leaves a press on something drawn over the bar alone", async () => {
    const { click, skip, element } = page();
    handlePress(press(element()));

    await settled();

    expect(skip).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("leaves a press beside the bar's links alone", async () => {
    const { link, click, skip, element } = page();
    handlePress(press(element(link), { clientX: 90 }));

    await settled();

    expect(skip).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("does nothing with a bar that is inert", async () => {
    const { link, click, skip, element } = page({ inert: true });
    handlePress(press(element(link)));

    await settled();

    expect(skip).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it.each(["metaKey", "ctrlKey", "shiftKey", "altKey"] as const)(
    "leaves a press with %s to the browser",
    async (key) => {
      const { link, click, skip, element } = page();
      handlePress(press(element(link), { [key]: true }));

      await settled();

    expect(skip).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    },
  );

  it("leaves any button but the primary one alone", () => {
    const { link, click, element } = page();
    handlePress(press(element(link), { button: 1 }));

    expect(click).not.toHaveBeenCalled();
  });

  it("ends a change that isn't ready yet once it is, and not before", async () => {
    let drawn!: () => void;
    const ready = new Promise<void>((resolve) => (drawn = resolve));
    const { link, skip } = page({ ready });
    handlePress(press(link));
    await settled();

    expect(skip).not.toHaveBeenCalled();
    drawn();
    await settled();
    expect(skip).toHaveBeenCalledTimes(1);
  });

  it("leaves a change that was skipped or that failed, which is over", async () => {
    const ready = Promise.reject<void>(new Error("skipped"));
    ready.catch(() => {});
    const { link, click, skip, element } = page({ ready });
    handlePress(press(element(link)));
    await settled();

    expect(skip).not.toHaveBeenCalled();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("ends React's change in a browser with no `activeViewTransition`", async () => {
    const { link, skip } = page({ saidBy: "react" });
    handlePress(press(link));
    await settled();

    expect(skip).toHaveBeenCalledTimes(1);
  });

  it("still passes the press on with no transition running", () => {
    const { link, click, element } = page({ saidBy: "nobody" });
    handlePress(press(element(link)));

    expect(click).toHaveBeenCalledTimes(1);
  });
});
