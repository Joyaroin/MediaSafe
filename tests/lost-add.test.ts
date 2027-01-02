import { describe, expect, it } from "vitest";

import { libraryPress } from "@/app/(signed-in)/catalogue/lost-add";
import { createNewestChanges } from "@/errors/newest-change";
import { createWriteFailureStore } from "@/errors/write-failure";

/**
 * What a second lost add does to the first one's toast — issue #222, and the bug the
 * two-axis review of it found. The title's message is `inOrder`'s since #861.
 *
 * The failure it exists to stop is not a missing toast but a **resolved** one: a lost
 * *Add — watched* answered by a standing plain-add toast leaves the reader pressing *Try
 * again*, watching the title arrive, and never learning that the watches did not.
 *
 * The store is the **real** one (`createWriteFailureStore`), not a fake.
 */

const PLAIN = { intention: "add", title: "The Bear", reference: "ref-1" } as const;
const WATCHED = { intention: "seen-all", title: "The Bear", reference: "ref-2" } as const;
const SWITCH_BACK = {
  intention: "switch-back",
  title: "The Bear",
  reference: "ref-3",
} as const;

function library() {
  const store = createWriteFailureStore();
  const changes = createNewestChanges(store);
  const press = () => libraryPress("show", 1, changes);
  /** One press made and lost. */
  const lose = (
    { intention, title, reference }: typeof PLAIN | typeof WATCHED | typeof SWITCH_BACK,
    retry: () => void = () => {},
  ) => press().lost(intention, { title, reference, retry });
  return { store, press, lose };
}

/** What is on screen, in the shape a reader would describe it. */
const onScreen = (store: ReturnType<typeof createWriteFailureStore>) =>
  store.get().map((one) => one.title);

describe("a lost add's message", () => {
  it("raises a toast for the first lost add", () => {
    const { store, lose } = library();

    lose(PLAIN);

    expect(onScreen(store)).toEqual(["The Bear"]);
  });

  it("says nothing new when the same add is lost again", () => {
    const { store, lose } = library();

    lose(PLAIN);
    const first = store.get()[0].id;
    lose(PLAIN);

    // One toast, and the *same* one — `AGENTS.md`: a retry that fails again has nothing
    // new to say, and a stack of identical toasts buries the title that was lost.
    expect(store.get().map((one) => one.id)).toEqual([first]);
  });

  for (const [what, first, second] of [
    ["the plain add's toast when the watched add is lost after it", PLAIN, WATCHED],
    ["the watched add's toast when the plain add is lost after it", WATCHED, PLAIN],
    ["a lost seen-all toast when the switch back is lost after it", WATCHED, SWITCH_BACK],
    ["a lost switch back when seen-all is lost after it", SWITCH_BACK, WATCHED],
  ] as const) {
    it(`replaces ${what}`, () => {
      const { store, lose } = library();
      const retried: string[] = [];

      lose(first, () => retried.push(first.intention));
      const replaced = store.get()[0].id;
      lose(second, () => retried.push(second.intention));

      // Still one toast, but the other one: its *Try again* runs the press made last.
      expect(onScreen(store)).toEqual(["The Bear"]);
      expect(store.get()[0].id).not.toBe(replaced);
      expect(store.get()[0].reference).toBe(second.reference);
      store.get()[0].retry?.();
      expect(retried).toEqual([second.intention]);
    });
  }

  it("says nothing new when the same switch back is lost again", () => {
    const { store, lose } = library();

    lose(SWITCH_BACK);
    const first = store.get()[0].id;
    lose(SWITCH_BACK);

    expect(store.get().map((one) => one.id)).toEqual([first]);
  });

  it("raises again after the reader has dismissed the standing toast", () => {
    const { store, lose } = library();

    lose(PLAIN);
    store.dismiss(store.get()[0].id);
    lose(PLAIN);

    // The blind spot `standing()` exists for (issue #113).
    expect(onScreen(store)).toEqual(["The Bear"]);
  });

  it("raises again after the caller resolved the last one", () => {
    const { store, press, lose } = library();

    lose(WATCHED);
    press().landed();
    expect(onScreen(store)).toEqual([]);
    lose(WATCHED);

    // A write that landed and was then lost on a later press is a new lost write, not a
    // repeat of one already on screen.
    expect(onScreen(store)).toEqual(["The Bear"]);
  });

  it("carries the reference of the add it is about", () => {
    const { store, lose } = library();

    lose(PLAIN);
    lose(WATCHED);

    // The reference **is** the Sentry event id (`errors/reference.ts`), so a toast
    // standing for one write carrying another's id would send the reader to the wrong
    // event.
    expect(store.get().map((one) => one.reference)).toEqual(["ref-2"]);
  });
});
