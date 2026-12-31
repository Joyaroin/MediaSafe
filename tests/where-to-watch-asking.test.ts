import { describe, expect, it } from "vitest";

import {
  AT_ONCE,
  createAsking,
  GIVE_UP_MS,
  KEPT_MS,
  type Asking,
} from "@/app/(signed-in)/up-next/where-to-watch-asking";

/**
 * How Tonight asks where to watch — issue #773, spec #722 §9. The module has no React, and its
 * clock and fetch are handed in: a test answers, fails or loses each request itself, and moves
 * the clock. Nothing here waits for time.
 */

const HOUR = 60 * 60 * 1000;
const ANSWER = { services: [{ name: "Netflix", logoPath: "/netflix.jpg" }], rentOrBuy: false };

interface Sent {
  readonly path: string;
  readonly redirect: string;
  readonly signal: AbortSignal;
  /** A response with this status and body. A body that isn't given can't be read. */
  answer(body?: unknown, status?: number): void;
  /** No response. */
  lose(): void;
  /** Neither answered nor lost yet. */
  open: boolean;
}

/** An asking over a fetch and a clock the test works. */
function world() {
  const sent: Sent[] = [];
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();

  const asking = createAsking({
    fetch: (path, { redirect, signal }) =>
      new Promise((resolve, reject) => {
        const one: Sent = {
          path,
          redirect,
          signal,
          open: true,
          answer(body, status = 200) {
            one.open = false;
            resolve({
              status,
              json: () =>
                body === undefined ? Promise.reject(new SyntaxError("no body")) : Promise.resolve(body),
            });
          },
          lose() {
            one.open = false;
            reject(new TypeError("Failed to fetch"));
          },
        };
        /* An aborted request is over, as a real one is. */
        signal.addEventListener("abort", () => {
          one.open = false;
        });
        sent.push(one);
      }),
    clock: {
      now: () => now,
      after(ms, run) {
        const timer = { at: now + ms, run };
        timers.add(timer);
        return () => timers.delete(timer);
      },
    },
  });

  /** Everything already answered is taken in, and whatever it frees is sent. */
  const settle = () => new Promise<void>((done) => setImmediate(done));

  return {
    asking,
    sent,
    settle,
    async pass(ms: number) {
      now += ms;
      for (const timer of [...timers]) {
        if (timer.at > now) continue;
        timers.delete(timer);
        timer.run();
      }
      await settle();
    },
    paths: () => sent.map((one) => one.path.replace("/api/where-to-watch/", "")),
    open: () => sent.filter((one) => one.open),
    /** The open request for this title. */
    of(tmdbId: number): Sent {
      const one = sent.find((s) => s.open && s.path.endsWith(`/${tmdbId}`));
      if (one === undefined) throw new Error(`Title ${tmdbId} has no open request.`);
      return one;
    },
    timers,
  };
}

/** The screen as it opens: the pick, then rows, by id. */
function screen(asking: Asking, pick: number | null, rows: readonly number[]) {
  const card = pick === null ? () => {} : asking.want("show", pick, "pick");
  const offs = rows.map((id) => asking.want("show", id, "row"));
  return {
    leave() {
      card();
      for (const off of offs) off();
    },
    row: (id: number) => offs[rows.indexOf(id)]!,
    card,
  };
}

