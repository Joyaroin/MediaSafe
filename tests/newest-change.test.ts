import { describe, expect, it } from "vitest";

import { createNewestChanges, type Answer, type Visit } from "@/errors/newest-change";
import { createWriteFailureStore } from "@/errors/write-failure";

/**
 * Issue #848's rule, over random orders: a change, its answer (landed, lost, late), the
 * reader leaving and coming back, *Try again*, and the saved value chosen again.
 *
 * The server below answers in the order it was asked, and its answers may reach the browser
 * late, in any order. A screen reads the server when it arrives, as a page does. Whenever
 * nothing is left unanswered, the screen must say what the server holds, and a message must
 * stand only for a change that was the newest asked of it and was lost.
 *
 * A list's rename (#850) adds two things: *Cancel*, a new visit of the same screen, and a name
 * another list has, which the server refuses. A refused change counts as never asked for.
 *
 * `CHANGE_SEED=<n>` runs one seed; a failure prints its steps.
 */

/** One setting as the server holds it, and how a control shows it. */
interface Setting<S, V, C> {
  readonly name: string;
  fresh(): S;
  /** Applies a change and answers what the real action would. */
  apply(server: S, change: C): { server: S; value: V } | { server: S; refused: V };
  /** What a page reads. */
  read(server: S): V;
  /** What the control keeps when told the server holds `value`. */
  holds(held: S, value: V, news: readonly string[]): S;
  /** What the control draws from what it keeps. */
  shows(held: S): V;
  /** The control's start, from what a page read. */
  from(read: V): S;
  message(change: C): string;
  tells?(change: C): readonly string[];
  /** A press the reader can make on what is shown. */
  press(shown: V, random: () => number, next: () => number): C;
  /** The press that chooses what is shown, where a control has one. */
  again?(shown: V): C;
  /** What the control shows from the press, where it doesn't wait for the answer. */
  pressed?(change: C): V;
  /** Whether the control has a *Cancel*. */
  cancels?: boolean;
}

/** A display name or a timezone: one message, and a value that can be chosen again. */
const NAME: Setting<string, string, string> = {
  name: "name",
  fresh: () => "start",
  apply: (_, change) => ({ server: change, value: change }),
  read: (server) => server,
  holds: (_, value) => value,
  shows: (held) => held,
  from: (read) => read,
  message: () => "name",
  press: (_shown, _random, next) => `v${next()}`,
  again: (shown) => shown,
};

/** The name another list has. */
const TAKEN = "taken";

/** A list's name: shown as asked from the press, refused where another list has it. */
const RENAME: Setting<string, string, string> = {
  ...NAME,
  name: "list name",
  apply: (server, change) =>
    change === TAKEN ? { server, refused: change } : { server: change, value: change },
  press: (_shown, random, next) => (random() < 0.3 ? TAKEN : `v${next()}`),
  pressed: (change) => change,
  cancels: true,
};

type Watched = "on" | "off" | "renew";

/** *Last watched*: on and off share a message, a new link has its own. */
const LAST_WATCHED: Setting<{ on: boolean; link: number }, string | null, Watched> = {
  name: "last watched",
  fresh: () => ({ on: false, link: 0 }),
  apply(server, change) {
    const after =
      change === "renew"
        ? { ...server, link: server.link + 1 }
        : { ...server, on: change === "on" };
    return {
      server: after,
      value: change === "off" ? null : `link-${after.link}`,
    };
  },
  read: (server) => (server.on ? `link-${server.link}` : null),
  // As the control has it: on and off, and the link, each from whoever told it last.
  holds: (held, value, news) => ({
    on: news.includes("switch") ? value !== null : held.on,
    link: news.includes("link") ? Number(value!.slice(5)) : held.link,
  }),
  shows: (held) => (held.on ? `link-${held.link}` : null),
  from: (read) => (read === null ? { on: false, link: 0 } : { on: true, link: Number(read.slice(5)) }),
  message: (change) => (change === "renew" ? "renew" : "switch"),
  tells: (change) =>
    change === "on" ? ["switch", "link"] : change === "off" ? ["switch"] : ["link"],
  press: (shown, random) => (shown === null ? "on" : random() < 0.5 ? "off" : "renew"),
};

/** Mulberry32: small, seeded, and the same on every machine. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Lets the module's `await` of an answer run on. */
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

