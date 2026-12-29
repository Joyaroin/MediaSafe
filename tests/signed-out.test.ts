import { notFound, redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBulkSelection } from "@/app/(signed-in)/library/bulk-selection";
import { createWatchMarks } from "@/app/(signed-in)/library/watch-marks";
import { attemptReorder } from "@/app/(signed-in)/lists/[listId]/reorderable-title-list";
import {
  createArrival,
  forgetLostChange,
  rethrowFromRead,
  rethrowFromWrite,
} from "@/errors/signed-out";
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
let location: { pathname: string };
let pageShows: (() => void)[];

beforeEach(() => {
  storage = new Map();
  location = { pathname: "/settings" };
  pageShows = [];
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    location,
    addEventListener: (_type: string, listener: () => void) => pageShows.push(listener),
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

/** Whether sign-in, arrived at now, says a change was lost. */
function arriveAtSignIn(): boolean {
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
    expect(() => rethrowFromWrite(dropped)).not.toThrow();
    expect(() => rethrowFromRead(dropped)).not.toThrow();
  });

  it("ends for a page brought back from the back-forward cache", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    for (const shown of pageShows) shown();
    expect(() => rethrowFromWrite(dropped)).not.toThrow();
  });
});

describe("the helper round a read", () => {
  it("lets a redirect to sign-in through, and leaves no note", () => {
    const error = toSignIn();
    expect(thrownBy(() => rethrowFromRead(error))).toBe(error);
    expect(arriveAtSignIn()).toBe(false);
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

  it("stays on the arrival that took it", () => {
    thrownBy(() => rethrowFromWrite(toSignIn()));
    const arrival = createArrival();
    const leave = arrival.subscribe(() => {});
    expect(storage.size).toBe(0);
    expect(arrival.read()).toBe(true);
    leave();
  });

  it("is told of a write lost after the arrival, and takes that one too", () => {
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
    ["undoing a mark", (store: Marks) => store.undo(subject, naming)],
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
      failures,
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
