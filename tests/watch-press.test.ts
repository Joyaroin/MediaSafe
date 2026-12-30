import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";
import type { TitleWriteOutcome } from "@/app/(signed-in)/library/watch-action";
import { useWatchMark } from "@/app/(signed-in)/library/use-watch-mark";
import { writeFailures } from "@/errors/write-failure";

/**
 * One press of a tick, from the hook every tick goes through to the two things it answers to:
 * the Undo bar and the page that pressed. The hook, the marks and both message stores are the
 * real ones; only the request to the server is held, so a test says when and how it answers.
 */
type Answer = (outcome: TitleWriteOutcome) => void;
const wire = vi.hoisted(() => ({ record: [] as unknown[] }));
const record = wire.record as Answer[];

vi.mock(import("@/app/(signed-in)/library/watch-action"), async (original) => ({
  ...await original(),
  recordWatchAction: () => new Promise((resolve) => wire.record.push(resolve)),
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
