/**
 * Issue #838: what `e2e/support/slow-read.mjs` does to the app's one cache connection while a
 * hold is on. Here rather than in a browser: a cache command that breaks is a miss, which a page
 * draws the same. What it holds is in `e2e/slow-read.spec.ts`.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import net from "node:net";

import { createClient, type RedisClientType } from "redis";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { createCacheHandler } from "../cache-handler.mjs";
// With an ending, or Vitest takes `slow-read.mjs` for it.
import { slowReads } from "./e2e/support/slow-read.js";

const VALKEY_URL = process.env.VALKEY_URL ?? "redis://localhost:6379";

/** What the helper replaces when it is loaded. */
const { write } = net.Socket.prototype;
const { emit } = http.Server.prototype;

beforeAll(async () => {
  // The helper knows the cache's connection by this.
  vi.stubEnv("VALKEY_URL", VALKEY_URL);
  await import("./e2e/support/slow-read.mjs");
});
afterAll(() => {
  net.Socket.prototype.write = write;
  http.Server.prototype.emit = emit;
  vi.unstubAllEnvs();
});

const prefix = `test:${randomUUID()}:`;
let holds: ReturnType<typeof slowReads>;
let reports: string[];
let cache: ReturnType<typeof createCacheHandler>;

beforeEach(async () => {
  holds = slowReads();
  reports = [];
  cache = createCacheHandler({
    url: VALKEY_URL,
    prefix,
    report: (operation: string, error: unknown) => reports.push(`${operation}: ${error}`),
  });
  await cache.connected;
});
afterEach(async () => {
  holds.end({ passed: false });
  cache.close();
  await withValkey(async (client) => {
    const keys = await client.keys(`${prefix}*`);
    if (keys.length > 0) await client.del(keys);
  });
});

async function withValkey<T>(act: (client: RedisClientType) => Promise<T>): Promise<T> {
  const client: RedisClientType = createClient({ url: VALKEY_URL });
  await client.connect();
  try {
    return await act(client);
  } finally {
    client.destroy();
  }
}

/** One account's cached read, as `unstable_cache` makes it: the account is in its tag. */
function account() {
  const userId = randomUUID();
  const read = { tags: [`library:${userId}`], fetchIdx: 1 };
  const key = `read-${userId}`;
  /** Each a request of its own, which looks and then, given an answer, stores it. */
  async function ask(answer?: string) {
    const request = cache.request();
    const found = await request.get(key, read);
    if (answer !== undefined) await request.set(key, entry(answer), read);
    return found?.value.data.body ?? null;
  }
  return { userId, ask };
}

const entry = (body: string) => ({
  kind: "FETCH",
  data: { headers: {}, body, status: 200, url: "" },
  revalidate: false,
});

it("a held account's store, with letters past ASCII, leaves the shared connection whole", async () => {
  const held = account();
  const other = account();
  holds.hold(held.userId, "/library");

  await held.ask("Amélie — 東京");
  expect(reports).toEqual([]);
  // What Valkey was given is what was sent.
  const kept = await withValkey(async (client) => {
    const keys = await client.keys(`${prefix}*`);
    return Promise.all(keys.map((key) => client.get(key)));
  });
  expect(kept.filter((value) => value?.includes("Amélie — 東京"))).toHaveLength(1);

  // The other account is on the same connection.
  await other.ask("Shōgun");
  expect(await other.ask()).toBe("Shōgun");
  expect(reports).toEqual([]);
});

it("every lookup of a held account's misses, in a second hold too, and finds it once let go", async () => {
  const held = account();
  await held.ask("before any hold");
  expect(await held.ask()).toBe("before any hold");

  for (const hold of ["first", "second"]) {
    const holding = slowReads();
    try {
      holding.hold(held.userId, "/library");
      expect(await held.ask(`stored in the ${hold} hold`), `${hold} hold`).toBeNull();
      expect(await held.ask(), `${hold} hold, after its store`).toBeNull();
    } finally {
      holding.end({ passed: false });
    }
  }
  expect(await held.ask()).toBe("before any hold");
  expect(reports).toEqual([]);
});
