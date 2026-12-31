import { readFileSync } from "node:fs";
import { join } from "node:path";

import { redirect } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  LIVE_FACT_FAILURE,
  SERVICES_FAILURE,
  WHERE_TO_WATCH_FAILURE,
} from "@/app/(signed-in)/library/live-fact-copy";
import type { Outcome } from "@/app/(signed-in)/library/live-facts";
import { RETRY_LIMIT_MS, answerToRetry, endVisit } from "@/app/(signed-in)/library/retry-answer";
import { TMDB_REQUEST_TIMEOUT_MS } from "@/tmdb/request-limit";

/**
 * The sentence a live-only section of title detail says when its read failed.
 *
 * Tested as a string and off the component's source rather than rendered, because
 * `live-title-facts.tsx`'s import graph reaches `title-detail-actions.ts` →
 * `tmdb/catalogue.ts`, which is `import "server-only"` and throws on import outside Next's
 * own build. `tests/programme-note.test.ts` records the same boundary. That is why
 * `live-fact-copy.ts` exists: it has no imports, so the sentence is reachable here.
 */
describe("the live-fact failure sentence", () => {
  it("says the rest of the page is fine", () => {
    expect(LIVE_FACT_FAILURE).toBe("This did not load. The rest of the page is fine.");
  });

  /**
   * It says something failed, without claiming the catalogue is empty. *TMDB has nothing
   * for this* over a request that timed out is the same lie `tvtracker` told, one field
   * down.
   */
  it("says that a read failed, without claiming the catalogue is empty", () => {
    expect(LIVE_FACT_FAILURE.toLowerCase()).toContain("did not load");
    expect(LIVE_FACT_FAILURE).not.toContain("TMDB");
  });

  /**
   * No technical string. *The one technical string allowed anywhere is the reference id*,
   * drawn beside the failure by `ReferenceLine` rather than interpolated into it. A digit
   * appearing here is the first sign of an HTTP status having been let in.
   */
  it("carries no status, code or interpolation", () => {
    expect(LIVE_FACT_FAILURE).not.toMatch(/\d/);
    expect(LIVE_FACT_FAILURE).not.toContain("${");
  });
});

/**
 * The constant is the one actually rendered — the assertion that keeps the block above
 * from being a test of a string nobody uses.
 */
describe("the failure branch goes through the named sentence", () => {
  const source = readFileSync(
    join(import.meta.dirname, "..", "app", "(signed-in)", "library", "live-title-facts.tsx"),
    "utf8",
  );

  it("renders the constant rather than prose written at the branch", () => {
    expect(source).toContain("{LIVE_FACT_FAILURE}");
  });

  /** And the sentence has not been pasted back in beside the constant that replaced it. */
  it("does not also carry the sentence as a literal", () => {
    expect(source).not.toContain("This did not load.");
  });
});

describe("the where-to-watch line's sentence", () => {
  it("says a read failed, never that nothing streams it", () => {
    expect(WHERE_TO_WATCH_FAILURE).toContain("did not load");
    expect(WHERE_TO_WATCH_FAILURE).not.toMatch(/streaming|TMDB|\d/);
  });
});

/** Issue #773: the same rule for Tonight's own sentence on the pick's line. */
describe("Tonight's where-to-watch sentence", () => {
  it("says a read failed, never that nothing streams it", () => {
    expect(SERVICES_FAILURE).toContain("did not load");
    expect(SERVICES_FAILURE).not.toMatch(/streaming|TMDB|\d/);
  });
});

/**
 * Issue #714 — how a *Try again* ends, for where to watch, the synopsis and the cast alike.
 * Under a fake clock, so nothing here waits.
 */
