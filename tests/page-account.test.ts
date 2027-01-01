/**
 * A page belongs to the account it was opened for (issue #863): `app/page-account.ts`'s rule,
 * with a browser made of event targets and one storage that every page shares.
 */
import { randomUUID } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import { PageAccount } from "@/app/(signed-in)/page-account";
import { PRESS_AGAIN_WAIT_MS } from "@/app/loading-wait";
import { createPageAccount } from "@/app/page-account";
import { currentUserId } from "@/lib/session";

vi.mock("@/lib/session", () => ({ currentUserId: vi.fn() }));

function storage() {
  const held = new Map<string, string>();
  return {
    reads: true,
    writes: true,
    getItem(key: string) {
      if (!this.reads) throw new Error("blocked");
      return held.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      if (!this.writes) throw new Error("full");
      held.set(key, value);
    },
  };
}

/** One document. `said` is what every other document of the browser hears. */
function document_(shared: ReturnType<typeof storage>) {
  const window = Object.assign(new EventTarget(), { localStorage: shared });
  const document = Object.assign(new EventTarget(), { visibilityState: "visible" });
  const page = {
    window,
    document,
    loads: 0,
    online: true,
    time: 0,
    /** A press, and whether the app's own listener got it. */
    press(type = "pointerdown") {
      let reached = false;
      const app = () => (reached = true);
      window.addEventListener(type, app);
      const event = new Event(type, { cancelable: true });
      window.dispatchEvent(event);
      window.removeEventListener(type, app);
      return { reached, refused: event.defaultPrevented };
    },
    hear: () => window.dispatchEvent(new Event("storage")),
    open: (account: string) => account_.open(account),
    isStill: () => account_.isStill(),
  };
  const account_ = createPageAccount({
    window,
    document,
    online: () => page.online,
    load: () => (page.loads += 1),
    now: () => page.time,
  });
  return page;
}

const PRESSES = ["pointerdown", "keydown", "click", "change"];

describe("a page opened for one account", () => {
  it("does nothing while that is the account last said", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    const second = document_(shared);
    second.open("one");
    first.hear();
    for (const type of PRESSES) expect(first.press(type)).toEqual({ reached: true, refused: false });
    expect([first.loads, second.loads]).toEqual([0, 0]);
  });

  it("loads afresh when it hears another account, once", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    document_(shared).open("two");
    expect(first.loads).toBe(0);
    first.hear();
    first.hear();
    first.window.dispatchEvent(new Event("pageshow"));
    first.document.dispatchEvent(new Event("visibilitychange"));
    first.press();
    expect(first.loads).toBe(1);
  });

  it.each(PRESSES)("refuses a %s before it has heard, and loads afresh", (type) => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    document_(shared).open("two");
    expect(first.press(type)).toEqual({ reached: false, refused: true });
    expect(first.loads).toBe(1);
    // Still the old page: the next press is refused too.
    expect(first.press(type)).toEqual({ reached: false, refused: true });
    expect(first.loads).toBe(1);
  });

  it("looks again when it comes back into view, and not as it goes out of it", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    document_(shared).open("two");
    first.document.visibilityState = "hidden";
    first.document.dispatchEvent(new Event("visibilitychange"));
    expect(first.loads).toBe(0);
    first.document.visibilityState = "visible";
    first.document.dispatchEvent(new Event("visibilitychange"));
    expect(first.loads).toBe(1);
  });

  it("looks again when it is brought back from the cache", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    document_(shared).open("two");
    first.window.dispatchEvent(new Event("pageshow"));
    expect(first.loads).toBe(1);
  });

  it("loads afresh when the same document is drawn again for another account", () => {
    const shared = storage();
    const first = document_(shared);
    const close = first.open("one");
    close();
    first.open("two");
    expect(first.press()).toEqual({ reached: false, refused: true });
    expect(first.loads).toBe(1);
  });

  it("says its account once, as it opens, and not when it is drawn again", () => {
    const shared = storage();
    const first = document_(shared);
    const close = first.open("one");
    const second = document_(shared);
    second.open("two");
    close();
    first.open("one");
    second.hear();
    expect(second.loads).toBe(0);
    first.hear();
    expect(first.loads).toBe(1);
  });

  it("waits for the connection, taking no press meanwhile", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    first.online = false;
    document_(shared).open("two");
    first.hear();
    expect(first.press()).toEqual({ reached: false, refused: true });
    expect(first.loads).toBe(0);
    first.online = true;
    first.window.dispatchEvent(new Event("online"));
    expect(first.loads).toBe(1);
  });

  it("asks again for a load that never came, after the wait and not before", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    document_(shared).open("two");
    first.hear();
    first.time = PRESS_AGAIN_WAIT_MS - 1;
    first.press();
    expect(first.loads).toBe(1);
    first.time = PRESS_AGAIN_WAIT_MS;
    first.press();
    expect(first.loads).toBe(2);
  });

  it("does nothing once it is closed", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one")();
    document_(shared).open("two");
    first.hear();
    expect(first.press()).toEqual({ reached: true, refused: false });
    expect(first.loads).toBe(0);
  });
});

