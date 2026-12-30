import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";
import { createListOrder, type ListOrder } from "@/app/(signed-in)/lists/[listId]/list-order";
import { useReorder } from "@/app/(signed-in)/lists/[listId]/reorder";
import { useTakeOff } from "@/app/(signed-in)/lists/[listId]/take-off";
import type { ListDetailTitleRow } from "@/db/access";
import { writeFailures } from "@/errors/write-failure";

/**
 * A list's hand order — issue #756. *Once every answer is in, the order on screen is the
 * server's.* The hooks, the order's owner and both message stores are the real ones; the
 * server is a fake that does what `db/access.ts` does with each write, and answers them one
 * at a time in the order they were sent, as Next sends a tab's Server Actions.
 */
type Answer = { ok: true; removed?: boolean } | { ok: false; reference: null };
interface Request {
  readonly sent: string;
  /** Does it to the server's list, and says what the action would answer. */
  readonly apply: () => Answer;
  readonly answer: (outcome: Answer) => void;
}

const wire = vi.hoisted(() => ({ held: [] as unknown[], server: [] as string[] }));
const held = wire.held as Request[];

vi.mock("@/app/(signed-in)/lists/actions", () => {
  const send = (sent: string, apply: () => unknown) =>
    new Promise((answer) => wire.held.push({ sent, apply, answer }));
  const refused = { ok: false, reference: null };
  return {
    // `reorderListMembership`: the title must be on the list, and the place within 1..count.
    reorderListAction: (_list: string, titleId: string, position: number) =>
      send(`move ${titleId} ${position}`, () => {
        const from = wire.server.indexOf(titleId);
        if (from === -1 || position < 1 || position > wire.server.length) return refused;
        wire.server.splice(from, 1);
        wire.server.splice(position - 1, 0, titleId);
        return { ok: true };
      }),
    // `removeTitleFromList`: the rest close up; a title already off is not an error.
    removeTitleFromListAction: (_list: string, titleId: string) =>
      send(`remove ${titleId}`, () => {
        const from = wire.server.indexOf(titleId);
        if (from !== -1) wire.server.splice(from, 1);
        return { ok: true, removed: from !== -1 };
      }),
    // `addTitleToList`: at the end, and a title already there stays where it is.
    addTitleToListAction: (_list: string, titleId: string) =>
      send(`add ${titleId}`, () => {
        if (!wire.server.includes(titleId)) wire.server.push(titleId);
        return { ok: true };
      }),
  };
});

/** Every promise an answer sets off has run by the time this one does. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** The oldest write is answered: `land` does it, `lose` never reaches the server, and
 *  `unheard` does it and loses the answer. */
async function answer(how: "land" | "lose" | "unheard") {
  const request = held.shift();
  if (!request) throw new Error("No write is out.");
  const outcome = how === "lose" ? null : request.apply();
  request.answer(how === "land" ? outcome! : { ok: false, reference: null });
  await settle();
}

const row = (name: string, position = 0) =>
  ({ titleId: name, name, position }) as unknown as ListDetailTitleRow;

/** A list on screen, holding what the server holds. */
function open(...names: string[]) {
  wire.server.splice(0, wire.server.length, ...names);
  const rows = names.map((name, index) => row(name, index + 1));
  let onScreen: readonly ListDetailTitleRow[] = rows;
  const list: ListOrder = createListOrder(rows, (next) => (onScreen = next));
  let move!: (title: ListDetailTitleRow, position: number) => void;
  let takeOff!: (title: ListDetailTitleRow) => void;
  function Page() {
    move = useReorder({ listId: "list", list });
    takeOff = useTakeOff({ listId: "list", listName: "Comfort shows", list });
    return null;
  }
  renderToStaticMarkup(createElement(Page));
  return {
    move: (name: string, position: number) => move(row(name), position),
    takeOff: (name: string) => takeOff(row(name)),
    /** The names on screen, in order, each row's printed number checked against its place. */
    shown() {
      expect(onScreen.map((one) => one.position)).toEqual(onScreen.map((_, index) => index + 1));
      return onScreen.map((one) => one.name);
    },
    /** The page is read again, as a landed write's answer does. */
    readAgain: () => list.read(wire.server.map((name, index) => row(name, index + 1))),
  };
}

