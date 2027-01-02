import { notFound, redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBulkSelection } from "@/app/(signed-in)/library/bulk-selection";
import { createWatchMarks } from "@/app/(signed-in)/library/watch-marks";
import { attemptReorder } from "@/app/(signed-in)/lists/[listId]/reorder";
import {
  createArrival,
  forgetLostChange,
  rethrowFromRead,
  rethrowFromWrite,
  takeLostChange,
} from "@/errors/signed-out";
import { createNewestChanges } from "@/errors/newest-change";
import { createWriteFailureStore } from "@/errors/write-failure";

/**
 * A write answered by a redirect to sign-in is not a lost write (issue #697): the redirect
 * goes through, no toast is raised, and a note is left for sign-in to show once.
 *
 * The writes held here are the ones a test can drive with no DOM. The rest sit inside
 * components and are pressed in `tests/e2e/signed-out.spec.ts`.
 */

/* `attemptReorder` calls its Server Action by name, so the action is what is replaced. */
const { reorderListAction } = vi.hoisted(() => ({ reorderListAction: vi.fn() }));
vi.mock("@/app/(signed-in)/lists/actions", () => ({ reorderListAction }));

/** What an action's promise rejects with when the server redirected. */
function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was thrown.");
}

const toSignIn = () => thrownBy(() => redirect("/sign-in"));

let storage: Map<string, string>;
let location: { pathname: string; replace: ReturnType<typeof vi.fn> };
/** What the helper listens for on the window. */
let listeners: Map<string, () => void>;

beforeEach(() => {
  storage = new Map();
  location = { pathname: "/settings", replace: vi.fn() };
  listeners = new Map();
  vi.stubGlobal("performance", { timeOrigin: 1 });
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    location,
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
  });
});

afterEach(() => {
  /* An arrival is what ends a sign-out already seen, so each test leaves none behind. */
  createArrival().subscribe(() => {})();
  forgetLostChange();
  vi.unstubAllGlobals();
});

const isSignInRedirect = (error: unknown) =>
  (error as { digest?: string }).digest?.startsWith("NEXT_REDIRECT;replace;/sign-in;") === true;

/** The browser loads a page: the address and the document are new. */
function load(pathname: string): void {
  location.pathname = pathname;
  vi.stubGlobal("performance", { timeOrigin: performance.timeOrigin + 1 });
}

/** Whether sign-in, loaded now, says a change was lost. */
function arriveAtSignIn(): boolean {
  load("/sign-in");
  return signInSaysSo();
}

/** The same for sign-in as Next draws it, in the document the reader was in. */
function signInSaysSo(): boolean {
  const arrival = createArrival();
  const leave = arrival.subscribe(() => {});
  const shown = arrival.read();
  leave();
  return shown;
}

describe("the helper round a write", () => {
  it("lets a redirect to sign-in through, and leaves the note", () => {
    const error = toSignIn();
    expect(thrownBy(() => rethrowFromWrite(error))).toBe(error);
    expect(arriveAtSignIn()).toBe(true);
  });

  it("loads sign-in as a page, once for all the writes lost with it", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    thrownBy(() => rethrowFromWrite(toSignIn()));
    expect(location.replace.mock.calls).toEqual([["/sign-in"]]);
  });

  it("loads it again when Back calls the load off", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    listeners.get("popstate")!();
    expect(location.replace.mock.calls).toEqual([["/sign-in"], ["/sign-in"]]);
  });

  it("does not load it on a Back pressed after the page has said so", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    const { timeOrigin } = performance;
    arriveAtSignIn();
    vi.stubGlobal("performance", { timeOrigin });
    listeners.get("popstate")!();
    expect(location.replace).toHaveBeenCalledOnce();
  });

  it("is said by the sign-in Next draws meanwhile, and kept for the page", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    location.pathname = "/sign-in";
    expect(signInSaysSo()).toBe(true);
    // A write queued behind it, which fails there.
    thrownBy(() => rethrowFromWrite(new Error("An unexpected response.")));
    expect(signInSaysSo()).toBe(true);
    expect(takeLostChange()).toBe(false);

    expect(arriveAtSignIn()).toBe(true);
    expect(arriveAtSignIn()).toBe(false);
  });

  it.each([
    ["a redirect elsewhere", () => redirect("/library")],
    ["a redirect to a page under sign-in", () => redirect("/sign-in/help")],
    ["a not-found", () => notFound()],
  ])("lets %s through, and leaves no note", (_name, raise) => {
    const error = thrownBy(raise);
    expect(thrownBy(() => rethrowFromWrite(error))).toBe(error);
    expect(arriveAtSignIn()).toBe(false);
  });

  it.each([
    ["a dropped connection", new TypeError("Failed to fetch")],
    ["nothing at all", undefined],
  ])("leaves %s to the caller, with no note", (_name, error) => {
    expect(() => rethrowFromWrite(error)).not.toThrow();
    expect(arriveAtSignIn()).toBe(false);
  });

  it("still lets the redirect through when storage refuses the note", () => {
    vi.stubGlobal("window", {
      get sessionStorage(): never {
        throw new Error("refused");
      },
      location,
      addEventListener: () => {},
    });
    const error = toSignIn();
    expect(thrownBy(() => rethrowFromWrite(error))).toBe(error);
    expect(arriveAtSignIn()).toBe(false);
  });
});