const ids = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe("one queue, at most four open", () => {
  it("asks the pick first and then the rows in order, one more as each is answered", async () => {
    const w = world();
    screen(w.asking, 1, ids(2, 8));
    await w.settle();
    expect(AT_ONCE).toBe(4);
    expect(w.paths()).toEqual(["show/1", "show/2", "show/3", "show/4"]);

    w.of(3).answer(ANSWER);
    await w.settle();
    expect(w.paths()).toEqual(["show/1", "show/2", "show/3", "show/4", "show/5"]);
    expect(w.open()).toHaveLength(4);
  });

  it("asks the pick first whichever place came onto the screen first", async () => {
    const w = world();
    for (const id of ids(2, 6)) w.asking.want("show", id, "row");
    w.asking.want("film", 1, "pick");
    await w.settle();

    expect(w.paths()).toEqual(["film/1", "show/2", "show/3", "show/4"]);
  });

  it("asks a new pick next, ahead of the rows still waiting", async () => {
    const w = world();
    const first = screen(w.asking, 1, ids(2, 8));
    await w.settle();

    first.card();
    w.asking.want("show", 20, "pick");
    await w.settle();
    expect(w.open()).toHaveLength(4);

    w.of(2).lose();
    await w.settle();
    expect(w.paths().at(-1)).toBe("show/20");
  });

  it("asks a row that becomes the pick next", async () => {
    const w = world();
    const first = screen(w.asking, 1, ids(2, 8));
    await w.settle();

    first.card();
    w.asking.want("show", 7, "pick");
    first.row(7)();
    w.of(1).answer(ANSWER);
    await w.settle();

    expect(w.paths().at(-1)).toBe("show/7");
  });

  it("does not ask for a row that left the screen before its turn", async () => {
    const w = world();
    const first = screen(w.asking, 1, ids(2, 6));
    await w.settle();

    first.row(5)();
    w.of(1).answer(ANSWER);
    await w.settle();

    expect(w.paths().at(-1)).toBe("show/6");
  });

  /**
   * Five titles, four open and one waiting, then every title's request ending in every order
   * and each way: answered, lost, or given up on with its answer arriving afterwards.
   */
  it("ends the same whatever the order of answers, lost requests and late ones", async () => {
    const ENDS = ["answered", "lost", "late"] as const;
    let runs = 0;
    const TITLES = ids(1, 5);

    async function run(choices: readonly [number, (typeof ENDS)[number]][]): Promise<void> {
      const w = world();
      screen(w.asking, 1, ids(2, 5));
      await w.settle();
      const expected = new Map<number, unknown>();
      const late: Sent[] = [];

      for (const [at, end] of choices) {
        const open = w.open();
        const one = open[at]!;
        const id = Number(one.path.split("/").at(-1));
        if (end === "answered") {
          one.answer(ANSWER);
          expected.set(id, ANSWER);
          await w.settle();
        } else if (end === "lost") {
          one.lose();
          expected.set(id, "failed");
          await w.settle();
        } else {
          /* The others are answered in their own turn; this clock only ends what is open
             when it passes, so give up on all that are open, and answer them late. */
          for (const other of open) expected.set(Number(other.path.split("/").at(-1)), "failed");
          late.push(...open);
          await w.pass(GIVE_UP_MS);
        }
        expect(w.open().length).toBeLessThanOrEqual(AT_ONCE);
      }
      for (const one of late) one.answer(ANSWER);
      await w.settle();

      if (expected.size < TITLES.length) return;
      runs += 1;
      expect(w.paths()).toEqual(TITLES.map((id) => `show/${id}`));
      for (const id of TITLES) expect(w.asking.answer("show", id)).toEqual(expected.get(id));
      expect(w.timers.size).toBe(0);
    }

    /* Depth first over every choice of which open request ends next, and how. */
    async function walk(choices: [number, (typeof ENDS)[number]][]): Promise<void> {
      const w = world();
      screen(w.asking, 1, ids(2, 5));
      await w.settle();
      for (const [at, end] of choices) {
        const open = w.open();
        if (end === "answered") open[at]!.answer(ANSWER);
        else if (end === "lost") open[at]!.lose();
        else await w.pass(GIVE_UP_MS);
        await w.settle();
      }
      const open = w.open().length;
      if (open === 0) return run(choices);
      for (let at = 0; at < open; at += 1) {
        for (const end of ENDS) {
          /* Giving up takes every open request, so it is one choice and not one each. */
          if (end === "late" && at > 0) continue;
          await walk([...choices, [at, end]]);
        }
      }
    }

    await walk([]);
    /* The setup: the walk reached ends. */
    expect(runs).toBeGreaterThan(1000);
  });
});

describe("ten seconds", () => {
  it("gives up at ten and not before, frees the request and ignores what comes after", async () => {
    const w = world();
    screen(w.asking, 1, ids(2, 5));
    await w.settle();
    expect(GIVE_UP_MS).toBe(10_000);

    await w.pass(GIVE_UP_MS - 1);
    expect(w.asking.answer("show", 1)).toBeUndefined();
    const first = w.of(1);
    expect(first.signal.aborted).toBe(false);

    await w.pass(1);
    expect(w.asking.answer("show", 1)).toBe("failed");
    expect(first.signal.aborted).toBe(true);
    /* Its place went to the row waiting. */
    expect(w.paths()).toContain("show/5");

    first.answer(ANSWER);
    await w.settle();
    expect(w.asking.answer("show", 1)).toBe("failed");
  });

  it("counts each title's ten seconds from when it is sent", async () => {
    const w = world();
    screen(w.asking, 1, ids(2, 5));
    await w.settle();
    await w.pass(6_000);
    w.of(1).answer(ANSWER);
    await w.settle();

    await w.pass(GIVE_UP_MS - 6_000);
    /* The first four are given up on, the fifth has six seconds left. */
    expect(w.asking.answer("show", 2)).toBe("failed");
    expect(w.asking.answer("show", 5)).toBeUndefined();
    await w.pass(6_000);
    expect(w.asking.answer("show", 5)).toBe("failed");
  });
});