const alerts = () => writeFailures.get().map((one) => one.title);
const tryAgain = async (title: string) => {
  const failure = writeFailures.get().find((one) => one.title === title);
  if (!failure) throw new Error(`No alert for ${title}.`);
  failure.retry!();
  await settle();
};
const undo = async () => {
  const offer = actionToasts.get().offer;
  if (!offer) throw new Error("No Undo is offered.");
  actionToasts.dismiss(offer.id);
  offer.undo();
  await settle();
};

beforeEach(() => {
  held.length = 0;
  for (const failure of writeFailures.get()) writeFailures.dismiss(failure.id);
  actionToasts.begin();
});

describe("a lost move's alert", () => {
  it("is one per title: a second title's loss raises its own while the first's stands", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 2);
    await answer("lose");
    page.move("Fargo", 1);
    await answer("lose");

    expect(alerts()).toEqual(["Heat", "Fargo"]);
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);
  });

  it("is not raised a second time when Try again loses the same move", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 3);
    await answer("lose");
    const [first] = writeFailures.get();

    await tryAgain("Heat");
    expect(page.shown()).toEqual(["Ronin", "Fargo", "Heat"]);
    await answer("lose");

    expect(writeFailures.get().map((one) => one.id)).toEqual([first.id]);
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);
  });

  it("is replaced when the same title is moved elsewhere and lost, and tries the newer place", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 2);
    await answer("lose");
    const [older] = writeFailures.get();
    page.move("Heat", 3);
    await answer("lose");

    expect(alerts()).toEqual(["Heat"]);
    expect(writeFailures.get()[0].id).not.toBe(older.id);
    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["move Heat 3"]);
  });

  it("is raised again by the next loss once it has been dismissed", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 2);
    await answer("lose");
    writeFailures.dismiss(writeFailures.get()[0].id);
    page.move("Heat", 2);
    await answer("lose");

    expect(alerts()).toEqual(["Heat"]);
  });

  it("is taken down by a move of its own title landing, and by no other's", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 2);
    await answer("lose");
    page.move("Fargo", 1);
    await answer("land");
    expect(alerts()).toEqual(["Heat"]);

    page.move("Heat", 3);
    await answer("land");
    expect(alerts()).toEqual([]);
  });
});