interface Request<C, V> {
  readonly change: C;
  /** Its place in the order asked. */
  readonly number: number;
  /** Sent by *Try again*. */
  readonly retried: boolean;
  /** The visit it was sent from. */
  readonly visit: unknown;
  lost: boolean;
  answer(answer: Answer<V>): void;
}

/** Which ways a refusal has reached the browser, so the random orders show they drew each. */
const refusals = new Set<string>();

function world<S, V, C>(setting: Setting<S, V, C>) {
  const failures = createWriteFailureStore();
  const changes = createNewestChanges(failures);
  let server = setting.fresh();
  /** Sent, and not yet at the server. */
  const queue: Request<C, V>[] = [];
  /** Answered by the server, and not yet back in the browser. */
  const answers: (() => void | (() => void))[] = [];
  /** By message: the changes asked of it and not refused, the newest last. */
  const changesAsked = new Map<string, Request<C, V>[]>();
  const newest = (message: string) => changesAsked.get(message)?.at(-1);
  let requests = 0;
  let retrying = false;
  const landings: V[] = [];

  interface Screen {
    held: S;
    shown: V;
    saving: readonly string[];
    /** The name the form says another list has. */
    refused: V | null;
    visit: Visit<V>;
  }
  let screen: Screen | null = null;

  const change = (asked: C) => ({
    message: setting.message(asked),
    title: setting.message(asked),
    tells: setting.tells?.(asked),
    send: () => {
      const message = setting.message(asked);
      const on = screen;
      if (on && setting.pressed) on.shown = setting.pressed(asked);
      return new Promise<Answer<V>>((answer) => {
        const request = {
          change: asked,
          number: (requests += 1),
          retried: retrying,
          visit: on?.visit,
          lost: false,
          answer,
        };
        changesAsked.set(message, [...(changesAsked.get(message) ?? []), request]);
        queue.push(request);
      });
    },
    landed: (value: V) => void landings.push(value),
  });

  /** A visit of the screen that is there: its first, or the one after *Cancel*. */
  function visit(on: Screen): Visit<V> {
    return changes.arrive<V>(setting.name, {
      saving: (messages) => void (on.saving = messages),
      holds: (value, news) => {
        on.held = setting.holds(on.held, value, news);
      },
      draw: () => void (on.shown = setting.shows(on.held)),
      answered: (answer) => {
        if (!answer.ok && "refused" in answer) on.refused = answer.refused;
      },
    });
  }

  /** A refusal reaches the browser. It is said where it answers the newest change. */
  function refused(request: Request<C, V>) {
    const message = setting.message(request.change);
    const isNewest = request.number === requests;
    const on = screen;
    if (on) on.refused = null;
    // A press is told on the visit it was made on, *Try again* on whichever is there.
    const told = isNewest && on !== null && (request.retried || request.visit === on.visit);
    refusals.add(`${request.retried ? "try again" : "press"}, ${told ? "said" : "not said"}`);
    return () => {
      if (on) expect(on.refused, "the words for a name another list has").toBe(told ? request.change : null);
      changesAsked.set(
        message,
        // The answer to *Try again* takes the message's job: nothing older comes back.
        request.retried && told ? [] : changesAsked.get(message)!.filter((one) => one !== request),
      );
    };
  }

  return {
    failures,
    queue,
    answers,
    newest,
    landings: () => landings,
    screen: () => screen,
    server: () => setting.read(server),

    arrive() {
      const read = setting.read(server);
      const arrived = {
        held: setting.from(read),
        shown: read,
        saving: [],
        refused: null,
      } as Omit<Screen, "visit"> as Screen;
      arrived.visit = visit(arrived);
      screen = arrived;
    },

    cancel() {
      screen!.visit.leave();
      screen!.saving = [];
      screen!.visit = visit(screen!);
    },

    leave() {
      screen?.visit.leave();
      screen = null;
    },

    press(asked: C) {
      void screen!.visit.ask(change(asked));
    },

    chooseSaved() {
      const asked = setting.again!(screen!.shown);
      if (screen!.visit.unchanged(setting.message(asked))) changesAsked.set(setting.message(asked), []);
      else void screen!.visit.ask(change(asked));
    },

    async process(lost: boolean) {
      const request = queue.shift()!;
      request.lost = lost;
      if (lost) {
        answers.push(() => request.answer({ ok: false, reference: null }));
        return;
      }
      const applied = setting.apply(server, request.change);
      server = applied.server;
      if ("refused" in applied) {
        answers.push(() => {
          const settled = refused(request);
          request.answer({ ok: false, refused: applied.refused });
          return settled;
        });
        return;
      }
      answers.push(() => request.answer({ ok: true, value: applied.value }));
    },

    async deliver(index = 0) {
      const settled = answers.splice(index, 1)[0]!();
      await settle();
      settled?.();
    },

    async tryAgain(title: string) {
      retrying = true;
      failures.get().find((failure) => failure.title === title)!.retry!();
      retrying = false;
      await settle();
    },

    async drain(random: () => number = () => 0) {
      while (queue.length > 0) await this.process(false);
      while (answers.length > 0) await this.deliver(Math.floor(random() * answers.length));
    },

    atRest() {
      if (screen) {
        expect(screen.shown, "the screen says what the server holds").toEqual(setting.read(server));
        expect(screen.saving, "nothing is shown as saving").toEqual([]);
      }
      const lost = [...changesAsked.keys()].filter((message) => newest(message)?.lost);
      expect(
        failures.get().map((failure) => failure.title).sort(),
        "one message for each newest change that was lost, and no other",
      ).toEqual(lost.sort());
    },
  };
}