describe("a Try again ends in an answer or in failed", () => {
  const ANSWER: Outcome<string> = { ok: true, value: "answered" };
  const NO_ANSWER = { ok: false, reference: null };

  beforeEach(() => vi.useFakeTimers());
  afterEach(async () => {
    // Whatever is still waiting its turn ends, so the next test starts with none.
    await vi.runAllTimersAsync();
    vi.useRealTimers();
  });

  /** A request the test answers, or loses, when it likes. */
  function request() {
    let answer!: (outcome: Outcome<string>) => void;
    let lose!: (error: unknown) => void;
    const sent = new Promise<Outcome<string>>((resolve, reject) => {
      answer = resolve;
      lose = reject;
    });
    return { ask: vi.fn(() => sent), answer, lose };
  }

  /** The retry, and what it has ended with so far. */
  function retry(ask: () => Promise<Outcome<string>>) {
    const state: { ended?: Outcome<string>; rejected?: unknown } = {};
    void answerToRetry(ask).then(
      (outcome) => (state.ended = outcome),
      (error) => (state.rejected = error),
    );
    return state;
  }

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it.each([ANSWER, { ok: false, reference: "abc" } as const])(
    "ends with what the server answers: %o",
    async (outcome) => {
      const one = request();
      const state = retry(one.ask);
      await pass(0);
      one.answer(outcome);
      await pass(0);

      expect(state.ended).toEqual(outcome);
    },
  );

  it("shows an answer that takes as long as the read itself is allowed", async () => {
    const one = request();
    const state = retry(one.ask);
    await pass(TMDB_REQUEST_TIMEOUT_MS);
    one.answer(ANSWER);
    await pass(0);

    expect(state.ended).toEqual(ANSWER);
  });

  it("ends failed when nothing comes back, and a late answer changes nothing", async () => {
    const one = request();
    const state = retry(one.ask);
    await pass(RETRY_LIMIT_MS - 1);
    expect(state.ended).toBeUndefined();

    await pass(1);
    expect(state.ended).toEqual(NO_ANSWER);
    one.answer(ANSWER);
    await pass(0);
    expect(state.ended).toEqual(NO_ANSWER);
  });

  it("ends failed at once when the request is lost", async () => {
    const one = request();
    const state = retry(one.ask);
    await pass(0);
    one.lose(new TypeError("Failed to fetch"));
    await pass(0);

    expect(state.ended).toEqual(NO_ANSWER);
  });

  it("is not a failure when the server sends the reader to sign-in", async () => {
    const one = request();
    const state = retry(one.ask);
    await pass(0);
    let toSignIn: unknown;
    try {
      redirect("/sign-in");
    } catch (error) {
      toSignIn = error;
    }
    // A read's redirect asks the window to say when the page is brought back.
    vi.stubGlobal("window", { location: { pathname: "/titles/1" }, addEventListener: vi.fn() });
    one.lose(toSignIn);
    await pass(0);
    vi.unstubAllGlobals();

    expect(state.rejected).toBe(toSignIn);
    expect(state.ended).toBeUndefined();
  });

  it("asks one at a time, and counts each one's limit from when it is asked", async () => {
    const first = request();
    const second = request();
    const one = retry(first.ask);
    const two = retry(second.ask);
    // The first takes nearly all of its limit, and the second its own after that.
    await pass(RETRY_LIMIT_MS - 1);
    expect(second.ask).not.toHaveBeenCalled();
    first.answer(ANSWER);
    await pass(0);
    expect(second.ask).toHaveBeenCalledTimes(1);

    await pass(RETRY_LIMIT_MS - 1);
    expect(two.ended).toBeUndefined();
    second.answer(ANSWER);
    await pass(0);
    expect([one.ended, two.ended]).toEqual([ANSWER, ANSWER]);
  });

  it("asks the next one though the one before is never answered", async () => {
    const first = request();
    const second = request();
    const one = retry(first.ask);
    const two = retry(second.ask);
    await pass(RETRY_LIMIT_MS);
    expect(one.ended).toEqual(NO_ANSWER);
    expect(second.ask).toHaveBeenCalledTimes(1);

    await pass(RETRY_LIMIT_MS);
    expect(two.ended).toEqual(NO_ANSWER);
  });

  it("asks the next page's at once, and never the ones still waiting on the page left", async () => {
    const [hung, second, third, next] = [request(), request(), request(), request()];
    retry(hung.ask);
    const waiting = [retry(second.ask), retry(third.ask)];
    await pass(1_000);
    endVisit();

    const after = retry(next.ask);
    await pass(0);
    expect(next.ask).toHaveBeenCalledTimes(1);
    next.answer(ANSWER);
    await pass(0);
    expect(after.ended).toEqual(ANSWER);

    // Past every turn the two would have had.
    await pass(3 * RETRY_LIMIT_MS);
    expect(second.ask).not.toHaveBeenCalled();
    expect(third.ask).not.toHaveBeenCalled();
    expect(waiting.map((state) => state.ended)).toEqual([NO_ANSWER, NO_ANSWER]);
  });
});