/*
 * An action queued behind the one that was redirected is sent from sign-in, which does not
 * have it, and Next answers that with an ordinary error.
 */
describe("an action that fails once the reader has been sent to sign-in", () => {
  const dropped = new Error("An unexpected response was received from the server.");

  it.each([
    ["a write", () => rethrowFromWrite(toSignIn())],
    ["a read", () => rethrowFromRead(toSignIn())],
  ])("after %s was redirected, a write is that same sign-out", (_name, first) => {
    thrownBy(first);
    forgetLostChange();

    expect(isSignInRedirect(thrownBy(() => rethrowFromWrite(dropped)))).toBe(true);
    expect(arriveAtSignIn()).toBe(true);
  });

  it("on sign-in itself, a write is that same sign-out", () => {
    location.pathname = "/sign-in";
    expect(isSignInRedirect(thrownBy(() => rethrowFromWrite(dropped)))).toBe(true);
    expect(arriveAtSignIn()).toBe(true);
  });

  it("on sign-in itself, a read goes through and leaves no note", () => {
    location.pathname = "/sign-in";
    expect(isSignInRedirect(thrownBy(() => rethrowFromRead(dropped)))).toBe(true);
    expect(arriveAtSignIn()).toBe(false);
  });

  it("ends once sign-in is on screen: back on another page a failure is a failure", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    arriveAtSignIn();
    location.pathname = "/library";
    expect(() => rethrowFromWrite(dropped)).not.toThrow();
    expect(() => rethrowFromRead(dropped)).not.toThrow();
  });

  it.each([
    ["a write", () => rethrowFromWrite(toSignIn())],
    ["a read", () => rethrowFromRead(toSignIn())],
  ])("does not begin at %s answered on sign-in: elsewhere a failure is a failure", (_name, late) => {
    location.pathname = "/sign-in";
    thrownBy(late);
    expect(location.replace).not.toHaveBeenCalled();

    location.pathname = "/library";
    expect(() => rethrowFromWrite(dropped)).not.toThrow();
    expect(() => rethrowFromRead(dropped)).not.toThrow();
  });

  it("ends for a page brought back from the back-forward cache", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    listeners.get("pageshow")!();
    expect(() => rethrowFromWrite(dropped)).not.toThrow();
  });
});

/*
 * Issue #669: the old page stays up while sign-in loads, and a write pressed on it can be cut
 * off with nothing said. The presses themselves are in `tests/e2e/signed-out.spec.ts`.
 */