async function randomOrder<S, V, C>(setting: Setting<S, V, C>, seed: number, steps: string[]) {
  const random = seeded(seed);
  const w = world(setting);
  let next = 0;
  w.arrive();

  for (let step = 0; step < 60; step += 1) {
    const screen = w.screen();
    const idle = screen !== null && screen.saving.length === 0;
    const moves: [number, string, () => unknown][] = [];
    if (idle) {
      moves.push([4, "press", () => w.press(setting.press(screen.shown, random, () => (next += 1)))]);
      if (setting.again) moves.push([1, "choose the saved value", () => w.chooseSaved()]);
    }
    if (w.queue.length > 0) {
      moves.push([3, "server takes", () => w.process(false)]);
      moves.push([2, "server loses", () => w.process(true)]);
    }
    if (w.answers.length > 0) {
      moves.push([5, "answer", () => w.deliver(Math.floor(random() * w.answers.length))]);
    }
    if (screen && setting.cancels) moves.push([1, "cancel", () => w.cancel()]);
    if (screen) moves.push([1, "leave", () => w.leave()]);
    else moves.push([4, "return", () => w.arrive()]);
    for (const failure of w.failures.get()) {
      moves.push([1, `try again: ${failure.title}`, () => w.tryAgain(failure.title)]);
    }

    let pick = random() * moves.reduce((total, [weight]) => total + weight, 0);
    const [, label, move] = moves.find(([weight]) => (pick -= weight) < 0)!;
    steps.push(label);
    await move();
    await settle();
    if (w.queue.length === 0 && w.answers.length === 0) w.atRest();
  }

  await w.drain(random);
  if (!w.screen()) w.arrive();
  steps.push("drain");
  w.atRest();

  // Each message left sends the newest value asked of it, and goes when that lands.
  for (const failure of [...w.failures.get()]) {
    const wanted = w.newest(failure.title)!.change;
    steps.push(`at the end, try again: ${failure.title}`);
    await w.tryAgain(failure.title);
    expect(w.queue.map((request) => request.change)).toEqual([wanted]);
    await w.drain();
    w.atRest();
  }
  expect(w.failures.get()).toHaveLength(0);
}

const SEEDS = process.env.CHANGE_SEED
  ? [Number(process.env.CHANGE_SEED)]
  : Array.from({ length: 1500 }, (_, index) => index + 1);

describe("random orders", () => {
  for (const setting of [NAME, RENAME, LAST_WATCHED] as Setting<unknown, unknown, unknown>[]) {
    it(`${setting.name}: seeds ${SEEDS[0]} to ${SEEDS.at(-1)}`, async () => {
      refusals.clear();
      for (const seed of SEEDS) {
        const steps: string[] = [];
        try {
          await randomOrder(setting, seed, steps);
        } catch (error) {
          throw new Error(
            `CHANGE_SEED=${seed}\n${steps.join("\n")}\n${(error as Error).message}`,
          );
        }
      }
      if (setting.cancels && !process.env.CHANGE_SEED) {
        expect([...refusals].sort()).toEqual([
          "press, not said",
          "press, said",
          "try again, not said",
          "try again, said",
        ]);
      }
    }, 60_000);
  }
});