describe("what counts as an answer", () => {
  async function answerOf(end: (one: Sent) => void) {
    const w = world();
    screen(w.asking, 1, []);
    await w.settle();
    end(w.of(1));
    await w.settle();
    return w.asking.answer("show", 1);
  }

  it("takes the route's 200, keeping only what draws a service", async () => {
    const answer = await answerOf((one) =>
      one.answer({
        services: [{ name: "Crave", logoPath: null, price: 4 }],
        rentOrBuy: true,
        region: "CA",
      }),
    );
    expect(answer).toEqual({ services: [{ name: "Crave", logoPath: null }], rentOrBuy: true });
  });

  it("does not follow a redirect", async () => {
    const w = world();
    screen(w.asking, 1, []);
    await w.settle();
    expect(w.sent[0]!.redirect).toBe("manual");
    expect(w.sent[0]!.path).toBe("/api/where-to-watch/show/1");
  });

  it.each([
    ["a redirect, unfollowed", 0],
    ["an ended session", 401],
    ["a title not there", 404],
    ["an error", 500],
    ["another success", 201],
  ])("reads %s as failed, whatever its body", async (_, status) => {
    expect(await answerOf((one) => one.answer(ANSWER, status))).toBe("failed");
  });

  it.each<[string, unknown]>([
    ["no body", undefined],
    ["null", null],
    ["a sentence", "Netflix"],
    ["a list", []],
    ["nothing in it", {}],
    ["no rentOrBuy", { services: [] }],
    ["a rentOrBuy that isn't one", { services: [], rentOrBuy: "yes" }],
    ["services that aren't a list", { services: {}, rentOrBuy: false }],
    ["a service that is null", { services: [null], rentOrBuy: false }],
    ["a service with no name", { services: [{ logoPath: null }], rentOrBuy: false }],
    ["an empty name", { services: [{ name: "", logoPath: null }], rentOrBuy: false }],
    ["a blank name", { services: [{ name: "  \n", logoPath: null }], rentOrBuy: false }],
    ["a name that isn't words", { services: [{ name: 8, logoPath: null }], rentOrBuy: false }],
    ["a logo that isn't a path", { services: [{ name: "Tubi", logoPath: 8 }], rentOrBuy: false }],
    ["no logo named", { services: [{ name: "Tubi" }], rentOrBuy: false }],
  ])("reads a 200 with %s as failed", async (_, body) => {
    expect(await answerOf((one) => one.answer(body))).toBe("failed");
  });

  it("reads no response as failed", async () => {
    expect(await answerOf((one) => one.lose())).toBe("failed");
  });

  it("reads a fetch that throws as failed", async () => {
    const asking = createAsking({
      fetch: () => {
        throw new TypeError("no network");
      },
      clock: { now: () => 0, after: () => () => {} },
    });
    asking.want("film", 1, "pick");
    await new Promise((done) => setImmediate(done));
    expect(asking.answer("film", 1)).toBe("failed");
  });

  it("keeps a film and a show of one id apart", async () => {
    const w = world();
    w.asking.want("film", 1, "pick");
    w.asking.want("show", 1, "row");
    await w.settle();
    w.sent[0]!.answer(ANSWER);
    await w.settle();

    expect(w.paths()).toEqual(["film/1", "show/1"]);
    expect(w.asking.answer("film", 1)).toEqual(ANSWER);
    expect(w.asking.answer("show", 1)).toBeUndefined();
  });
});

describe("what is kept", () => {
  async function answered(w: ReturnType<typeof world>, pick: number, rows: readonly number[]) {
    const here = screen(w.asking, pick, rows);
    await w.settle();
    while (w.open().length > 0) {
      w.open()[0]!.answer(ANSWER);
      await w.settle();
    }
    return here;
  }

  it("asks nothing twice, however the screen changes", async () => {
    const w = world();
    const first = await answered(w, 1, ids(2, 6));
    const count = w.sent.length;

    first.leave();
    screen(w.asking, 2, [1, 3, 4, 5, 6]);
    w.asking.open();
    await w.settle();

    expect(w.sent).toHaveLength(count);
    expect(w.asking.answer("show", 1)).toEqual(ANSWER);
  });

  it("keeps an answer for six hours, and then asks again", async () => {
    const w = world();
    expect(KEPT_MS).toBe(6 * HOUR);
    (await answered(w, 1, [])).leave();

    await w.pass(KEPT_MS - 1);
    screen(w.asking, 1, []).leave();
    await w.settle();
    expect(w.sent).toHaveLength(1);

    await w.pass(1);
    screen(w.asking, 1, []);
    await w.settle();
    expect(w.sent).toHaveLength(2);
    expect(w.asking.answer("show", 1)).toBeUndefined();
  });

  it("takes no answer off a screen it is on, until Tonight is opened", async () => {
    const w = world();
    await answered(w, 1, [2]);
    await w.pass(KEPT_MS);
    /* A new render asks for the same places again. */
    screen(w.asking, 1, [2]);
    await w.settle();
    expect(w.sent).toHaveLength(2);
    expect(w.asking.answer("show", 1)).toEqual(ANSWER);

    w.asking.open();
    await w.settle();
    expect(w.sent).toHaveLength(4);
  });

  it("keeps a failure until Tonight is opened, and then asks once more", async () => {
    const w = world();
    screen(w.asking, 1, [2, 3]);
    await w.settle();
    w.of(1).lose();
    w.of(2).answer(ANSWER);
    w.of(3).answer(undefined, 500);
    await w.settle();

    /* A mark, a time choice, a new render: the same places, or others and back. */
    screen(w.asking, 1, [2, 3]).leave();
    screen(w.asking, 2, [1, 3]);
    await w.settle();
    expect(w.sent).toHaveLength(3);
    expect(w.asking.answer("show", 1)).toBe("failed");

    w.asking.open();
    expect(w.asking.answer("show", 1)).toBeUndefined();
    await w.settle();
    w.asking.open();
    await w.settle();
    expect(w.paths().slice(3).sort()).toEqual(["show/1", "show/3"]);
    expect(w.asking.answer("show", 2)).toEqual(ANSWER);
  });
});

