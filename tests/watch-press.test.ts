import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";
import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { useWatchMark } from "@/app/(signed-in)/library/use-watch-mark";
import { watchMarks, type WatchWriter } from "@/app/(signed-in)/library/watch-marks";
import type { TitleStateReading } from "@/db/access";
import { writeFailures } from "@/errors/write-failure";

/**
 * One press of a tick, from the hook every tick goes through to the two things it answers to:
 * the Undo bar and the page that pressed. The hook, the marks and both message stores are the
 * real ones; only the request to the server is held, so a test says when and how it answers.
 */
type Answer = (outcome: TitleWriteOutcome) => void;
const wire = vi.hoisted(() => ({
  record: [] as unknown[],
  bulk: [] as {
    params: Parameters<WatchWriter["recordUpTo"]>[0];
    answer: Answer;
    drop(): void;
  }[],
  undo: [] as { params: Parameters<WatchWriter["undoUpTo"]>[0]; answer: Answer }[],
  recovery: [] as ((reading: TitleStateReading) => void)[],
}));
const record = wire.record as Answer[];

vi.mock(import("@/app/(signed-in)/library/watch-action"), async (original) => ({
  ...await original(),
  recordWatchAction: () => new Promise((resolve) => wire.record.push(resolve)),
  markWatchedUpToAction: (params) => new Promise((answer, reject) => {
    wire.bulk.push({ params, answer, drop: () => reject(new Error("Connection dropped")) });
  }),
  undoMarkWatchedUpToAction: (params) => new Promise((answer) => wire.undo.push({ params, answer })),
  readTitleStateAction: () => new Promise((resolve) => wire.recovery.push(resolve)),
}));

const SAVED = { ok: true, state: "finished", stateReadAt: 1 } as const;
const LOST = { ok: false, reference: null } as const;
const settle = () => new Promise((resolve) => setTimeout(resolve));

/** A tick as a page draws it, handed back so a test can press it. */
function tick(props: Partial<Parameters<typeof useWatchMark>[0]> = {}) {
  let mark!: ReturnType<typeof useWatchMark>;
  function Tick() {
    mark = useWatchMark({
      initialWatched: false,
      libraryEntryId: crypto.randomUUID(),
      episodeId: null,
      titleName: "Heat",
      ...props,
    });
    return null;
  }
  renderToStaticMarkup(createElement(Tick));
  return mark;
}

const bar = () => actionToasts.get().offer?.title ?? null;

const tryAgain = () => writeFailures.get()[0].retry!();

beforeEach(() => {
  record.length = 0;
  wire.bulk.length = 0;
  wire.undo.length = 0;
  wire.recovery.length = 0;
  for (const failure of writeFailures.get()) writeFailures.dismiss(failure.id);
  actionToasts.begin();
});

describe("the page hears that its mark landed", () => {
  it("tells the page and shows the bar", async () => {
    const onRecorded = vi.fn();
    void tick({ onRecorded }).attempt();
    expect(onRecorded).not.toHaveBeenCalled();
    record[0](SAVED);
    await settle();

    expect(onRecorded).toHaveBeenCalledOnce();
    expect(bar()).toBe("Heat");
  });

  it("tells the page even when a later press owns the bar", async () => {
    const onRecorded = vi.fn();
    void tick({ onRecorded }).attempt();
    void tick({ titleName: "Ronin" }).attempt();
    record[1](SAVED);
    await settle();
    record[0](SAVED);
    await settle();

    expect(onRecorded).toHaveBeenCalledOnce();
    expect(bar()).toBe("Ronin");
  });

  it("tells the page nothing when the mark is lost", async () => {
    const onRecorded = vi.fn();
    void tick({ onRecorded }).attempt();
    record[0](LOST);
    await settle();

    expect(onRecorded).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
  });
});