describe("a title's message, answered in order", () => {
  const sent: string[] = [];
  const write = (change: string) => ({
    title: "Heat",
    reference: change,
    retry: () => void sent.push(change),
  });
  const start = () => {
    sent.length = 0;
    const failures = createWriteFailureStore();
    const message = createNewestChanges(failures).inOrder("list-title:list:heat");
    return { failures, message };
  };

  it("keeps one message for the same loss again, which sends the newer one", () => {
    const { failures, message } = start();
    message.lost("take off", write("older"));
    message.lost("take off", write("newer"));
    expect(failures.get().map((failure) => failure.reference)).toEqual(["older"]);
    failures.get()[0]!.retry!();
    expect(sent).toEqual(["newer"]);
  });

  it("raises a loss that leaves something else undone afresh, and a landing takes it away", () => {
    const { failures, message } = start();
    message.lost("take off", write("older"));
    message.lost("put back", write("newer"));
    expect(failures.get().map((failure) => failure.reference)).toEqual(["newer"]);
    message.landed();
    expect(failures.get()).toEqual([]);
  });

  it("raises again for a loss after the reader dismissed the message", () => {
    const { failures, message } = start();
    message.lost("take off", write("older"));
    failures.dismiss(failures.get()[0]!.id);
    message.lost("take off", write("newer"));
    expect(failures.get().map((failure) => failure.reference)).toEqual(["newer"]);
  });
});

