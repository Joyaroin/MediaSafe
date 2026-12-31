/**
 * Issue #718 — the browser tests' TMDB stand-in (`e2e/support/fake-tmdb.mjs`) and how a test
 * asks it for things (`e2e/support/fake-title.ts`). Here rather than in a browser, because
 * what it passes on goes to the real TMDB, and because a test can't watch itself fail.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { castFrom, crewFrom, synopsisFrom, watchProvidersFrom } from "@/tmdb/live-facts";
import { filmMirror, showMirror } from "@/tmdb/mirror";
import { standIn, type FakeTitle } from "./e2e/support/fake-title";

/** What the server would have asked had the stand-in not been there. */
const real = vi.fn<typeof fetch>(async () => new Response("real"));

beforeAll(async () => {
  vi.stubGlobal("fetch", real);
  await import("./e2e/support/fake-tmdb.mjs");
});
afterAll(() => vi.unstubAllGlobals());

let tmdb: ReturnType<typeof standIn>;
beforeEach(() => {
  real.mockClear();
  tmdb = standIn();
});
// Lets go of whatever a failed test left held.
afterEach(() => {
  try {
    tmdb.end({ passed: false });
  } catch {
    // The tests that hold on purpose assert these words themselves.
  }
});

const api = (path: string) => `https://api.themoviedb.org/3${path}`;
const ask = (path: string, init?: RequestInit) => fetch(new URL(api(path)), init);
const body = async (path: string) => (await ask(path)).json();
const film = (title: FakeTitle, rest = "") => `/movie/${title.tmdbId}${rest}`;
const show = (title: FakeTitle, rest = "") => `/tv/${title.tmdbId}${rest}`;

/** Whether the request has been answered, without waiting for it. */
function watch(request: Promise<Response>) {
  const state = { answered: false };
  void request.then(
    () => (state.answered = true),
    () => (state.answered = true),
  );
  return state;
}
/** Longer than several of the stand-in's looks at a held read. */
const aWhile = () => new Promise((done) => setTimeout(done, 150));

it("passes on as it was given all but where to watch and its own ids' titles", async () => {
  const title = tmdb.title();
  const init = { headers: { Accept: "application/json" } };
  const outside = [
    api("/movie/550"),
    api("/tv/1399/credits"),
    api("/search/multi?query=x"),
    api("/find/tt0137523"),
    api(`/find/${title.tmdbId}`),
    `https://example.com/3/movie/${title.tmdbId}`,
  ].map((url) => new URL(url));

  for (const url of outside) await fetch(url, init);

  expect(real.mock.calls).toEqual(outside.map((url) => [url, init]));
  expect(real.mock.calls.every(([, given]) => given === init)).toBe(true);
});

it("says nowhere for a title no test made, low id or high, and passes nothing on", async () => {
  // The high one is over every id `tmdb` draws, so no test running can have made it.
  for (const tmdbId of [550, 2_100_000_001]) {
    for (const kind of ["movie", "tv"]) {
      const response = await ask(`/${kind}/${tmdbId}/watch/providers`);

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ results: {} });
    }
  }
  expect(real).not.toHaveBeenCalled();
});

it("answers a film and a show in the shapes the app reads", async () => {
  const one = tmdb.title();

  const movie = filmMirror(await body(film(one)));
  const series = showMirror(await body(show(one)), []);
  for (const mirror of [movie, series]) {
    expect(mirror.tmdbId).toBe(one.tmdbId);
    expect(mirror.name).toContain(String(one.tmdbId));
    expect(mirror.releaseYear).toBe(2024);
    expect(mirror.posterPath).toBe("/e2e-poster.jpg");
  }
  for (const rest of ["", "/credits", "/watch/providers"]) {
    expect((await ask(film(one, rest))).status).toBe(200);
    expect((await ask(show(one, rest))).status).toBe(200);
  }
  expect(castFrom(await body(show(one, "/credits")))).toHaveLength(8);
  expect(real).not.toHaveBeenCalled();
});

