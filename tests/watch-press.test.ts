import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";
import { useWatchMark } from "@/app/(signed-in)/library/use-watch-mark";

/**
 * One press of a tick, from the hook every tick goes through to the two things it answers to:
 * the Undo bar and the page that pressed. The hook, the marks and both message stores are the
 * real ones; only the request to the server is held, so a test says when and how it answers.
 */
type Answer = (outcome: { ok: true } | { ok: false; reference: string | null }) => void;
const wire = vi.hoisted(() => ({ record: [] as unknown[] }));
const record = wire.record as Answer[];

vi.mock("@/app/(signed-in)/library/watch-action", () => ({
  recordWatchAction: () => new Promise((resolve) => wire.record.push(resolve)),
}));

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

beforeEach(() => {
  record.length = 0;
  actionToasts.begin();
});

describe("the page hears that its mark landed", () => {
  it("tells the page and shows the bar", async () => {
    const onRecorded = vi.fn();
    void tick({ onRecorded }).attempt();
    expect(onRecorded).not.toHaveBeenCalled();
    record[0]({ ok: true });
    await settle();

    expect(onRecorded).toHaveBeenCalledOnce();
    expect(bar()).toBe("Heat");
  });

  it("tells the page even when a later press owns the bar", async () => {
    const onRecorded = vi.fn();
    void tick({ onRecorded }).attempt();
    void tick({ titleName: "Ronin" }).attempt();
    record[1]({ ok: true });
    await settle();
    record[0]({ ok: true });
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
