import { describe, expect, it } from "vitest";

import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { createWatchMarks, inTurn } from "@/app/(signed-in)/library/watch-marks";
import type { LibraryState, TitleStateReading, WatchTarget } from "@/db/access";
import { createWriteFailureStore } from "@/errors/write-failure";

const entry = "show";
const episode = { libraryEntryId: entry, episodeId: "episode" };
const naming = { title: "The Show" };
const seed = { state: "watchlist", stateReadAt: 1 } as const;
const lost = { ok: false, reference: null } as const;
const reading = (state: LibraryState, stateReadAt: number): TitleStateReading => ({
  state,
  stateReadAt,
});
const saved = (state: LibraryState, when: number): TitleWriteOutcome => ({
  ok: true,
  ...reading(state, when),
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function harness({ ordered = false, recoverState }: {
  ordered?: boolean;
  recoverState?: (id: string) => Promise<TitleStateReading>;
} = {}) {
  const calls: Array<{ name: string } & ReturnType<typeof deferred<TitleWriteOutcome>>> = [];
  function wait(name: string) {
    const answer = deferred<TitleWriteOutcome>();
    calls.push({ name, ...answer });
    return answer.promise;
  }
  const writer = {
    record: () => wait("mark"),
    recordUpTo: () => wait("mark through"),
    undo: ({ target }: { target: WatchTarget }) => wait(`undo ${target}`),
    undoUpTo: () => wait("undo through"),
    remove: () => wait("unwatch"),
    setStopped: ({ stopped }: { stopped: boolean }) => wait(stopped ? "stop" : "pick up"),
  };
  const failures = createWriteFailureStore();
  const marks = createWatchMarks({
    writer: ordered ? inTurn(writer) : writer,
    failures,
    recoverState,
    mintKey: () => "mark-key",
  });
  const states: LibraryState[] = [];
  const read = (initial = seed as TitleStateReading) => marks.readTitleState(entry, initial);
  const unsubscribe = marks.subscribeTitle(entry, () => states.push(read()));
  /** The episode as its title page seeds it, watched once. */
  const showWatched = () => marks.subscribe(
    episode,
    { watched: true, watches: 1, phase: "settled", pending: false, watchTargets: ["id:watch"] },
    () => {},
  );
  return { calls, failures, marks, read, showWatched, states, unsubscribe };
}

describe("the title state follows the watch saves", () => {
  it("shows a refusal's latest confirmed state while the next mark waits its turn", async () => {
    const { marks, read, calls, states, failures } = harness({ ordered: true });
    const before = reading("watching", 1);
    const stop = marks.setStopped(entry, naming, true);
    expect(read(before)).toBe("abandoned");
    const secondStop = marks.setStopped(entry, naming, false);
    const mark = marks.mark(episode, naming);
    expect(calls.map(({ name }) => name)).toEqual(["stop"]);
    expect(marks.saving(entry)).toBe(true);

    calls[0].resolve(lost);
    await stop;
    await secondStop;
    expect(read(before)).toBe("watching");
    expect(calls.map(({ name }) => name)).toEqual(["stop", "mark"]);
    expect(marks.saving(entry)).toBe(true);

    calls[1].resolve(saved("caught_up", 3));
    await mark;
    expect(read(before)).toBe("caught_up");
    expect(states.at(-1)).toBe("caught_up");
    // The mark started the show, which is a newer word on it than the lost stop's (#862).
    expect(failures.get()).toEqual([]);
  });
});

describe("reading a title after an answer", () => {
  it.each([
    ["mark", "finished", (marks: ReturnType<typeof createWatchMarks>) => marks.mark(episode, naming)],
    ["mark through", "caught_up", (marks: ReturnType<typeof createWatchMarks>) =>
      marks.markUpTo(episode, [episode], naming)],
    ["undo id:watch", "watchlist", (marks: ReturnType<typeof createWatchMarks>) => marks.undo(episode, naming)],
    ["undo through", "watchlist", (marks: ReturnType<typeof createWatchMarks>) =>
      marks.undoUpTo({ libraryEntryId: entry, sourceKey: "mark-key", covered: [] }, naming)],
    ["unwatch", "watchlist", (marks: ReturnType<typeof createWatchMarks>) => marks.unwatch(episode, naming)],
    ["stop", "abandoned", (marks: ReturnType<typeof createWatchMarks>) => marks.setStopped(entry, naming, true)],
    ["pick up", "watching", (marks: ReturnType<typeof createWatchMarks>) => marks.setStopped(entry, naming, false)],
  ] as const)("uses the server's %s answer for an attached or reopened page", async (name, state, press) => {
    const { calls, marks, read, showWatched, unsubscribe } = harness();
    if (name === "undo id:watch") showWatched();
    const initial = reading(name === "pick up" ? "abandoned" : "watching", 1);
    const saving = press(marks);
    expect(calls.map(({ name }) => name)).toEqual([name]);
    expect(read(initial)).toBe(name === "stop" ? "abandoned" : initial.state);
    expect(marks.saving(entry)).toBe(true);
    unsubscribe();

    calls[0].resolve(saved(state, 2));
    await saving;
    expect(marks.saving(entry)).toBe(false);
    const reopened = marks.subscribeTitle(entry, () => {});
    expect(read(initial)).toBe(state);
    expect(read(reading("finished", 3))).toBe("finished");
    reopened();
  });

  it.each([lost, saved("abandoned", 2)])("does not let an old answer change a newer state (%j)", async (outcome) => {
    const { calls, marks, read, showWatched, states } = harness();
    showWatched();
    const undo = marks.undo(episode, naming);
    const mark = marks.mark({ ...episode, episodeId: "another episode" }, naming);
    expect(calls.map(({ name }) => name)).toEqual(["undo id:watch", "mark"]);
    expect(read()).toBe("watchlist");

    calls[1].resolve(saved("caught_up", 3));
    await mark;
    expect(read()).toBe("caught_up");
    calls[0].resolve(outcome);
    await undo;
    expect(read()).toBe("caught_up");
    expect(states.at(-1)).toBe("caught_up");
  });

  it("retries a lost stop against the latest state and resolves its toast", async () => {
    const { calls, marks, read, failures } = harness();
    const first = marks.setStopped(entry, naming, true);
    expect(read()).toBe("abandoned");
    calls[0].resolve(lost);
    await first;
    expect(read()).toBe("watchlist");

    // A removal, which starts nothing: a mark would take the message away (#862).
    const removed = marks.unwatch(episode, naming);
    calls[1].resolve(saved("finished", 2));
    await removed;
    expect(read()).toBe("finished");

    failures.get()[0].retry!();
    expect(read()).toBe("abandoned");
    expect(calls.map(({ name }) => name)).toEqual(["stop", "unwatch", "stop"]);
    calls[2].resolve(saved("abandoned", 3));
    await calls[2].promise;
    await expect.poll(() => failures.get()).toEqual([]);
    expect(read()).toBe("abandoned");
  });

  it.each([
    ["a stop", false, true, "abandoned"],
    ["a pick-up", true, false, "watching"],
  ] as const)("%s that lands takes down the other's lost attempt too", async (_, lostStop, savedStop, state) => {
    const { calls, marks, read, failures } = harness();
    const first = marks.setStopped(entry, naming, lostStop);
    calls[0].resolve(lost);
    await first;
    const removed = marks.unwatch(episode, naming);
    calls[1].resolve(saved("watching", 2));
    await removed;
    expect(failures.get()).toHaveLength(1);

    const second = marks.setStopped(entry, naming, savedStop);
    calls[2].resolve(saved(state, 3));
    await second;
    // Its *Try again* would undo the choice just saved.
    expect(failures.get()).toEqual([]);
    expect(read()).toBe(state);
  });

  it("a lost stop raises again once its alert was dismissed, and once while it stands", async () => {
    const { calls, marks, failures } = harness();
    async function lose() {
      const stop = marks.setStopped(entry, naming, true);
      calls.at(-1)!.resolve(lost);
      await stop;
    }
    await lose();
    await lose();
    expect(failures.get()).toHaveLength(1);
    failures.dismiss(failures.get()[0].id);
    await lose();
    expect(failures.get()).toHaveLength(1);
  });

  it.each(["read", "offline"] as const)("handles a lost reply with an uncertain commit (%s)", async (ending) => {
    const reread = deferred<TitleStateReading>();
    const requested = deferred<string>();
    const { calls, marks, read, failures } = harness({
      recoverState(id) {
        requested.resolve(id);
        return reread.promise;
      },
    });

    const stop = marks.setStopped(entry, naming, true);
    expect(calls[0].name).toBe("stop");
    calls[0].reject(new Error("Reply lost"));
    expect(await requested.promise).toBe(entry);
    expect(marks.saving(entry)).toBe(false);
    await stop;
    expect(failures.get()).toHaveLength(1);
    expect(read()).toBe("watchlist");

    if (ending === "read") reread.resolve(reading("abandoned", 2));
    else reread.reject(new Error("Offline"));
    await reread.promise.catch(() => {});
    expect(read()).toBe(ending === "read" ? "abandoned" : "watchlist");
    expect(read(reading("abandoned", 3))).toBe("abandoned");
  });

  it("keeps a newer saved state when an earlier recovery read arrives late", async () => {
    const reread = deferred<TitleStateReading>();
    const { calls, marks, read } = harness({ recoverState: () => reread.promise });
    const stop = marks.setStopped(entry, naming, true);
    calls[0].reject(new Error("Reply lost"));
    await stop;
    expect(read()).toBe("watchlist");

    const mark = marks.mark(episode, naming);
    expect(calls.map(({ name }) => name)).toEqual(["stop", "mark"]);
    calls[1].resolve(saved("caught_up", 3));
    await mark;
    reread.resolve(reading("abandoned", 2));
    await reread.promise;
    expect(read()).toBe("caught_up");
  });
});