describe("named orders", () => {
  const titles = (w: ReturnType<typeof world>) => w.failures.get().map((failure) => failure.title);

  it("a newer change that lands takes away the message an earlier visit left", async () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    await w.process(true);
    await w.deliver();
    expect(titles(w)).toEqual(["name"]);
    w.leave();
    w.arrive();
    w.press("Newer");
    await w.drain();
    expect(titles(w)).toEqual([]);
    expect(w.screen()!.shown).toBe("Newer");
  });

  it("a newer change that fails leaves one message, which sends the newer value", async () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    await w.process(true);
    await w.deliver();
    w.leave();
    w.arrive();
    w.press("Newer");
    await w.process(true);
    await w.deliver();
    expect(titles(w)).toEqual(["name"]);
    await w.tryAgain("name");
    expect(w.queue.map((request) => request.change)).toEqual(["Newer"]);
    await w.drain();
    expect(w.screen()!.shown).toBe("Newer");
    expect(titles(w)).toEqual([]);
  });

  for (const lost of [false, true]) {
    const fate = lost ? "lost" : "landed";
    it(`an older answer, ${fate}, after the newer one: nothing changes and nothing is raised`, async () => {
      const w = world(NAME);
      w.arrive();
      w.press("Older");
      await w.process(lost);
      w.leave();
      w.arrive();
      w.press("Newer");
      await w.process(false);
      await w.deliver(1);
      expect(w.landings()).toEqual(["Newer"]);
      await w.deliver();
      expect(w.screen()!.shown).toBe("Newer");
      expect(w.landings(), "what a landed save does is not done for the older one").toEqual([
        "Newer",
      ]);
      expect(titles(w)).toEqual([]);
    });
  }

  it("an older landing is shown and published only once the newer one is lost", async () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    w.leave();
    w.arrive();
    w.press("Newer");
    await w.process(false);
    await w.process(true);
    await w.deliver();
    expect(w.screen()!.shown).toBe("start");
    expect(w.landings()).toEqual([]);
    await w.deliver();
    expect(w.screen()!.shown).toBe("Older");
    expect(w.landings()).toEqual(["Older"]);
    expect(titles(w)).toEqual(["name"]);
  });

  it("keeps an older switch off that is answered after a newer new link", async () => {
    const w = world(LAST_WATCHED);
    w.arrive();
    w.press("on");
    await w.drain();
    w.press("off");
    w.leave();
    w.arrive();
    w.press("renew");
    await w.process(false);
    await w.process(false);
    await w.deliver(1);
    await w.deliver();
    expect(w.screen()!.shown).toBeNull();
  });

  it("sends nothing on Try again while a newer change is on its way", async () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    await w.process(true);
    await w.deliver();
    w.press("Newer");
    await w.tryAgain("name");
    expect(w.queue.map((request) => request.change)).toEqual(["Newer"]);
  });

  it("sends nothing on the other message's Try again either", async () => {
    const w = world(LAST_WATCHED);
    w.arrive();
    w.press("on");
    await w.drain();
    w.press("renew");
    await w.process(true);
    await w.deliver();
    w.press("off");
    await w.tryAgain("renew");
    expect(w.queue.map((request) => request.change)).toEqual(["off"]);
  });

  it("sends a new press while an earlier visit's save is unanswered, but one at a time here", () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    w.press("Twice");
    expect(w.queue).toHaveLength(1);
    w.leave();
    w.arrive();
    expect(w.screen()!.saving).toEqual([]);
    w.press("Newer");
    expect(w.queue.map((request) => request.change)).toEqual(["Older", "Newer"]);
  });

  it("choosing what is saved takes the message away and sends nothing", async () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    await w.process(true);
    await w.deliver();
    w.chooseSaved();
    expect(w.queue).toHaveLength(0);
    expect(titles(w)).toEqual([]);
  });

  it("choosing what is shown is sent while another value may still land", () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    w.leave();
    w.arrive();
    w.chooseSaved();
    expect(w.queue.map((request) => request.change)).toEqual(["Older", "start"]);
  });

  /** A rename of "Older" lost, and its message standing. */
  async function lostRename() {
    const w = world(RENAME);
    w.arrive();
    w.press("Older");
    await w.process(true);
    await w.deliver();
    return w;
  }

  it("leaves an older message standing over a name another list has, and sends the older name", async () => {
    const w = await lostRename();
    w.press(TAKEN);
    await w.drain();
    expect(w.screen()!.refused).toBe(TAKEN);
    expect(w.screen()!.shown).toBe("start");
    await w.tryAgain("name");
    expect(w.queue.map((request) => request.change)).toEqual(["Older"]);
  });

  it("takes the message away once Try again is told the name is another list's", async () => {
    const w = world(RENAME);
    w.arrive();
    w.press(TAKEN);
    await w.process(true);
    await w.deliver();
    expect(titles(w)).toEqual(["name"]);
    await w.tryAgain("name");
    await w.drain();
    expect(titles(w)).toEqual([]);
    expect(w.screen()!.refused).toBe(TAKEN);
  });

  it("keeps the message where Try again is refused with no screen to say it", async () => {
    const w = world(RENAME);
    w.arrive();
    w.press(TAKEN);
    await w.process(true);
    await w.deliver();
    w.leave();
    await w.tryAgain("name");
    await w.drain();
    expect(titles(w)).toEqual(["name"]);
  });

  it("raises for a cancelled rename that was lost, once the newer name is refused", async () => {
    const w = world(RENAME);
    w.arrive();
    w.press("Older");
    w.cancel();
    w.press(TAKEN);
    await w.process(true);
    await w.process(false);
    await w.deliver();
    expect(titles(w), "nothing until the newer one is answered").toEqual([]);
    await w.deliver();
    expect(titles(w)).toEqual(["name"]);
    await w.tryAgain("name");
    expect(w.queue.map((request) => request.change)).toEqual(["Older"]);
  });

  for (const lost of [false, true]) {
    it(`a cancelled rename, ${lost ? "lost" : "landed"}, changes nothing while the newer one is out`, async () => {
      const w = world(RENAME);
      w.arrive();
      w.press("Older");
      w.cancel();
      w.press("Newer");
      await w.process(lost);
      await w.deliver();
      expect(w.screen()!.shown).toBe("Newer");
      expect(titles(w)).toEqual([]);
      await w.drain();
      expect(w.screen()!.shown).toBe("Newer");
      expect(titles(w)).toEqual([]);
    });
  }

  it("raises again for a loss after the reader dismissed the message", async () => {
    const w = world(NAME);
    w.arrive();
    w.press("Older");
    await w.process(true);
    await w.deliver();
    w.failures.dismiss(w.failures.get()[0]!.id);
    w.press("Newer");
    await w.process(true);
    await w.deliver();
    expect(titles(w)).toEqual(["name"]);
  });

  it("raises nothing for a save that threw, and doesn't keep it on its way", async () => {
    const failures = createWriteFailureStore();
    const changes = createNewestChanges(failures);
    let saving: readonly string[] = [];
    const visit = changes.arrive<string>("name", {
      saving: (messages) => void (saving = messages),
      holds: () => {},
      draw: () => {},
    });
    const redirect = new Error("redirect");

    await expect(
      visit.ask({ message: "name", title: "name", send: () => Promise.reject(redirect) }),
    ).rejects.toBe(redirect);

    // The page is on its way to sign-in: the control stays as it was.
    expect(saving).toEqual(["name"]);
    expect(failures.get()).toEqual([]);
    expect(visit.unchanged("name")).toBe(true);
  });
});
