import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { refuseThisPress } from "@/app/(signed-in)/library/use-hold-to-select";

/**
 * Issue #731 — the rule itself: what a press has opened takes no click from that press. The
 * window here is a bare `EventTarget`; what a browser makes of a lifted finger is
 * `tests/e2e/gestures.spec.ts`, by real touch.
 */

let target: EventTarget;

beforeEach(() => {
  target = new EventTarget();
  vi.stubGlobal("window", target);
});
afterEach(() => vi.unstubAllGlobals());

/** Sends one event and reports whether it was refused. */
function send(type: string, fields: { detail?: number; isPrimary?: boolean } = {}): boolean {
  const event = new Event(type, { cancelable: true });
  for (const [name, value] of Object.entries(fields)) {
    Object.defineProperty(event, name, { value });
  }
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

const click = () => send("click", { detail: 1 });
const mousedown = () => send("mousedown", { detail: 1 });

describe("what a press has opened takes no click from that press", () => {
  it("takes every click before anything was opened", () => {
    expect([mousedown(), click()]).toEqual([false, false]);
  });

  it("refuses the lift's mousedown and click, and nothing after them", () => {
    refuseThisPress();
    expect([mousedown(), click()]).toEqual([true, true]);
    expect([mousedown(), click()]).toEqual([false, false]);
  });

  it("ends when the next press starts, if the lift made no click", () => {
    refuseThisPress();
    send("pointerdown", { isPrimary: true });
    expect([mousedown(), click()]).toEqual([false, false]);
  });

  it("is not ended by a second finger", () => {
    refuseThisPress();
    send("pointerdown", { isPrimary: false });
    expect(click()).toBe(true);
  });

  it("takes Enter, Space and a script's click, and still refuses the lift's after them", () => {
    refuseThisPress();
    expect(send("click", { detail: 0 })).toBe(false);
    expect(click()).toBe(true);
  });

  it("is one refusal when a hold and a long press both ask for it", () => {
    refuseThisPress();
    refuseThisPress();
    expect(click()).toBe(true);
    expect(click()).toBe(false);
  });
});