describe("once every answer is in, the order on screen is the server's", () => {
  it("shows a move that Try again landed, while it is out and after", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 3);
    await answer("lose");
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);

    await tryAgain("Heat");
    expect(page.shown()).toEqual(["Ronin", "Fargo", "Heat"]);
    await answer("land");

    expect(page.shown()).toEqual(["Ronin", "Fargo", "Heat"]);
    expect(wire.server).toEqual(["Ronin", "Fargo", "Heat"]);
    expect(alerts()).toEqual([]);
  });

  it("keeps the two moves that landed when the first of three quick ones is lost", async () => {
    const page = open("Heat", "Ronin", "Fargo", "Alien");
    page.move("Heat", 4);
    page.move("Ronin", 3);
    page.move("Fargo", 4);
    await answer("lose");
    expect(page.shown()).toEqual(["Heat", "Ronin", "Alien", "Fargo"]);
    await answer("land");
    await answer("land");

    expect(wire.server).toEqual(["Heat", "Ronin", "Alien", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("holds with a title taken off and put back while a move is out", async () => {
    const page = open("Heat", "Ronin", "Fargo", "Alien");
    page.move("Heat", 3);
    page.takeOff("Ronin");
    await answer("lose"); // the move
    expect(page.shown()).toEqual(["Heat", "Fargo", "Alien"]);
    await answer("land"); // the take-off
    await undo();
    await answer("land"); // the add
    await answer("land"); // the move back

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo", "Alien"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual(["Heat"]);
  });

  it("puts a title back after a move made while its add was out", async () => {
    const page = open("Heat", "Ronin", "Fargo", "Alien");
    page.takeOff("Ronin");
    await answer("land");
    await undo();
    page.move("Alien", 1);
    expect(page.shown()).toEqual(["Alien", "Heat", "Ronin", "Fargo"]);
    await answer("land"); // the add
    // The move back is sent now, behind the reader's move, and the screen says so.
    expect(page.shown()).toEqual(["Alien", "Ronin", "Heat", "Fargo"]);
    expect(held.map((one) => one.sent)).toEqual(["move Alien 1", "move Ronin 2"]);
    await answer("lose"); // the reader's move
    await answer("land"); // the move back

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo", "Alien"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("leaves a title where the reader moved it while its add was out", async () => {
    const page = open("Heat", "Ronin", "Fargo", "Alien");
    page.takeOff("Ronin");
    await answer("land");
    await undo();
    page.move("Ronin", 4);
    await answer("land"); // the add
    // Undo's own move would put it back over the reader's, so it is not sent.
    expect(held.map((one) => one.sent)).toEqual(["move Ronin 4"]);
    await answer("land");

    expect(wire.server).toEqual(["Heat", "Fargo", "Alien", "Ronin"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("takes a title off again while it is being put back, with no alert, and Undo still knows its place", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Ronin");
    await answer("land");
    await undo();
    page.takeOff("Ronin");
    await answer("land"); // the add
    await answer("land"); // the second take-off
    await answer("land"); // the move back, refused: the title is off
    expect(page.shown()).toEqual(["Heat", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);

    await undo();
    await answer("land");
    await answer("land");
    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("leaves a title at the end when its move back is lost, and its Try again moves it", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    await answer("land");
    await undo();
    await answer("land"); // the add
    await answer("lose"); // the move back
    expect(page.shown()).toEqual(["Ronin", "Fargo", "Heat"]);
    expect(page.shown()).toEqual(wire.server);

    await tryAgain("Heat");
    await answer("land");
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);
  });

  it("undoes a take-off to where the server had the title, not where a lost move showed it", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 3);
    page.takeOff("Heat");
    await answer("lose");
    await answer("land");
    await undo();
    await answer("land");
    await answer("land");

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("does not put back a title that a lost move named and a take-off has since removed", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 2);
    await answer("lose");
    page.takeOff("Heat");
    await answer("land");

    await tryAgain("Heat");
    await answer("land"); // the server refuses a title it does not hold
    expect(wire.server).toEqual(["Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual(["Heat"]);
  });

  it("shows no move to a place the list no longer has, while Try again is out", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 3);
    await answer("lose");
    page.takeOff("Fargo");
    await answer("land");

    await tryAgain("Heat");
    expect(page.shown()).toEqual(["Heat", "Ronin"]);
    await answer("land"); // the server refuses the place

    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual(["Heat"]);
  });

  it("takes the page's own read over a move the server did and never answered", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 3);
    await answer("unheard");
    expect(page.shown()).not.toEqual(wire.server);

    page.move("Fargo", 1);
    await answer("land");
    page.readAgain();

    expect(page.shown()).toEqual(wire.server);
  });

  it("keeps a write that is still out on top of the page's read", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Fargo", 1);
    wire.server.push("Alien"); // added from somewhere else
    page.readAgain();
    expect(page.shown()).toEqual(["Fargo", "Heat", "Ronin", "Alien"]);
    await answer("land");

    expect(page.shown()).toEqual(wire.server);
  });

  it("holds after any mix of moves, losses, retries, take-offs and undos", async () => {
    const reached = { lost: 0, retried: 0, takenOff: 0, putBack: 0, overlapped: 0 };
    for (let seed = 1; seed <= 300; seed += 1) {
      held.length = 0;
      for (const failure of writeFailures.get()) writeFailures.dismiss(failure.id);
      actionToasts.begin();
      let state = seed;
      const random = (below: number) => {
        state = (state * 48271) % 2147483647;
        return state % below;
      };
      const page = open("Heat", "Ronin", "Fargo", "Alien", "Brazil");

      for (let step = 0; step < 40; step += 1) {
        const names = page.shown();
        const roll = random(8);
        if (roll <= 1 && names.length > 0) {
          if (held.length > 0) reached.overlapped += 1;
          page.move(names[random(names.length)], 1 + random(names.length));
        } else if (roll === 2 && names.length > 1) {
          page.takeOff(names[random(names.length)]);
          reached.takenOff += 1;
        } else if (roll === 3 && actionToasts.get().offer) {
          await undo();
          reached.putBack += 1;
        } else if (roll === 4 && alerts().length > 0) {
          await tryAgain(alerts()[random(alerts().length)]);
          reached.retried += 1;
        } else if (held.length > 0) {
          const lose = random(3) === 0;
          if (lose) reached.lost += 1;
          await answer(lose ? "lose" : "land");
        }
      }
      while (held.length > 0) await answer(random(3) === 0 ? "lose" : "land");

      expect(page.shown(), `seed ${seed}`).toEqual(wire.server);
    }
    for (const [what, times] of Object.entries(reached)) expect(times, what).toBeGreaterThan(100);
  });
});
