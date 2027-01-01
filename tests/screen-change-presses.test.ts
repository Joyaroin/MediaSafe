import { afterEach, describe, expect, it, vi } from "vitest";

import { takeOwnPopstate } from "@/app/screen-change";
import { handlePopState, handlePress, handleTouch } from "@/app/screen-change-presses";

/**
 * A press made while a screen is changing (issue #649): every way the press handler can end,
 * and the browser's back and forward (#824). That a real browser lands them where this expects
 * is `tests/e2e/navigation-motion.spec.ts`'s to show.
 */

vi.mock("@/app/screen-change", async (importActual) => ({
  ...(await importActual<object>()),
  takeOwnPopstate: vi.fn(() => false),
}));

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

/** Lets every microtask run, as a browser does between two listeners of one event. */
async function betweenListeners(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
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

describe("a finger on the bar while a screen is changing", () => {
  const at = { clientX: 20, clientY: 20 };
  const refused = vi.fn();
  /** One touch event of a finger, with every finger still down. */
  function touch(
    type: string,
    target: unknown,
    { where = at, fingers = 1, time = 0, cancelable = true } = {},
  ): void {
    handleTouch({
      type,
      target,
      changedTouches: [where],
      touches: Array.from({ length: fingers }, () => where),
      timeStamp: time,
      cancelable,
      preventDefault: refused,
    } as unknown as TouchEvent);
  }

  afterEach(() => {
    refused.mockClear();
  });

  it("presses the link a tap fell through to, and keeps the browser's own click back", () => {
    const { link, click, element } = page();
    const behind = element(link);
    touch("touchstart", behind);
    expect(click).not.toHaveBeenCalled();
    touch("touchmove", behind, { where: { clientX: 28, clientY: 14 }, time: 60 });
    touch("touchend", behind, { where: { clientX: 28, clientY: 14 }, fingers: 0, time: 120 });

    expect(click).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledTimes(1);
  });

  it.each(["browser", "react"] as const)(
    "does the same where the change is over by the lift, or starts under the finger (%s)",
    (saidBy) => {
      const { link, click, element } = page({ saidBy });
      const running = { ...document };
      const over = { activeViewTransition: null, __reactViewTransition: null };
      touch("touchstart", element(link));
      Object.assign(document, over);
      touch("touchend", element(link), { fingers: 0 });
      expect(click).toHaveBeenCalledTimes(1);

      touch("touchstart", link);
      Object.assign(document, running);
      touch("touchend", link, { fingers: 0 });
      expect(click).toHaveBeenCalledTimes(2);
      expect(refused).toHaveBeenCalledTimes(2);
    },
  );

  it("leaves a tap with no change running to the browser's own click", () => {
    const { link, click } = page({ saidBy: "nobody" });
    touch("touchstart", link);
    touch("touchend", link, { fingers: 0 });

    expect(click).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
  });

  it("presses nothing for a drag, there and back again included", () => {
    const { link, click, element } = page();
    touch("touchstart", element(link));
    touch("touchmove", element(link), { where: { clientX: 20, clientY: -40 } });
    touch("touchmove", element(link));
    touch("touchend", element(link), { fingers: 0 });
    // One the browser sent no move for.
    touch("touchstart", element(link));
    touch("touchend", element(link), { fingers: 0, where: { clientX: 20, clientY: 31 } });

    expect(click).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
  });

  it("presses nothing for a scroll the browser takes, or a lift it won't give up", () => {
    const { link, click, element } = page();
    touch("touchstart", element(link));
    touch("touchcancel", element(link), { fingers: 0 });
    touch("touchend", element(link), { fingers: 0 });
    touch("touchstart", element(link));
    touch("touchend", element(link), { fingers: 0, cancelable: false });

    expect(click).not.toHaveBeenCalled();
  });

  it("presses nothing with a second finger down, whichever lifts first", () => {
    const { link, click, element } = page();
    touch("touchstart", element(link));
    touch("touchstart", element(link), { fingers: 2 });
    touch("touchend", element(link), { fingers: 1 });
    touch("touchend", element(link), { fingers: 0 });

    expect(click).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
  });

  it("presses nothing for a long press", () => {
    const { link, click, element } = page();
    touch("touchstart", element(link), { time: 1_000 });
    touch("touchend", element(link), { fingers: 0, time: 1_500 });
    expect(click).not.toHaveBeenCalled();
    // Nor does the browser: Chromium can make a click of one.
    expect(refused).toHaveBeenCalledTimes(1);

    touch("touchstart", element(link), { time: 2_000 });
    touch("touchend", element(link), { fingers: 0, time: 2_499 });
    expect(click).toHaveBeenCalledTimes(1);
  });

  it("leaves a tap beside the links, on something drawn over the bar, or on an inert bar", () => {
    const { link, click, element } = page();
    touch("touchstart", element(link), { where: { clientX: 90, clientY: 20 } });
    touch("touchend", element(link), { where: { clientX: 90, clientY: 20 }, fingers: 0 });
    touch("touchstart", element());
    touch("touchend", element(), { fingers: 0 });
    expect(click).not.toHaveBeenCalled();

    const inert = page({ inert: true });
    touch("touchstart", inert.element(inert.link));
    touch("touchend", inert.element(inert.link), { fingers: 0 });
    expect(inert.click).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
  });
});

describe("the browser's back or forward while a screen is changing", () => {
  it("ends the change only once every listener has heard it", async () => {
    const { skip } = page();
    handlePopState();
    await betweenListeners();

    expect(skip).not.toHaveBeenCalled();
    await settled();
    expect(skip).toHaveBeenCalledTimes(1);
  });

  it("ends the change it was pressed over, not one that started after", async () => {
    const { skip } = page();
    handlePopState();
    const after = vi.fn();
    Object.assign(document, {
      activeViewTransition: { ready: Promise.resolve(), skipTransition: after },
    });
    await settled();

    expect(skip).toHaveBeenCalledTimes(1);
    expect(after).not.toHaveBeenCalled();
  });

  it("ends a change that isn't ready yet once it is, and not before", async () => {
    let drawn!: () => void;
    const ready = new Promise<void>((resolve) => (drawn = resolve));
    const { skip } = page({ ready });
    handlePopState();
    await settled();

    expect(skip).not.toHaveBeenCalled();
    drawn();
    await settled();
    expect(skip).toHaveBeenCalledTimes(1);
  });

  it("leaves a change that was skipped or that failed, which is over", async () => {
    const ready = Promise.reject<void>(new Error("skipped"));
    ready.catch(() => {});
    const { skip } = page({ ready });
    handlePopState();
    await settled();

    expect(skip).not.toHaveBeenCalled();
  });

  it("does nothing with no change running", async () => {
    const { skip } = page({ saidBy: "nobody" });
    handlePopState();
    await settled();

    expect(skip).not.toHaveBeenCalled();
  });

  it("ends one change for two quick presses, with each", async () => {
    const { skip } = page();
    handlePopState();
    handlePopState();
    await settled();

    // Skipping a transition that is already skipped does nothing.
    expect(skip).toHaveBeenCalledTimes(2);
  });

  it("leaves the walk of the app's own back button its transition", async () => {
    vi.mocked(takeOwnPopstate).mockReturnValueOnce(true);
    const { skip } = page();
    handlePopState();
    await settled();

    expect(takeOwnPopstate).toHaveBeenCalled();
    expect(skip).not.toHaveBeenCalled();
  });
});
