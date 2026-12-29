import { afterEach, describe, expect, it, vi } from "vitest";

import { handlePress } from "@/app/screen-change-presses";

/**
 * A press made while a screen is changing (issue #649): every way the press handler can end.
 * That a real browser lands such a press where this expects it is
 * `tests/e2e/navigation-motion.spec.ts`'s to show.
 */

/** A page holding one bar link, drawn from 0 to 40 both ways, inside a running transition. */
function page({ inert = false, activeViewTransition = true } = {}) {
  const finish = vi.fn();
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
    getAnimations: () => [
      { effect: { pseudoElement: "::view-transition-new(screen)" }, finish },
      { effect: { pseudoElement: null }, finish: vi.fn(() => expect.unreachable()) },
    ],
    activeViewTransition: activeViewTransition ? { ready: Promise.resolve() } : null,
  });

  /** An element that isn't a bar link, and holds what it is given. */
  const element = (...holds: unknown[]) => ({
    closest: () => null,
    contains: (other: unknown) => holds.includes(other),
  });
  return { link, screen, click, finish, element };
}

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
  it("ends the change for a press on a bar link, which takes it itself", () => {
    const { link, click, finish } = page();
    handlePress(press(link));

    expect(finish).toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("gives a press that fell through the bar to the link under it", () => {
    const { link, click, finish, element } = page();
    handlePress(press(element(link)));

    expect(finish).toHaveBeenCalled();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("does the same where it fell through to something the screen is inside", () => {
    const { screen, click, element } = page();
    handlePress(press(element(screen)));

    expect(click).toHaveBeenCalledTimes(1);
  });

  it("leaves a press on something drawn over the bar alone", () => {
    const { click, finish, element } = page();
    handlePress(press(element()));

    expect(finish).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("leaves a press beside the bar's links alone", () => {
    const { link, click, finish, element } = page();
    handlePress(press(element(link), { clientX: 90 }));

    expect(finish).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("does nothing with a bar that is inert", () => {
    const { link, click, finish, element } = page({ inert: true });
    handlePress(press(element(link)));

    expect(finish).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it.each(["metaKey", "ctrlKey", "shiftKey", "altKey"] as const)(
    "leaves a press with %s to the browser",
    (key) => {
      const { link, click, finish, element } = page();
      handlePress(press(element(link), { [key]: true }));

      expect(finish).not.toHaveBeenCalled();
      expect(click).not.toHaveBeenCalled();
    },
  );

  it("leaves any button but the primary one alone", () => {
    const { link, click, element } = page();
    handlePress(press(element(link), { button: 1 }));

    expect(click).not.toHaveBeenCalled();
  });

  it("finishes the animations again once a transition not yet ready is", async () => {
    const { link, finish } = page();
    handlePress(press(link));
    await Promise.resolve();

    expect(finish).toHaveBeenCalledTimes(2);
  });

  it("still passes the press on with no transition running", () => {
    const { link, click, element } = page({ activeViewTransition: false });
    handlePress(press(element(link)));

    expect(click).toHaveBeenCalledTimes(1);
  });
});