describe("a page on its way to sign-in takes no presses", () => {
  class FakeElement {
    inert = false;
    blur = vi.fn(() => void (page.activeElement = page.body));
    focus = vi.fn();
  }
  const body = new FakeElement();
  let page: {
    documentElement: FakeElement;
    body: FakeElement;
    activeElement: FakeElement;
    querySelectorAll: (selector: string) => FakeElement[];
  };
  let dialog: FakeElement;
  let focused: FakeElement;
  let openDialogs: FakeElement[];
  /** Told when a dialog's `open` changes. */
  let watching: Set<() => void>;

  beforeEach(() => {
    vi.useFakeTimers();
    dialog = new FakeElement();
    openDialogs = [dialog];
    watching = new Set();
    focused = new FakeElement();
    page = {
      documentElement: new FakeElement(),
      body,
      activeElement: focused,
      querySelectorAll: (selector) => (selector === "dialog[open]" ? openDialogs : []),
    };
    vi.stubGlobal("document", page);
    vi.stubGlobal(
      "MutationObserver",
      class {
        constructor(readonly tell: () => void) {}
        observe(target: FakeElement, options: MutationObserverInit) {
          expect(target).toBe(page.documentElement);
          expect(options).toEqual({ subtree: true, attributeFilter: ["open"] });
          watching.add(this.tell);
        }
        disconnect() {
          watching.delete(this.tell);
        }
      },
    );
    vi.stubGlobal("HTMLElement", FakeElement);
  });
  afterEach(() => void vi.useRealTimers());

  const inert = () => [page.documentElement.inert, dialog.inert];
  const read = () => thrownBy(() => rethrowFromRead(toSignIn()));
  const write = () => thrownBy(() => rethrowFromWrite(toSignIn()));

  /** A menu opens, and its first item is given focus, as `showModal()` does. */
  function openMenu() {
    const menu = new FakeElement();
    const item = new FakeElement();
    openDialogs.push(menu);
    page.activeElement = item;
    for (const tell of [...watching]) tell();
    return { menu, item };
  }

  it.each([
    ["a read", read],
    ["a write", write],
  ])("once %s was redirected, an open dialog with it, and focus goes", (_name, send) => {
    send();
    expect(inert()).toEqual([true, true]);
    expect(focused.blur).toHaveBeenCalled();
  });

  it("does not begin at an answer that comes once sign-in is on screen", () => {
    location.pathname = "/sign-in";
    write();
    expect(inert()).toEqual([false, false]);
  });

  it("holds a dialog that opens meanwhile, and drops the focus it was given", () => {
    read();
    const { menu, item } = openMenu();
    expect(menu.inert).toBe(true);
    expect(item.blur).toHaveBeenCalledOnce();
    expect(page.activeElement).toBe(body);
  });

  const STAYS: [string, () => void][] = [
    ["restored from the back-forward cache", () => listeners.get("pageshow")!()],
    ["kept by a Back that calls the load off", () => listeners.get("popstate")!()],
    ["replaced by sign-in in the same document", () => createArrival().subscribe(() => {})()],
    ["replaced by a signed-in page in the same document", () => void takeLostChange()],
    ["kept for longer than a load takes", () => void vi.advanceTimersByTime(10_000)],
  ];

  it.each(STAYS)("takes them again when it is %s", (_name, stay) => {
    read();
    vi.advanceTimersByTime(9_999);
    expect(inert()).toEqual([true, true]);
    stay();
    expect(inert()).toEqual([false, false]);
    expect(focused.focus).toHaveBeenCalledOnce();
  });

  it.each(STAYS)("frees a dialog that opened meanwhile when it is %s", (_name, stay) => {
    read();
    const { menu, item } = openMenu();
    stay();
    expect([...inert(), menu.inert]).toEqual([false, false, false]);
    expect(item.focus).toHaveBeenCalledOnce();

    // One opened from here on is the reader's to press.
    const later = openMenu();
    expect(later.menu.inert).toBe(false);
    expect(later.item.blur).not.toHaveBeenCalled();
  });

  it("gives focus back to the page when the dialog that took it has closed", () => {
    read();
    openMenu();
    openDialogs.pop();
    for (const tell of [...watching]) tell();
    listeners.get("popstate")!();
    expect(focused.focus).toHaveBeenCalledOnce();
  });

  it("holds a dialog that opened meanwhile through a Back after a write, and then frees it", () => {
    write();
    const { menu } = openMenu();
    listeners.get("popstate")!();
    expect(menu.inert).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(menu.inert).toBe(false);
  });

  it("leaves focus where the reader has put it since", () => {
    read();
    page.activeElement = new FakeElement();
    listeners.get("popstate")!();
    expect(focused.focus).not.toHaveBeenCalled();
  });

  it("goes on through a Back after a write, which loads sign-in again", () => {
    write();
    vi.advanceTimersByTime(9_999);
    listeners.get("popstate")!();
    vi.advanceTimersByTime(9_999);
    expect(inert()).toEqual([true, true]);
    vi.advanceTimersByTime(1);
    expect(inert()).toEqual([false, false]);
  });

  it("still says a write that fails after the time ran out", () => {
    read();
    vi.advanceTimersByTime(10_000);
    thrownBy(() => rethrowFromWrite(new Error("An unexpected response.")));
    expect(inert()).toEqual([true, true]);
    expect(location.replace).toHaveBeenCalledOnce();
    expect(arriveAtSignIn()).toBe(true);
  });
});