describe("leaving and coming back", () => {
  it("sends nothing more once the reader has left, and keeps what comes back", async () => {
    const w = world();
    const first = screen(w.asking, 1, ids(2, 9));
    await w.settle();
    first.leave();

    w.of(1).answer(ANSWER);
    w.of(2).lose();
    await w.settle();
    await w.pass(GIVE_UP_MS);

    expect(w.sent).toHaveLength(4);
    expect(w.asking.answer("show", 1)).toEqual(ANSWER);
  });

  it("asks what is left on coming back, and not what is still out", async () => {
    const w = world();
    const first = screen(w.asking, 1, ids(2, 7));
    await w.settle();
    first.leave();
    w.of(1).answer(ANSWER);
    w.of(2).lose();
    await w.settle();

    /* Back, with 3 and 4 still out. */
    w.asking.open();
    screen(w.asking, 1, ids(2, 7));
    await w.settle();

    expect(w.paths()).toEqual(["show/1", "show/2", "show/3", "show/4", "show/2", "show/5"]);
    expect(w.open()).toHaveLength(4);
  });

  it("asks again when a failure lands between Tonight opening and its places arriving", async () => {
    const w = world();
    const first = screen(w.asking, 1, []);
    await w.settle();
    first.leave();
    w.of(1).lose();
    await w.settle();

    screen(w.asking, 1, []);
    w.asking.open();
    await w.settle();

    expect(w.sent).toHaveLength(2);
  });

  it("takes a place left twice as left once", async () => {
    const w = world();
    const held = ids(2, 5).map((id) => w.asking.want("show", id, "row"));
    const one = w.asking.want("show", 6, "row");
    w.asking.want("show", 6, "row");
    one();
    one();
    await w.settle();
    held[0]!();
    w.of(2).answer(ANSWER);
    await w.settle();

    expect(w.paths().at(-1)).toBe("show/6");
  });
});

describe("one reader's answers", () => {
  it("are never another's, not one kept, out or waiting", async () => {
    const w = world();
    w.asking.forReader("first");
    const first = screen(w.asking, 1, ids(2, 6));
    await w.settle();
    w.of(1).answer(ANSWER);
    await w.settle();
    const out = w.open();
    first.leave();

    w.asking.forReader("second");
    expect(w.asking.answer("show", 1)).toBeUndefined();
    expect(out.every((one) => one.signal.aborted)).toBe(true);
    screen(w.asking, 1, [2]);
    await w.settle();
    expect(w.open()).toHaveLength(2);

    for (const one of out) one.answer({ services: [], rentOrBuy: true });
    await w.settle();
    expect(w.asking.answer("show", 2)).toBeUndefined();
  });

  it("stay when the same reader comes again", async () => {
    const w = world();
    w.asking.forReader("first");
    screen(w.asking, 1, []);
    await w.settle();
    w.of(1).answer(ANSWER);
    await w.settle();

    w.asking.forReader("first");

    expect(w.asking.answer("show", 1)).toEqual(ANSWER);
  });
});

describe("whoever draws an answer", () => {
  it("is told when one arrives and when a failure is forgotten", async () => {
    const w = world();
    let told = 0;
    const off = w.asking.subscribe(() => {
      told += 1;
    });
    screen(w.asking, 1, []);
    await w.settle();
    expect(told).toBe(0);
    w.of(1).lose();
    await w.settle();
    expect(told).toBe(1);
    w.asking.open();
    expect(told).toBe(2);

    off();
    await w.settle();
    w.of(1).answer(ANSWER);
    await w.settle();
    expect(told).toBe(2);
  });
});
