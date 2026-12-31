import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asUserId, type UserId } from "@/db/access";
import { libraryEntry, title, user } from "@/db/schema";
import { database, setUpTestDatabase } from "./support/database";

/**
 * Where to watch, one title a request — issue #780. `GET /api/where-to-watch/<kind>/<id>`.
 *
 * The library check is the real query against a scratch database, and `tmdb/catalogue.ts` is
 * the real client over a stubbed `fetch`, so what is counted is what TMDB would be asked.
 * Stood in for: Better Auth's `getSession`, and Next's cache, by one that keeps a resolved
 * value for its window and nothing of a failed read.
 */

const { session, cache, library } = vi.hoisted(() => ({
  session: { read: vi.fn() },
  library: { down: false },
  cache: new Map<string, { value: unknown; until: number }>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  authOptions: {},
  getAuth: () => ({ api: { getSession: session.read } }),
}));
vi.mock("@/db/client", () => ({
  getDb: () => {
    if (library.down) throw new Error("the database is down");
    return database();
  },
}));
vi.mock("next/cache", () => ({
  revalidateTag: () => {},
  updateTag: () => {},
  unstable_cache(
    callback: (...args: never[]) => Promise<unknown>,
    keyParts: string[],
    options: { revalidate?: number } = {},
  ) {
    return async (...args: never[]) => {
      const key = `${keyParts.join(",")}-${JSON.stringify(args)}`;
      const kept = cache.get(key);
      if (kept && Date.now() < kept.until) return kept.value;
      const value = await callback(...args);
      const seconds = options.revalidate ?? Number.POSITIVE_INFINITY;
      cache.set(key, { value, until: Date.now() + seconds * 1000 });
      return value;
    };
  },
}));

const route = await import("@/app/api/where-to-watch/[kind]/[tmdbId]/route");
const { GET } = route;

setUpTestDatabase("mediasafe_where_to_watch");

const HOUR = 60 * 60 * 1000;

/** What TMDB answers for `/watch/providers`, in the shape it sends. */
const NETFLIX = { provider_id: 8, provider_name: "Netflix", logo_path: "/netflix.jpg" };
const CRAVE = { provider_id: 230, provider_name: "Crave", logo_path: null };
const region = (buckets: object) => ({ results: { CA: buckets } });

const tmdb = vi.fn<(url: URL) => Promise<Response>>();
const realFetch = globalThis.fetch;

/** How many requests reached TMDB. */
const asked = () => tmdb.mock.calls.length;

let counter = 1000;

async function reader(): Promise<UserId> {
  const id = `reader-${++counter}`;
  await database().insert(user).values({ id, name: id, email: `${id}@example.test` });
  return asUserId(id);
}

/** A title in `owner`'s library. A new TMDB id unless one is given. */
async function owns(owner: UserId, kind: "film" | "show", tmdbId = ++counter): Promise<number> {
  const [row] = await database()
    .insert(title)
    .values({ kind, tmdbId, name: `Title ${tmdbId}` })
    .onConflictDoUpdate({ target: [title.kind, title.tmdbId], set: { name: `Title ${tmdbId}` } })
    .returning({ id: title.id });
  await database().insert(libraryEntry).values({ userId: owner, titleId: row!.id });
  return tmdbId;
}

const signedInAs = (userId: UserId) => session.read.mockResolvedValue({ user: { id: userId } });

const ask = (kind: string, tmdbId: string | number) =>
  GET(new Request(`http://localhost/api/where-to-watch/${kind}/${tmdbId}`), {
    params: Promise.resolve({ kind, tmdbId: String(tmdbId) }),
  });

async function expectBare(response: Response, status: number) {
  expect(response.status).toBe(status);
  expect(await response.text()).toBe("");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
}