/** A retry is a new press: `action-toast-store.ts`'s `begin`. */
describe("Try again", () => {
  /** *Heat* is pressed and lost; its answer is `record[0]`. */
  async function loseHeat(props: Parameters<typeof tick>[0] = {}) {
    void tick(props).attempt();
    record[0](LOST);
    await settle();
    expect(bar()).toBeNull();
    expect(writeFailures.get()).toHaveLength(1);
  }

  it("offers Undo for what it saved, over the bar of a press made since the failure", async () => {
    const onRecorded = vi.fn();
    await loseHeat({ onRecorded });
    void tick({ titleName: "Ronin" }).attempt();
    record[1](SAVED);
    await settle();
    expect(bar()).toBe("Ronin");

    tryAgain();
    expect(bar()).toBeNull();
    record[2](SAVED);
    await settle();
    expect(bar()).toBe("Heat");
    expect(onRecorded).toHaveBeenCalledOnce();
    expect(writeFailures.get()).toHaveLength(0);
  });

  it("offers Undo after a bar raised since the failure has left", async () => {
    await loseHeat();
    void tick({ titleName: "Ronin" }).attempt();
    record[1](SAVED);
    await settle();
    actionToasts.dismiss(actionToasts.get().offer!.id);

    tryAgain();
    record[2](SAVED);
    await settle();
    expect(bar()).toBe("Heat");
  });

  it("leaves the bar to a press made while it was saving", async () => {
    await loseHeat();
    tryAgain();
    void tick({ titleName: "Ronin" }).attempt();
    record[2](SAVED);
    record[1](SAVED);
    await settle();
    expect(bar()).toBe("Ronin");
  });

  it("keeps one failed save, and no bar, when it is lost again", async () => {
    await loseHeat();
    tryAgain();
    record[1](LOST);
    await settle();
    expect(writeFailures.get()).toHaveLength(1);
    expect(bar()).toBeNull();
  });

  /* The second waits its turn: one title's saves go out in order (`watch-marks.ts`). */
  it.each([
    ["the first lands", SAVED],
    ["the first is lost and the second lands", LOST],
  ] as const)("pressed twice, offers one Undo when %s", async (_, first) => {
    const onRecorded = vi.fn();
    await loseHeat({ onRecorded });
    tryAgain();
    tryAgain();
    record[1](first);
    await settle();
    expect(bar()).toBe(first.ok ? "Heat" : null);
    const offer = actionToasts.get().offer;
    record[2](SAVED);
    await settle();
    expect(bar()).toBe("Heat");
    if (first.ok) expect(actionToasts.get().offer).toBe(offer);
    expect(onRecorded).toHaveBeenCalled();
    expect(writeFailures.get()).toHaveLength(0);
  });

  it("raises no bar where the surface that pressed draws its own Undo", async () => {
    await loseHeat({ inlineUndo: true });
    tryAgain();
    record[1](SAVED);
    await settle();
    expect(bar()).toBeNull();
  });
});