describe("what a test chooses", () => {
  const counts = [0, 1, 2, 3, 4, 5, 6, 7, 8] as const;

  it("is that many services, each one its own", async () => {
    for (const services of counts) {
      const title = tmdb.title({ services });
      const shown = watchProvidersFrom(await body(film(title, "/watch/providers")), "CA");
      expect(shown).toHaveLength(services);
    }
  });

  it("is rent, buy, both or neither", async () => {
    for (const [rent, buy] of [
      [true, false],
      [false, true],
      [true, true],
      [false, false],
    ]) {
      const title = tmdb.title({ services: 0, rent, buy });
      const { results } = await body(show(title, "/watch/providers"));
      expect([!!results.CA?.rent?.length, !!results.CA?.buy?.length]).toEqual([rent, buy]);
    }
  });

  it("is the genres, the synopsis, the crew and the wide picture", async () => {
    for (const genres of [0, 1, 5] as const) {
      expect((await body(film(tmdb.title({ genres })))).genres).toHaveLength(genres);
    }
    const bare = tmdb.title({ synopsis: false, cast: false, crew: false, backdrop: false });
    expect(synopsisFrom(await body(show(bare)))).toBeNull();
    expect(crewFrom(await body(show(bare, "/credits")))).toEqual([]);
    expect(castFrom(await body(show(bare, "/credits")))).toEqual([]);
    expect((await body(show(bare))).backdrop_path).toBeNull();

    const full = tmdb.title();
    expect(synopsisFrom(await body(show(full)))).not.toBeNull();
    expect(crewFrom(await body(show(full, "/credits")))).not.toEqual([]);
    expect((await body(show(full))).backdrop_path).toEqual(expect.any(String));
  });

  it("is for its own title only", async () => {
    const bare = tmdb.title({ synopsis: false, services: 0, credits: "fails" });
    const full = tmdb.title();

    expect((await ask(film(bare, "/credits"))).status).toBe(500);
    expect((await ask(film(full, "/credits"))).status).toBe(200);
    expect(synopsisFrom(await body(film(full)))).not.toBeNull();
    expect(watchProvidersFrom(await body(film(full, "/watch/providers")), "CA")).not.toEqual([]);
    expect(synopsisFrom(await body(film(bare)))).toBeNull();
    expect(bare.asked("credits")).toBe(1);
    expect(full.asked("providers")).toBe(1);
    expect(bare.asked("providers")).toBe(0);
  });
});

describe("what happens to a read", () => {
  it("fails once and then answers", async () => {
    const title = tmdb.title({ providers: "fails once" });
    const statuses = [];
    for (let n = 0; n < 3; n += 1) statuses.push((await ask(film(title, "/watch/providers"))).status);
    expect(statuses).toEqual([500, 200, 200]);
    expect(title.asked("providers")).toBe(3);
    // The other reads of the title were never touched.
    expect((await ask(film(title, "/credits"))).status).toBe(200);
  });

  it("fails every time", async () => {
    const title = tmdb.title({ details: "fails" });
    for (let n = 0; n < 3; n += 1) expect((await ask(show(title))).status).toBe(500);
  });

  it("is never answered, and ends when the server stops waiting", async () => {
    const title = tmdb.title({ credits: "never" });
    const limit = new AbortController();
    const request = ask(film(title, "/credits"), { signal: limit.signal });
    const state = watch(request);
    await vi.waitFor(() => expect(title.asked("credits")).toBe(1));
    await aWhile();
    expect(state.answered).toBe(false);

    limit.abort(new Error("the server's time limit"));
    await expect(request).rejects.toThrow("the server's time limit");
  });

  it("is held until the test lets it go, however long the server's own limit is", async () => {
    const title = tmdb.title({ credits: "held" });
    const limit = new AbortController();
    const request = ask(film(title, "/credits"), { signal: limit.signal });
    const state = watch(request);
    await vi.waitFor(() => expect(title.asked("credits")).toBe(1));
    // The server gives a read eight seconds; a held one outlasts that.
    limit.abort();
    await aWhile();
    expect(state.answered).toBe(false);

    await title.release("credits");
    expect((await request).status).toBe(200);
    expect(() => tmdb.end({ passed: true })).not.toThrow();
  });

  it("is held, then fails once the test lets it go", async () => {
    const title = tmdb.title({ details: "held then fails" });
    const request = ask(film(title));
    const state = watch(request);
    await vi.waitFor(() => expect(title.asked("details")).toBe(1));
    await aWhile();
    expect(state.answered).toBe(false);

    await title.release("details");
    expect((await request).status).toBe(500);
    // Every time: a Try again fails too, with nothing left to let go.
    expect((await ask(film(title))).status).toBe(500);
    expect(() => tmdb.end({ passed: true })).not.toThrow();
  });

  it("says when a read held then failed was never let go", async () => {
    const title = tmdb.title({ credits: "held then fails" });
    expect(() => tmdb.end({ passed: true })).toThrow(
      `The credits read of title ${title.tmdbId} was held back and never let go`,
    );
  });

  it("is let go only once the server is asking for it", async () => {
    const title = tmdb.title({ details: "held" });
    let letGo = false;
    const release = title.release("details").then(() => (letGo = true));
    await aWhile();
    expect(letGo).toBe(false);

    const request = ask(film(title));
    await release;
    expect((await request).status).toBe(200);
  });

  it("is given up on, in words, when the server never asks for it", async () => {
    vi.useFakeTimers();
    try {
      const title = tmdb.title({ credits: "held" });
      const release = expect(title.release("credits")).rejects.toThrow(
        `The server never asked for the credits read of title ${title.tmdbId}`,
      );
      await vi.advanceTimersByTimeAsync(21_000);
      await release;
    } finally {
      vi.useRealTimers();
    }
  });

  it("can't be let go when it wasn't held", async () => {
    const title = tmdb.title({ credits: "fails" });
    await expect(title.release("credits")).rejects.toThrow(
      `The credits read of title ${title.tmdbId} is not held back`,
    );
  });
});

