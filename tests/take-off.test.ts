import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";
import { useTakeOff } from "@/app/(signed-in)/lists/[listId]/take-off";
import type { ListDetailTitleRow } from "@/db/access";
import { writeFailures } from "@/errors/write-failure";

/**
 * Taking a title off a list, its *Try again* and its Undo, with the request to the server held
 * so a test says when and how it answers. The hook and both message stores are the real ones.
 */
type Answer = (outcome: { ok: true } | { ok: false; reference: string | null }) => void;
const wire = vi.hoisted(() => ({ remove: [] as unknown[], placed: [] as number[] }));
const remove = wire.remove as Answer[];

vi.mock("@/app/(signed-in)/lists/actions", () => ({
  removeTitleFromListAction: () => new Promise((resolve) => wire.remove.push(resolve)),
  addTitleToListAction: async () => ({ ok: true }),
  reorderListAction: async (_list: string, _title: string, position: number) => {
    wire.placed.push(position);
    return { ok: true };
  },
}));

const LOST = { ok: false, reference: null } as const;
const settle = () => new Promise((resolve) => setTimeout(resolve));
const title = (name: string, position: number) =>
  ({ titleId: name, name, position }) as unknown as ListDetailTitleRow;

/** A list on screen. `leave` stops its order changing, as a page left behind stops. */
function list(...names: string[]) {
  const order = names.map((name, index) => title(name, index + 1));
  let left = false;
  let press!: (title: ListDetailTitleRow) => void;
  function List() {
    press = useTakeOff({
      listId: "list",
      listName: "Comfort shows",
      order,
      setOrder(next) {
        if (left) return;
        order.splice(0, order.length, ...(typeof next === "function" ? next([...order]) : next));
      },
    });
    return null;
  }
  renderToStaticMarkup(createElement(List));
  return {
    takeOff: (name: string) => press(title(name, 0)),
    leave: () => void (left = true),
    shown: () => order.map((one) => one.name),
  };
}

const bar = () => actionToasts.get().offer?.title ?? null;
const tryAgain = () => writeFailures.get()[0].retry!();

beforeEach(() => {
  remove.length = 0;
  wire.placed.length = 0;
  for (const failure of writeFailures.get()) writeFailures.dismiss(failure.id);
  actionToasts.begin();
});

describe("Try again, on a title that did not come off its list", () => {
  it("offers Undo for what it took off, over the bar of a title taken off since", async () => {
    const page = list("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    remove[0](LOST);
    await settle();
    page.takeOff("Ronin");
    remove[1]({ ok: true });
    await settle();
    expect(bar()).toBe("Ronin");

    tryAgain();
    expect(bar()).toBeNull();
    remove[2]({ ok: true });
    await settle();
    expect(bar()).toBe("Heat");
    expect(page.shown()).toEqual(["Fargo"]);
  });

  it("sends the write after the reader has left the list, and Undo puts the title back where it was", async () => {
    const page = list("Heat", "Ronin", "Fargo");
    page.takeOff("Ronin");
    page.leave();
    remove[0](LOST);
    await settle();
    expect(writeFailures.get()).toHaveLength(1);

    tryAgain();
    expect(remove).toHaveLength(2);
    // Pressed again while it is out: still one write.
    tryAgain();
    expect(remove).toHaveLength(2);
    remove[1]({ ok: true });
    await settle();
    expect(writeFailures.get()).toHaveLength(0);
    expect(bar()).toBe("Ronin");

    actionToasts.get().offer!.undo();
    await settle();
    expect(wire.placed).toEqual([2]);
  });

  it("can be lost again after leaving, and still be tried again", async () => {
    const page = list("Heat");
    page.takeOff("Heat");
    page.leave();
    remove[0](LOST);
    await settle();
    tryAgain();
    remove[1](LOST);
    await settle();
    expect(writeFailures.get()).toHaveLength(1);
    tryAgain();
    expect(remove).toHaveLength(3);
  });
});