describe("the helper round a read", () => {
  it("lets a redirect to sign-in through, and leaves no note", () => {
    const error = toSignIn();
    expect(thrownBy(() => rethrowFromRead(error))).toBe(error);
    expect(arriveAtSignIn()).toBe(false);
  });

  it("leaves the page to Next", () => {
    thrownBy(() => rethrowFromRead(toSignIn()));
    expect(location.replace).not.toHaveBeenCalled();
  });

  it("leaves a dropped connection to the caller", () => {
    expect(() => rethrowFromRead(new TypeError("Failed to fetch"))).not.toThrow();
  });
});

describe("the note on sign-in", () => {
  it("is shown on one arrival and no later one", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    expect(arriveAtSignIn()).toBe(true);
    expect(arriveAtSignIn()).toBe(false);
  });

  it("is taken by a signed-in page in place of sign-in, and by neither again", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    load("/up-next");
    expect(takeLostChange()).toBe(true);
    expect(takeLostChange()).toBe(false);
    expect(arriveAtSignIn()).toBe(false);
  });

  it("stays on the arrival that took it", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    load("/sign-in");
    const arrival = createArrival();
    const leave = arrival.subscribe(() => {});
    expect(storage.size).toBe(0);
    expect(arrival.read()).toBe(true);
    leave();
  });

  it("is told of a write lost after the arrival, and takes that one too", () => {
    location.pathname = "/sign-in";
    const arrival = createArrival();
    const changed = vi.fn();
    const leave = arrival.subscribe(changed);
    expect(arrival.read()).toBe(false);

    thrownBy(() => rethrowFromWrite(toSignIn()));
    thrownBy(() => rethrowFromWrite(toSignIn()));

    expect(changed).toHaveBeenCalled();
    expect(arrival.read()).toBe(true);
    leave();
    expect(arriveAtSignIn()).toBe(false);
  });

  it("is kept for the next arrival once this one has been left", () => {
    const leave = createArrival().subscribe(() => {});
    leave();
    thrownBy(() => rethrowFromWrite(toSignIn()));
    expect(arriveAtSignIn()).toBe(true);
  });
});

describe("the writes a store makes", () => {
  const subject = { libraryEntryId: "entry-1", episodeId: "episode-1" };
  const naming = { title: "The Bear" };
  const press = { libraryEntryId: "entry-1", sourceKey: "key", covered: [] };

  function marks(error: unknown) {
    const failures = createWriteFailureStore();
    const reject = () => Promise.reject(error);
    return {
      failures,
      store: createWatchMarks({
        writer: {
          record: reject,
          remove: reject,
          undo: reject,
          recordUpTo: reject,
          undoUpTo: reject,
          setStopped: reject,
        },
        failures,
        mintKey: () => "key",
      }),
    };
  }

  type Marks = ReturnType<typeof marks>["store"];

  it.each([
    ["marking watched", (store: Marks) => store.mark(subject, naming)],
    ["unwatching", (store: Marks) => store.unwatch(subject, naming)],
    ["undoing a mark", (store: Marks) => {
      store.subscribe(
        subject,
        { watched: true, watches: 1, phase: "settled", pending: false, watchTargets: ["id:watch"] },
        () => {},
      );
      return store.undo(subject, naming);
    }],
    ["marking up to an episode", (store: Marks) => store.markUpTo(subject, [subject], naming)],
    ["undoing a painted stroke", (store: Marks) => store.undoUpTo(press, naming)],
  ])("%s: the redirect goes through, with no toast", async (_name, write) => {
    const error = toSignIn();
    const { store, failures } = marks(error);
    await expect(write(store)).rejects.toBe(error);

    expect(failures.get()).toEqual([]);
    expect(arriveAtSignIn()).toBe(true);
  });

  it("adding a selection to a list: the redirect goes through, with no toast", async () => {
    const error = toSignIn();
    const failures = createWriteFailureStore();
    const selection = createBulkSelection({
      writer: { add: () => Promise.reject(error) },
      changes: createNewestChanges(failures),
    });
    selection.hold({ libraryEntryId: "entry-1", titleId: "title-1", name: "The Bear" });

    await expect(selection.addToList("list-1")).rejects.toBe(error);

    expect(failures.get()).toEqual([]);
    expect(arriveAtSignIn()).toBe(true);
  });

  it("moving a title in a list: the redirect goes through", async () => {
    const error = toSignIn();
    reorderListAction.mockRejectedValueOnce(error);

    await expect(attemptReorder("list-1", "title-1", 1)).rejects.toBe(error);

    expect(arriveAtSignIn()).toBe(true);
  });
});
