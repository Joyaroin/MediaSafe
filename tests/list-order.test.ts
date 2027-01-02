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
  /** The action throws rather than answering. */
  readonly crash: (error: Error) => void;
}

const wire = vi.hoisted(() => ({ held: [] as unknown[], server: [] as string[] }));
const held = wire.held as Request[];

vi.mock("@/app/(signed-in)/lists/actions", () => {
  const send = (sent: string, apply: () => unknown) =>
    new Promise((answer, crash) => wire.held.push({ sent, apply, answer, crash }));
  const refused = { ok: false, reference: null };
  return {
    // A title still on the list can move as far as its last place.
    reorderListAction: (_list: string, titleId: string, position: number) =>
      send(`move ${titleId} ${position}`, () => {
        const from = wire.server.indexOf(titleId);
        if (from === -1) return { ...refused, reason: "missing" };
        if (position < 1) return refused;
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
    // `addTitleToList`: at the place, or at the end of a shorter list, and the rows from
    // there on move down. A title already there stays where it is.
    addTitleToListAction: (_list: string, titleId: string, place?: number) =>
      send(`add ${titleId}${place === undefined ? "" : ` ${place}`}`, () => {
        const at = place === undefined ? wire.server.length : place - 1;
        if (!wire.server.includes(titleId)) wire.server.splice(at, 0, titleId);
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

function clear() {
  held.length = 0;
  for (const failure of writeFailures.get()) writeFailures.dismiss(failure.id);
  actionToasts.begin();
}
beforeEach(clear);

/** Nothing out, no alert and no bar, and the seed's own draws. */
function startOver(seed: number) {
  clear();
  let state = seed;
  return (below: number) => {
    state = (state * 48271) % 2147483647;
    return state % below;
  };
}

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

describe("a lost take-off's alert", () => {
  /** Taken off, put back, and taken off again while the add is out. */
  async function takenOffTwice() {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    await answer("land");
    await undo();
    page.takeOff("Heat");
    return page;
  }

  it("takes the title off from Try again, when a take-off pressed during an Undo is lost", async () => {
    const page = await takenOffTwice();
    await answer("land"); // the add
    await answer("lose"); // the second take-off
    expect(alerts()).toEqual(["Heat"]);
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);

    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["remove Heat"]);
    await answer("land");
    expect(alerts()).toEqual([]);
    expect(page.shown()).toEqual(["Ronin", "Fargo"]);
  });

  it("replaces the alert of an Undo lost before it", async () => {
    await takenOffTwice();
    await answer("lose"); // the add
    const [older] = writeFailures.get();
    await answer("lose"); // the second take-off

    expect(alerts()).toEqual(["Heat"]);
    expect(writeFailures.get()[0].id).not.toBe(older.id);
    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["remove Heat"]);
  });

  it("says the newest of two lost take-offs, with an Undo tried again between them", async () => {
    const page = await takenOffTwice();
    await answer("lose"); // the add
    await tryAgain("Heat"); // the Undo's, sent behind the second take-off
    await answer("lose"); // the second take-off
    page.takeOff("Heat");
    await answer("land"); // the add
    expect(alerts()).toEqual([]);
    await answer("lose"); // the newest take-off

    expect(alerts()).toEqual(["Heat"]);
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["remove Heat"]);
  });

  it("is not raised a second time when Try again is lost", async () => {
    const page = open("Heat", "Ronin");
    page.takeOff("Heat");
    await answer("lose");
    const [first] = writeFailures.get();
    await tryAgain("Heat");
    await answer("lose");

    expect(writeFailures.get().map((one) => one.id)).toEqual([first.id]);
  });
});

describe("Undo, which is one write — issue #782", () => {
  /** Heat taken off, landed, and Undo pressed: its write is out. */
  async function undoing() {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    await answer("land");
    await undo();
    return page;
  }

  it("puts the title back at its place with one write, on screen while it is out", async () => {
    const page = await undoing();
    expect(held.map((one) => one.sent)).toEqual(["add Heat 1"]);
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);

    await answer("land");
    expect(held).toEqual([]);
    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);
  });

  it("is said when it is refused, and Try again sends the same write, one alert", async () => {
    const page = await undoing();
    await answer("lose");
    expect(alerts()).toEqual(["Heat"]);
    expect(page.shown()).toEqual(["Ronin", "Fargo"]);
    page.readAgain();
    expect(page.shown()).toEqual(wire.server);
    const [first] = writeFailures.get();

    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["add Heat 1"]);
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);
    await answer("lose");
    expect(writeFailures.get().map((one) => one.id)).toEqual([first.id]);

    await tryAgain("Heat");
    await answer("land");
    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);
  });

  it("is said when its action throws", async () => {
    const page = await undoing();
    held.shift()!.crash(new Error("Failed to fetch"));
    await settle();

    expect(alerts()).toEqual(["Heat"]);
    expect(page.shown()).toEqual(wire.server);
    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["add Heat 1"]);
  });

  it("is said when the server did it and the answer never came, and Try again changes nothing", async () => {
    const page = await undoing();
    await answer("unheard");
    expect(alerts()).toEqual(["Heat"]);
    page.readAgain();
    expect(page.shown()).toEqual(["Heat", "Ronin", "Fargo"]);

    await tryAgain("Heat");
    await answer("land");
    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);
  });

  it("goes back where it was while another title's Undo is still out", async () => {
    const page = await undoing();
    page.takeOff("Ronin");
    while (held.length > 0) await answer("land");
    await undo();
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("leaves the title at its place when the reader's move made during it is lost", async () => {
    const page = await undoing();
    page.move("Heat", 2);
    await answer("land"); // the add
    await answer("lose"); // the move

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual(["Heat"]);
    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["move Heat 2"]);
  });

  it("keeps its place when another title is taken off before it is answered", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Ronin");
    await answer("land");
    await undo();
    page.takeOff("Heat");
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("goes back where it was after another title's take-off was lost", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    await answer("lose");
    page.takeOff("Fargo");
    await answer("land");
    await undo();
    page.move("Heat", 3);
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Ronin", "Fargo", "Heat"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("goes back first when the take-off of a title above it, pressed during another Undo, was lost", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Ronin");
    await answer("land");
    await undo();
    page.takeOff("Heat");
    page.takeOff("Ronin");
    await answer("land"); // the add
    await answer("lose"); // Heat's take-off
    await answer("land"); // Ronin's
    await undo();
    await answer("land");

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual(["Heat"]);
  });

  it("of a list's last title leaves no alert when another is taken off before it is answered", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Fargo");
    await answer("land");
    await undo();
    page.takeOff("Heat");
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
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

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo", "Alien"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual(["Heat"]);
  });

  it("keeps a move made while an Undo is out, on top of the title put back", async () => {
    const page = open("Heat", "Ronin", "Fargo", "Alien");
    page.takeOff("Ronin");
    await answer("land");
    await undo();
    page.move("Alien", 1);
    expect(page.shown()).toEqual(["Alien", "Heat", "Ronin", "Fargo"]);
    expect(held.map((one) => one.sent)).toEqual(["add Ronin 2", "move Alien 1"]);
    await answer("land"); // the add
    expect(page.shown()).toEqual(["Alien", "Heat", "Ronin", "Fargo"]);
    await answer("lose"); // the reader's move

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
    await answer("land"); // the move

    expect(held).toEqual([]);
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
    expect(page.shown()).toEqual(["Heat", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);

    await undo();
    await answer("land");
    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("undoes a second take-off to where the reader had moved the title since the first Undo", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    await answer("land");
    await undo();
    page.move("Heat", 3);
    page.takeOff("Heat");
    while (held.length > 0) await answer("land");
    await undo();
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Ronin", "Fargo", "Heat"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("undoes a third take-off to the title's place", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    await answer("land");
    await undo();
    page.takeOff("Heat");
    await answer("land"); // the add
    await answer("land"); // the second take-off
    await undo();
    page.takeOff("Heat");
    while (held.length > 0) await answer("land");
    await undo();
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("undoes a second take-off to where another title's take-off had left the title", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Ronin");
    await answer("land");
    await undo();
    page.takeOff("Heat");
    expect(page.shown()).toEqual(["Ronin", "Fargo"]);
    page.takeOff("Ronin");
    while (held.length > 0) await answer("land");
    await undo();
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("undoes a second take-off to where another title's move had left the title", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.takeOff("Heat");
    await answer("land");
    await undo();
    page.move("Fargo", 1);
    expect(page.shown()).toEqual(["Fargo", "Heat", "Ronin"]);
    page.takeOff("Heat");
    while (held.length > 0) await answer("land");
    await undo();
    while (held.length > 0) await answer("land");

    expect(wire.server).toEqual(["Fargo", "Heat", "Ronin"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("undoes a take-off to where the server had the title, not where a lost move showed it", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 3);
    page.takeOff("Heat");
    await answer("lose");
    await answer("land");
    await undo();
    await answer("land");

    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
  });

  it("takes away a lost move when its title is taken off and leaves it gone after Undo", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 2);
    await answer("lose");
    page.takeOff("Heat");
    await answer("land");

    expect(alerts()).toEqual([]);
    expect(wire.server).toEqual(["Ronin", "Fargo"]);
    await undo();
    await answer("land");
    expect(wire.server).toEqual(["Heat", "Ronin", "Fargo"]);
    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);
  });

  it("takes away a lost move when the server no longer has that title", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 2);
    await answer("lose");
    wire.server.shift();
    page.readAgain();

    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["move Heat 2"]);
    await answer("land");

    expect(alerts()).toEqual([]);
    expect(page.shown()).toEqual(["Ronin", "Fargo"]);
  });

  it("retries the original place and shows the title at the end of a shorter list", async () => {
    const page = open("Heat", "Ronin", "Fargo");
    page.move("Heat", 3);
    await answer("lose");
    page.takeOff("Fargo");
    await answer("land");

    await tryAgain("Heat");
    expect(held.map((one) => one.sent)).toEqual(["move Heat 3"]);
    expect(page.shown()).toEqual(["Ronin", "Heat"]);
    await answer("land");

    expect(page.shown()).toEqual(wire.server);
    expect(alerts()).toEqual([]);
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

  it("puts every title where the presses say, in any order of take-off, move and Undo", async () => {
    const reached = { again: 0, undone: 0, moved: 0, othersOut: 0 };
    for (let seed = 1; seed <= 1000; seed += 1) {
      const random = startOver(seed);
      const page = open("Heat", "Ronin", "Fargo", "Alien");
      // Each press done at once and whole, to a list of its own.
      const said = ["Heat", "Ronin", "Fargo", "Alien"];
      const cameOff = new Map<string, number>();

      for (let step = 0; step < 30; step += 1) {
        const name = said[random(said.length)];
        const at = said.indexOf(name);
        const roll = random(6);
        if (roll <= 1 && at !== -1) {
          if (held.length > 0) reached.again += 1;
          page.takeOff(name);
          cameOff.set(name, at);
          said.splice(at, 1);
        } else if (roll === 2 && at !== -1) {
          const to = random(said.length);
          page.move(name, to + 1);
          said.splice(at, 1);
          said.splice(to, 0, name);
          reached.moved += 1;
        } else if (roll === 3 && actionToasts.get().offer) {
          const off = actionToasts.get().offer!.title!;
          if (held.some((one) => !one.sent.includes(off))) reached.othersOut += 1;
          await undo();
          said.splice(cameOff.get(off)!, 0, off);
          reached.undone += 1;
        } else if (held.length > 0) {
          await answer("land");
        }
        expect(page.shown(), `seed ${seed}, step ${step}`).toEqual(said);
      }
      while (held.length > 0) await answer("land");

      expect(wire.server, `seed ${seed}`).toEqual(said);
      expect(page.shown(), `seed ${seed}`).toEqual(said);
      expect(alerts(), `seed ${seed}`).toEqual([]);
    }
    for (const [what, times] of Object.entries(reached)) expect(times, what).toBeGreaterThan(100);
  });

  it("says every lost write of a title it still holds, until a later press or the reader answers it", async () => {
    let lost = 0;
    for (let seed = 1; seed <= 500; seed += 1) {
      const random = startOver(seed);
      const page = open("Heat", "Ronin", "Fargo");
      const titleOf = (request: Request) => request.sent.split(" ")[1];
      /** The press each write out belongs to, and each title's newest. */
      const pressOf = new Map<Request, number>();
      const newest = new Map<string, number>();
      /** Titles whose newest press was lost, with its alert not yet answered. */
      const unsaved = new Set<string>();
      let press = 0;
      const pressing = async (name: string, act: () => unknown) => {
        const before = held.length;
        await act();
        if (held.length === before) return;
        newest.set(name, (press += 1));
        unsaved.delete(name);
        pressOf.set(held.at(-1)!, press);
      };

      for (let step = 0; step < 60; step += 1) {
        const names = page.shown();
        const name = names[random(names.length)];
        const roll = random(8);
        if (roll <= 1 && names.length > 0) await pressing(name, () => page.takeOff(name));
        else if (roll === 2 && names.length > 0) {
          await pressing(name, () => page.move(name, 1 + random(names.length)));
        } else if (roll === 3 && actionToasts.get().offer) {
          await pressing(actionToasts.get().offer!.title!, undo);
        } else if (roll === 4 && alerts().length > 0) {
          const again = alerts()[random(alerts().length)];
          await pressing(again, () => tryAgain(again));
        } else if (roll === 5 && alerts().length > 0) {
          const failure = writeFailures.get()[random(alerts().length)];
          writeFailures.dismiss(failure.id);
          if (!alerts().includes(failure.title)) unsaved.delete(failure.title);
        } else if (held.length > 0) {
          const request = held[0];
          const title = titleOf(request);
          const of = pressOf.get(request)!;
          const lose = random(2) === 0;
          await answer(lose ? "lose" : "land");
          const moot = request.sent.startsWith("move") && !wire.server.includes(title);
          if (lose && !moot) {
            lost += 1;
            expect(alerts(), `seed ${seed}, step ${step}: ${request.sent}`).toContain(title);
            if (of === newest.get(title)) unsaved.add(title);
          }
        }
        for (const title of unsaved) {
          expect(alerts(), `seed ${seed}, step ${step}: ${title}`).toContain(title);
        }
      }
    }
    expect(lost).toBeGreaterThan(1000);
  });

  it("holds after any mix of moves, losses, retries, take-offs and undos", async () => {
    const reached = { lost: 0, retried: 0, takenOff: 0, putBack: 0, overlapped: 0 };
    for (let seed = 1; seed <= 300; seed += 1) {
      const random = startOver(seed);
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