beforeEach(() => {
  cache.clear();
  library.down = false;
  session.read.mockReset();
  tmdb.mockReset();
  tmdb.mockImplementation(async () => Response.json(region({ flatrate: [NETFLIX, CRAVE] })));
  vi.stubEnv("TMDB_READ_ACCESS_TOKEN", ["not", "a", "token"].join("-"));
  // TMDB only: the database driver is left alone.
  vi.stubGlobal("fetch", (input: URL | string | Request, init?: RequestInit) =>
    input instanceof URL && input.host === "api.themoviedb.org" ? tmdb(input) : realFetch(input, init),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("GET /api/where-to-watch/<kind>/<id>", () => {
  it("is the only method the route writes: Next refuses the others", () => {
    expect(Object.keys(route)).toEqual(["GET"]);
  });

  it.each(["film", "show"] as const)(
    "answers the services of a %s in the library, and asks TMDB for that title",
    async (kind) => {
      const me = await reader();
      const id = await owns(me, kind);
      signedInAs(me);

      const response = await ask(kind, id);

      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      // The whole answer: a name and a logo each, and nothing else of TMDB's.
      expect(await response.json()).toStrictEqual({
        services: [
          { name: "Netflix", logoPath: "/netflix.jpg" },
          { name: "Crave", logoPath: null },
        ],
        rentOrBuy: false,
      });
      expect(tmdb.mock.calls[0]![0].pathname).toBe(
        `/3/${kind === "film" ? "movie" : "tv"}/${id}/watch/providers`,
      );
    },
  );

  it.each([
    ["rent only", { rent: [NETFLIX] }, true],
    ["buy only", { buy: [NETFLIX] }, true],
    ["neither", {}, false],
  ])("answers no services for a title with %s", async (_, buckets, rentOrBuy) => {
    const me = await reader();
    const id = await owns(me, "film");
    signedInAs(me);
    tmdb.mockImplementation(async () => Response.json(region(buckets)));

    const response = await ask("film", id);

    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ services: [], rentOrBuy });
    expect(asked()).toBe(1);
  });

  it("answers 404 for a title in someone else's library only, even once its answer is cached", async () => {
    const owner = await reader();
    const other = await reader();
    const id = await owns(owner, "film");
    signedInAs(owner);
    expect((await ask("film", id)).status).toBe(200);
    expect(asked()).toBe(1);

    signedInAs(other);
    await expectBare(await ask("film", id), 404);
    expect(asked()).toBe(1);
  });

  it("answers 404 for a title nobody has, and for the other kind of an id in the library", async () => {
    const me = await reader();
    const id = await owns(me, "film");
    signedInAs(me);

    await expectBare(await ask("film", id + 500_000), 404);
    await expectBare(await ask("show", id), 404);
    expect(asked()).toBe(0);
  });
});

describe("a kind or an id that isn't one", () => {
  /** In the library, so that an id read leniently (`Number`, say) would find it. */
  const HELD = 4000;

  async function holder() {
    const me = await reader();
    await owns(me, "film", HELD);
    signedInAs(me);
    return me;
  }

  it("is a setup where the plain id answers", async () => {
    await holder();
    expect((await ask("film", HELD)).status).toBe(200);
  });

  it.each([
    "",
    "Film",
    "FILM",
    "movie",
    "tv",
    "episode",
    " film",
    "film ",
    "<film>",
    "__proto__",
    "f".repeat(10_000),
  ])("is a bare 404 and asks TMDB nothing: kind %j", async (kind) => {
    await holder();

    await expectBare(await ask(kind, HELD), 404);
    expect(asked()).toBe(0);
  });

  it.each([
    ["empty", ""],
    ["a space", " "],
    ["zero", "0"],
    ["negative", `-${HELD}`],
    ["not a number", "abc"],
    ["not a number at all", "NaN"],
    ["infinite", "Infinity"],
    ["a space before", ` ${HELD}`],
    ["a space after", `${HELD} `],
    ["a line break after", `${HELD}\n`],
    ["a space inside", "40 00"],
    ["a plus sign", `+${HELD}`],
    ["a leading zero", `0${HELD}`],
    ["a decimal point", `${HELD}.0`],
    ["an exponent", "4e3"],
    ["hexadecimal", "0xfa0"],
    ["letters after", `${HELD}abc`],
    ["a path after", `${HELD}/../..`],
    ["markup round it", `<b>${HELD}</b>`],
    ["markup only", "<>"],
    ["formatting only", "****"],
    // One past the column's `integer`, which Postgres would refuse with an error.
    ["past the column", "2147483648"],
    ["very long", "9".repeat(10_000)],
  ])("is a bare 404 and asks TMDB nothing: an id that is %s", async (_, id) => {
    await holder();

    await expectBare(await ask("film", id), 404);
    expect(asked()).toBe(0);
  });

  it("answers 404, not an error, for the largest id the column takes", async () => {
    await holder();

    await expectBare(await ask("film", "2147483647"), 404);
  });
});

describe("who is asking comes first", () => {
  it("answers an ended session 401 with no body, before the id, the library or TMDB", async () => {
    const me = await reader();
    const id = await owns(me, "film");
    session.read.mockResolvedValue(null);

    await expectBare(await ask("film", id), 401);
    // A bad kind and id get the same: nothing about them is looked at.
    await expectBare(await ask("nothing", "<>"), 401);
    expect(session.read).toHaveBeenCalledTimes(2);
    expect(cache.size).toBe(0);
    expect(asked()).toBe(0);
  });

  it("fails, and is no 401, when the session can't be read", async () => {
    session.read.mockRejectedValue(new Error("the database is down"));

    // Thrown out of the handler, which Next answers with a 500.
    await expect(ask("film", 1)).rejects.toThrow("the database is down");
    expect(asked()).toBe(0);
  });
});

describe("a failed read is an error, never no services", () => {
  const BROKEN = "TMDB says something private";

  it.each([
    ["TMDB answers 500", async () => new Response(BROKEN, { status: 500 })],
    ["TMDB answers 404", async () => new Response(BROKEN, { status: 404 })],
    ["TMDB answers 429", async () => new Response(BROKEN, { status: 429 })],
    ["TMDB answers what isn't JSON", async () => new Response(BROKEN, { status: 200 })],
    ["the request never gets there", async () => Promise.reject(new Error(BROKEN))],
    [
      "the request is given up on",
      async () => Promise.reject(new DOMException(BROKEN, "TimeoutError")),
    ],
  ])("is a bare 500 when %s, and is asked again the next time", async (_, broken) => {
    const me = await reader();
    const id = await owns(me, "film");
    signedInAs(me);
    tmdb.mockImplementationOnce(broken);

    await expectBare(await ask("film", id), 500);
    expect(asked()).toBe(1);

    const again = await ask("film", id);
    expect(again.status).toBe(200);
    expect((await again.json()).services).toHaveLength(2);
    expect(asked()).toBe(2);
  });

  it("fails, and is no 404, when the library can't be read", async () => {
    const me = await reader();
    const id = await owns(me, "film");
    signedInAs(me);
    library.down = true;

    await expect(ask("film", id)).rejects.toThrow("the database is down");
    expect(asked()).toBe(0);
  });

  it("says nothing while TMDB hasn't answered, and then answers", async () => {
    const me = await reader();
    const id = await owns(me, "film");
    signedInAs(me);
    let answer!: (response: Response) => void;
    const reached = new Promise<void>((resolve) => {
      tmdb.mockImplementationOnce(() => {
        resolve();
        return new Promise((done) => (answer = done));
      });
    });

    let settled = false;
    const response = ask("film", id).finally(() => (settled = true));
    await reached;
    expect(settled).toBe(false);

    answer(Response.json(region({ flatrate: [NETFLIX] })));
    expect((await (await response).json()).services).toHaveLength(1);
  });
});

describe("the cached read", () => {
  it("asks TMDB once for two requests within 6 hours", async () => {
    const me = await reader();
    const id = await owns(me, "show");
    signedInAs(me);
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });

    const first = await (await ask("show", id)).json();
    vi.setSystemTime(start + 6 * HOUR - 60_000);
    const second = await (await ask("show", id)).json();

    expect(second).toStrictEqual(first);
    expect(asked()).toBe(1);

    // The stand-in does let go, so the one request above is the window's doing.
    vi.setSystemTime(start + 6 * HOUR + 60_000);
    await ask("show", id);
    expect(asked()).toBe(2);
  });
});