describe("Try again after a stroke or bulk mark", () => {
  const naming = { title: "Better Call Saul", episode: "Through Mijo" };
  const offer = { undoLabel: "Undo marking 2 episodes watched" };

  async function loseMark(kind: "stroke" | "bulk", dropped = false) {
    const libraryEntryId = crypto.randomUUID();
    const covered = ["e1", "e2"].map((episodeId) => ({ libraryEntryId, episodeId }));
    const through = covered[1];
    const started = kind === "stroke"
      ? watchMarks.markStroke(through, covered, naming, offer)
      : watchMarks.markUpTo(through, covered, naming);
    expect(wire.bulk[0].params).toMatchObject({ libraryEntryId, upToEpisodeId: "e2" });
    expect(bar()).toBe(kind === "stroke" ? naming.title : null);
    expect(covered.map((one) => watchMarks.read(one)?.watches)).toEqual([1, 1]);

    if (dropped) wire.bulk[0].drop();
    else wire.bulk[0].answer(LOST);
    await started;
    expect(bar()).toBeNull();
    expect(writeFailures.get()).toHaveLength(1);
    expect(covered.map((one) => watchMarks.read(one)?.watches)).toEqual([0, 0]);
    return { covered, libraryEntryId };
  }

  it("lets the retry that saves a stroke put its own Undo on the bar", async () => {
    const { covered, libraryEntryId } = await loseMark("stroke");
    void tick({ titleName: "Ronin" }).attempt();
    record[0](SAVED);
    await settle();
    expect(bar()).toBe("Ronin");
    tryAgain();
    expect(bar()).toBeNull();
    expect(watchMarks.saving(libraryEntryId)).toBe(true);
    expect(wire.bulk[1].params).toEqual(wire.bulk[0].params);
    wire.bulk[1].answer(SAVED);
    await settle();
    expect(writeFailures.get()).toHaveLength(0);

    const saved = actionToasts.get().offer;
    expect(saved).toMatchObject({ title: naming.title, ...offer });
    saved!.undo();
    expect(wire.undo[0].params).toEqual({ libraryEntryId, sourceKey: wire.bulk[0].params.sourceKey });
    expect(covered.map((one) => watchMarks.read(one)?.watches)).toEqual([0, 0]);
    wire.undo[0].answer(SAVED);
    await settle();
    expect(covered.map((one) => watchMarks.read(one))).toEqual(covered.map(() => ({
      watched: false, watches: 0, phase: "unwatched", pending: false,
    })));
  });

  it("keeps the failed stroke's one alert through a dropped request, pending recovery, and a refused retry", async () => {
    const { covered, libraryEntryId } = await loseMark("stroke", true);
    const alert = writeFailures.get()[0];
    expect(wire.recovery).toHaveLength(1);
    tryAgain();
    expect(writeFailures.get()).toEqual([alert]);
    expect(watchMarks.saving(libraryEntryId)).toBe(true);
    expect(bar()).toBeNull();
    wire.bulk[1].answer(LOST);
    await settle();
    expect(watchMarks.saving(libraryEntryId)).toBe(false);
    expect(writeFailures.get()).toEqual([alert]);
    expect(bar()).toBeNull();

    wire.recovery[0]({ state: "watching", stateReadAt: 0 });
    await settle();
    expect(writeFailures.get()).toEqual([alert]);
    expect(covered.map((one) => watchMarks.read(one)?.watches)).toEqual([0, 0]);
    expect(bar()).toBeNull();
  });

  it("leaves the newest single mark in the bar when the stroke retry lands", async () => {
    await loseMark("stroke");
    tryAgain();
    expect(wire.bulk).toHaveLength(2);
    void tick({ titleName: "Ronin" }).attempt();
    record[0](SAVED);
    await settle();
    expect(bar()).toBe("Ronin");
    wire.bulk[1].answer(SAVED);
    await settle();
    expect(bar()).toBe("Ronin");
    expect(writeFailures.get()).toHaveLength(0);
  });

  it("does not give a later bulk save the Undo of a refused stroke retry", async () => {
    const { covered } = await loseMark("stroke");
    tryAgain();
    expect(wire.bulk[1].params).toEqual(wire.bulk[0].params);
    wire.bulk[1].answer(LOST);
    await settle();
    expect(bar()).toBeNull();
    expect(writeFailures.get()).toHaveLength(1);

    const bulk = watchMarks.markUpTo(covered[1], covered, naming);
    expect(wire.bulk[2].params).toEqual(wire.bulk[1].params);
    expect(bar()).toBeNull();
    wire.bulk[2].answer(SAVED);
    expect(await bulk).not.toBeNull();
    expect(bar()).toBeNull();
    expect(writeFailures.get()).toHaveLength(0);
  });

  it.each([SAVED, LOST])("gives overlapping retries one stroke Undo when the first answers $ok", async (first) => {
    const { libraryEntryId } = await loseMark("stroke");
    tryAgain();
    tryAgain();
    expect(wire.bulk).toHaveLength(2);
    expect(bar()).toBeNull();
    wire.bulk[1].answer(first);
    await settle();
    expect(watchMarks.saving(libraryEntryId)).toBe(true);
    const saved = actionToasts.get().offer;
    if (first.ok) expect(saved).toMatchObject({ title: naming.title, ...offer });
    else expect(saved).toBeNull();
    expect(wire.bulk[2].params).toEqual(wire.bulk[1].params);
    wire.bulk[2].answer(SAVED);
    await settle();
    expect(actionToasts.get().offer).toMatchObject({ title: naming.title, ...offer });
    if (first.ok) expect(actionToasts.get().offer).toBe(saved);
    expect(watchMarks.saving(libraryEntryId)).toBe(false);
    expect(writeFailures.get()).toHaveLength(0);
  });

  it("leaves the bar alone when a bulk retry saves", async () => {
    const { covered, libraryEntryId } = await loseMark("bulk");
    void tick({ titleName: "Ronin" }).attempt();
    record[0](SAVED);
    await settle();
    expect(bar()).toBe("Ronin");

    tryAgain();
    expect(bar()).toBe("Ronin");
    expect(watchMarks.saving(libraryEntryId)).toBe(true);
    expect(wire.bulk[1].params).toEqual(wire.bulk[0].params);
    wire.bulk[1].answer(SAVED);
    await settle();
    expect(bar()).toBe("Ronin");
    expect(writeFailures.get()).toHaveLength(0);
    expect(covered.map((one) => watchMarks.read(one)?.watches)).toEqual([1, 1]);
  });
});

describe("the app's own marks send one title's saves in turn", () => {
  it("holds a second mark of a title until the first is answered, and another title's for nothing", async () => {
    const libraryEntryId = crypto.randomUUID();
    void tick({ libraryEntryId, episodeId: "2" }).attempt();
    void tick({ libraryEntryId, episodeId: "3" }).attempt();
    await settle();
    expect(record).toHaveLength(1);
    void tick().attempt();
    await settle();
    expect(record).toHaveLength(2);

    record[0](LOST);
    await settle();
    expect(record).toHaveLength(3);
    record[1](SAVED);
    record[2](SAVED);
    await settle();
  });
});