describe("what goes on sending saves after its press", () => {
  it("is told the page is still its account's, until another is signed in", () => {
    const shared = storage();
    const first = document_(shared);
    expect(first.isStill()).toBe(true);
    first.open("one");
    document_(shared).open("one");
    expect(first.isStill()).toBe(true);
    expect(first.loads).toBe(0);

    document_(shared).open("two");
    expect([first.isStill(), first.isStill()]).toEqual([false, false]);
    expect(first.loads).toBe(1);
  });

  it("is told so with no connection too, where nothing loads, and not when storage can't be read", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    document_(shared).open("two");
    first.online = false;
    expect(first.isStill()).toBe(false);
    expect(first.loads).toBe(0);
    shared.reads = false;
    expect(first.isStill()).toBe(true);
  });
});

describe("storage", () => {
  it("that can't be read changes nothing", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    document_(shared).open("two");
    shared.reads = false;
    first.hear();
    expect(first.press()).toEqual({ reached: true, refused: false });
    expect(first.loads).toBe(0);
  });

  it("that can't be written is not compared: a fresh page could not say itself either", () => {
    const shared = storage();
    document_(shared).open("two");
    shared.writes = false;
    const first = document_(shared);
    first.open("one");
    first.hear();
    expect(first.press()).toEqual({ reached: true, refused: false });
    expect(first.loads).toBe(0);
  });

  it("that was emptied changes nothing", () => {
    const shared = storage();
    const first = document_(shared);
    first.open("one");
    shared.getItem = () => null;
    first.hear();
    expect(first.press()).toEqual({ reached: true, refused: false });
    expect(first.loads).toBe(0);
  });
});

describe("two accounts' pages", () => {
  /* The first page is drawn for the account before the change and opens after the one drawn
     for the account after it: it says an account that is no longer signed in. */
  it("stop loading once each is drawn for the account signed in, even from a stale page", () => {
    const shared = storage();
    const after = document_(shared);
    after.open("two");
    const late = document_(shared);
    late.open("one");
    after.hear();
    expect(after.loads).toBe(1);
    // What the two loads draw: both for the account signed in.
    const again = document_(shared);
    again.open("two");
    late.hear();
    expect(late.loads).toBe(1);
    const lastly = document_(shared);
    lastly.open("two");
    again.hear();
    lastly.hear();
    expect([again.loads, lastly.loads]).toEqual([0, 0]);
  });
});

describe("what a page says its account is", () => {
  /** What the signed-in shell hands the page for a session of this account. */
  async function drawnFor(userId: string | null) {
    vi.mocked(currentUserId).mockResolvedValueOnce(userId as never);
    return (await PageAccount())?.props.account ?? null;
  }

  it("is not the account's id, is the same for one account and differs for another", async () => {
    const id = `reader-${randomUUID()}`;
    const said = await drawnFor(id);
    expect(said).toEqual(expect.any(String));
    expect(said).not.toContain(id);
    expect(await drawnFor(id)).toBe(said);
    expect(await drawnFor(`reader-${randomUUID()}`)).not.toBe(said);
  });

  it("is nothing with no session", async () => {
    expect(await drawnFor(null)).toBeNull();
  });
});