describe("the end of a test", () => {
  it("says which held read was never let go, lets it go, and leaves the next test alone", async () => {
    const title = tmdb.title({ providers: "held" });
    const request = ask(film(title, "/watch/providers"));
    const state = watch(request);
    await vi.waitFor(() => expect(title.asked("providers")).toBe(1));

    expect(() => tmdb.end({ passed: true })).toThrow(
      `The providers read of title ${title.tmdbId} was held back and never let go`,
    );
    // Let go by the end of the test, with nobody releasing it.
    await vi.waitFor(() => expect(state.answered).toBe(true), { timeout: 4_000 });
    expect((await request).status).toBe(200);

    tmdb = standIn();
    const next = tmdb.title({ providers: "fails once" });
    expect((await ask(film(next, "/watch/providers"))).status).toBe(500);
    expect(() => tmdb.end({ passed: true })).not.toThrow();
  });

  it("leaves nothing behind for a release still waiting", async () => {
    const title = tmdb.title({ details: "held" });
    const release = title.release("details");
    expect(() => tmdb.end({ passed: false })).toThrow("held back and never let go");

    await release;
    expect(existsSync(path.join(__dirname, "e2e", ".tmdb", `${title.tmdbId}.json`))).toBe(false);
  });

  it("says so for a test that failed as well", () => {
    tmdb.title({ credits: "held" });
    expect(() => tmdb.end({ passed: false })).toThrow("held back and never let go");
  });

  it("fails a passing test whose chosen read was never asked for", () => {
    const title = tmdb.title({ details: "fails", credits: "never" });
    expect(() => tmdb.end({ passed: true })).toThrow(
      new RegExp(`details read of title ${title.tmdbId}.*never asked[\\s\\S]*credits read`),
    );
  });

  it("adds nothing about an unasked read to a test that already failed", () => {
    tmdb.title({ details: "fails" });
    expect(() => tmdb.end({ passed: false })).not.toThrow();
  });
});

it("is named nowhere a production build is made from", () => {
  const searched = spawnSync(
    "git",
    // prettier-ignore
    ["grep", "--untracked", "-l", "-e", "fake-tmdb", "-e", "fake-title",
      "--", ".", ":!tests", ":!docs", ":!playwright.config.ts"],
    { encoding: "utf8" },
  );
  // `git grep` exits 1 when nothing matches.
  expect({ status: searched.status, files: searched.stdout }).toEqual({ status: 1, files: "" });
});
