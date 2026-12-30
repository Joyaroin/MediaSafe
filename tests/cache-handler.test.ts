import { randomUUID } from "node:crypto";

import { createClient, type RedisClientType } from "redis";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { createCacheHandler } from "../cache-handler.mjs";

/**
 * The shared cache, as two pods see it.
 *
 * The cross-pod tests build **two** handlers on one real Valkey — `docker compose up -d valkey`
 * locally, a service container in CI — because the property this file exists for is the
 * one a single pod can never show: a bust on one pod reaches the other.
 *
 * Each test gets its own key prefix, so tests never see each other's entries.
 */

const VALKEY_URL = process.env.VALKEY_URL ?? "redis://localhost:6379";

type Handler = ReturnType<typeof createCacheHandler>;
const open: Handler[] = [];
const suitePrefix = `test:${randomUUID()}:`;
let usedValkey = false;

afterEach(() => {
  vi.restoreAllMocks();
  for (const handler of open.splice(0)) handler.close();
});

afterAll(async () => {
  if (!usedValkey) return;
  const cleanup = await createClient({ url: VALKEY_URL }).connect();
  try {
    for await (const keys of cleanup.scanIterator({ MATCH: `${suitePrefix}*`, COUNT: 1000 })) {
      if (keys.length > 0) await cleanup.del(keys);
    }
  } finally {
    cleanup.destroy();
  }
});

async function twoPods() {
  const prefix = `${suitePrefix}${randomUUID()}:`;
  usedValkey = true;
  const reports: string[] = [];
  const make = () =>
    createCacheHandler({
      url: VALKEY_URL,
      prefix,
      report: (operation: string) => reports.push(operation),
    });
  const a = make();
  const b = make();
  open.push(a, b);
  await Promise.all([a.connected, b.connected]);
  return { a, b, prefix, reports };
}

/** A connection of the test's own, to write what an older version would and read what is kept. */
async function withValkey<T>(act: (client: RedisClientType) => Promise<T>): Promise<T> {
  const client: RedisClientType = createClient({ url: VALKEY_URL });
  await client.connect();
  try {
    return await act(client);
  } finally {
    client.destroy();
  }
}

/** What `unstable_cache` writes: a FETCH entry whose body is the JSON of the result. */
function fetchEntry(result: unknown) {
  return {
    kind: "FETCH",
    data: { headers: {}, body: JSON.stringify(result), status: 200, url: "" },
    revalidate: false,
  };
}

const TAG = "library:user-1";
const READ = { tags: [TAG], fetchIdx: 1 };

describe("the shared cache across two pods", () => {
  it.each(["same pod", "other pod"] as const)(
    "misses after a late store overtaken by a clear from the %s, then caches the retry",
    async (clearFrom) => {
      const { a, b } = await twoPods();
      const reader = a.request();
      const writer = clearFrom === "same pod" ? a : b;
      const clock = vi.spyOn(Date, "now");
      expect(await reader.get("k", READ)).toBeNull();
      await writer.revalidateTag(TAG);

      clock.mockReturnValue(Date.now() + 60_000);
      await reader.set("k", fetchEntry(["before the clear"]), READ);

      const retry = b.request();
      expect(await retry.get("k", READ)).toBeNull();
      const repaired = fetchEntry(["after the clear"]);
      await retry.set("k", repaired, READ);
      expect((await a.request().get("k", READ))?.value).toEqual(repaired);
    },
  );

  it.each([
    { sameRequest: true, first: "older" },
    { sameRequest: true, first: "newer" },
    { sameRequest: false, first: "older" },
    { sameRequest: false, first: "newer" },
  ] as const)(
    "keeps the new answer when the $first read finishes first (same request: $sameRequest)",
    async ({ sameRequest, first }) => {
      const { a, b } = await twoPods();
      const before = a.request();
      const after = sameRequest ? before : a.request();
      const older = fetchEntry(["before the clear"]);
      const newer = fetchEntry(["after the clear"]);
      const nextRead = sameRequest ? { ...READ, fetchIdx: 2 } : READ;

      expect(await before.get("k", READ)).toBeNull();
      await b.revalidateTag(TAG);
      expect(await after.get("k", nextRead)).toBeNull();

      if (first === "older") {
        await before.set("k", older, READ);
        expect(await b.request().get("k", READ)).toBeNull();
        await after.set("k", newer, nextRead);
      } else {
        await after.set("k", newer, nextRead);
        expect((await b.request().get("k", READ))?.value).toEqual(newer);
        await before.set("k", older, READ);
      }
      expect((await b.request().get("k", READ))?.value).toEqual(newer);
    },
  );

  it("serves the second read from the shared cache when no write intervenes", async () => {
    const { a, b, reports } = await twoPods();
    const reader = a.request();
    const entry = fetchEntry(["dune"]);
    expect(await reader.get("k", READ)).toBeNull();
    await reader.set("k", entry, READ);

    expect((await b.request().get("k", READ))?.value).toEqual(entry);
    expect(reports).toEqual([]);
  });

  it("expires an entry on one pod when the other clears its tag with a slower clock", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    const entry = fetchEntry(["dune"]);
    expect(await reader.get("k", READ)).toBeNull();
    await reader.set("k", entry, READ);
    expect((await b.request().get("k", READ))?.value).toEqual(entry);

    vi.spyOn(Date, "now").mockReturnValue(Date.now() - 60_000);
    await b.revalidateTag(TAG);
    expect(await a.request().get("k", READ)).toBeNull();
  });

  it("answers a stale-while-revalidate bust with a miss, not the old entry", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    const entry = fetchEntry(["dune"]);
    expect(await reader.get("k", READ)).toBeNull();
    await reader.set("k", entry, READ);
    expect((await b.request().get("k", READ))?.value).toEqual(entry);

    await b.revalidateTag(TAG, { expire: 365 * 24 * 60 * 60 });
    expect(await a.request().get("k", READ)).toBeNull();
  });

  it.each(["expired", "stale"])(
    "observes an older pod's %s mark while the deployment is rolling",
    async (legacyKind) => {
      const { a, b, prefix } = await twoPods();
      const initial = a.request();
      const late = a.request();
      const entry = fetchEntry(["before the clear"]);
      expect(await initial.get("filled", READ)).toBeNull();
      await initial.set("filled", entry, READ);
      expect((await b.request().get("filled", READ))?.value).toEqual(entry);
      expect(await late.get("late", READ)).toBeNull();

      const client = await createClient({ url: VALKEY_URL }).connect();
      const legacyKey = `${prefix}tag:${legacyKind}:${TAG}`;
      try {
        await client.set(legacyKey, String(Date.now()));
        expect(await b.request().get("filled", READ)).toBeNull();
        await late.set("late", entry, READ);
        expect(await client.exists(`${prefix}ordered:entry:late`)).toBe(0);

        await b.revalidateTag(TAG);
        const retry = a.request();
        const fresh = fetchEntry(["after the clear"]);
        expect(await retry.get("filled", READ)).toBeNull();
        await retry.set("filled", fresh, READ);
        expect((await b.request().get("filled", READ))?.value).toEqual(fresh);

        const stale = await client.get(`${prefix}tag:stale:${TAG}`);
        expect(Number(stale)).toBeGreaterThan(Date.now());
      } finally {
        client.destroy();
      }
    },
  );

  /* What the handler before this one wrote for a clear, with and without a profile. */
  const OLD_CLEARS = [
    { kind: "stale", marks: { stale: -3_600_000 } },
    { kind: "expired now", marks: { expired: -3_600_000 } },
    { kind: "stale, expired later", marks: { stale: -3_600_000, expired: 31_536_000_000 } },
  ] as const;

  async function clearAsOldPod(
    prefix: string,
    tag: string,
    marks: { readonly stale?: number; readonly expired?: number },
  ) {
    await withValkey(async (client) => {
      for (const [kind, from] of Object.entries(marks)) {
        await client.set(`${prefix}tag:${kind}:${tag}`, String(Date.now() + from), { EX: 172_800 });
      }
    });
  }

  describe.each(OLD_CLEARS)("a tag an older version cleared ($kind)", ({ marks }) => {
    it.each(["tag", "soft tag"] as const)("is cached again from the next read (%s)", async (as) => {
      const { a, b, prefix } = await twoPods();
      const read = as === "tag" ? READ : { ...READ, tags: [], softTags: [TAG] };
      await clearAsOldPod(prefix, TAG, marks);

      const reader = a.request();
      const entry = fetchEntry(["dune"]);
      expect(await reader.get("k", read)).toBeNull();
      await reader.set("k", entry, read);

      expect((await b.request().get("k", read))?.value).toEqual(entry);
      expect((await a.request().get("k", read))?.value).toEqual(entry);
    });

    it("is cached again when only the answer names it, one read later", async () => {
      const { a, b, prefix } = await twoPods();
      await clearAsOldPod(prefix, TAG, marks);
      const page = { kind: "APP_PAGE", html: "<p>hi</p>", headers: { "x-next-cache-tags": TAG } };

      for (const pod of [a, b]) {
        const reader = pod.request();
        expect(await reader.get("page")).toBeNull();
        await reader.set("page", page);
      }

      expect((await a.request().get("page"))?.value).toEqual(page);
    });

    it.each([
      { replacedBy: "a read", late: "after" },
      { replacedBy: "a read", late: "before" },
      { replacedBy: "a store", late: "after" },
      { replacedBy: "a clear", late: "after" },
      { replacedBy: "a clear", late: "before" },
    ] as const)(
      "refuses a fill begun before it, stored $late $replacedBy replaces the mark",
      async ({ replacedBy, late }) => {
        const { a, b, prefix } = await twoPods();
        const old = fetchEntry(["before the clear"]);
        // The order has begun, as it has on any running site.
        await b.revalidateTag("library:user-2");
        const reader = a.request();
        expect(await reader.get("k", READ)).toBeNull();
        const unseen = b.request();
        expect(await unseen.get("other")).toBeNull();
        await clearAsOldPod(prefix, TAG, marks);

        if (late === "before") await reader.set("k", old, READ);
        const other = b.request();
        if (replacedBy === "a read") await other.get("k", READ);
        if (replacedBy === "a store") await unseen.set("other", old, { tags: [TAG] });
        if (replacedBy === "a clear") await b.revalidateTag(TAG);
        if (late === "after") await reader.set("k", old, READ);

        expect(await b.request().get("k", READ)).toBeNull();
        expect(await a.request().get("k", READ)).toBeNull();
      },
    );

    it("still drops what was stored before it, once a read of another key has replaced the mark", async () => {
      const { a, b, prefix } = await twoPods();
      await b.revalidateTag("library:user-2");
      const reader = a.request();
      expect(await reader.get("k", READ)).toBeNull();
      await reader.set("k", fetchEntry(["before the clear"]), READ);
      await clearAsOldPod(prefix, TAG, marks);

      await b.request().get("another key", READ);

      expect(await a.request().get("k", READ)).toBeNull();
    });
  });

  it("keeps an entry for a day at most, and a clear's mark for longer than any entry", async () => {
    const { a, b, prefix } = await twoPods();
    const reader = a.request();
    await reader.get("k", READ);
    await reader.set("k", fetchEntry(["dune"]), READ);
    await b.revalidateTag(TAG);
    await clearAsOldPod(prefix, "library:user-2", { stale: 0 });
    await withValkey((client) => client.expire(`${prefix}tag:stale:library:user-2`, 60));
    await b.request().get("k", { ...READ, tags: ["library:user-2"] });

    await withValkey(async (client) => {
      const entry = await client.ttl(`${prefix}ordered:entry:k`);
      expect(entry).toBeGreaterThan(0);
      expect(entry).toBeLessThanOrEqual(86_400);
      // The mark of a clear, and one that replaced an older version's.
      expect(await client.ttl(`${prefix}tag:stale:${TAG}`)).toBeGreaterThan(86_400);
      expect(await client.ttl(`${prefix}tag:stale:library:user-2`)).toBeGreaterThan(86_400);
    });
  });

  it("honours a bust on a soft tag the reader passes", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    const entry = fetchEntry(["dune"]);
    const softRead = { ...READ, softTags: ["_N_T_/library"] };
    expect(await reader.get("k", READ)).toBeNull();
    await reader.set("k", entry, READ);
    expect((await b.request().get("k", softRead))?.value).toEqual(entry);

    await b.revalidateTag(softRead.softTags);
    expect(await a.request().get("k", softRead)).toBeNull();
    expect((await a.request().get("k", READ))?.value).toEqual(entry);
  });

  it("rejects a fill overtaken by a clear of its soft tag", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    const softRead = { ...READ, softTags: ["_N_T_/library"] };
    expect(await reader.get("k", softRead)).toBeNull();

    await b.revalidateTag(softRead.softTags);
    await reader.set("k", fetchEntry(["before the clear"]), READ);

    expect(await b.request().get("k", READ)).toBeNull();
  });

  it("keeps a fill cacheable when the clear only names another tag", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    const entry = fetchEntry(["dune"]);
    expect(await reader.get("k", READ)).toBeNull();
    await b.revalidateTag("library:user-2");

    await reader.set("k", entry, READ);

    expect((await b.request().get("k", READ))?.value).toEqual(entry);
  });

  it("round-trips the Buffers and Map a cached page carries", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    const page = {
      kind: "APP_PAGE",
      html: "<p>hi</p>",
      rscData: Buffer.from("rsc"),
      segmentData: new Map([["/seg", Buffer.from("segment")]]),
      headers: { "x-next-cache-tags": TAG },
      status: 200,
    };

    expect(await reader.get("page")).toBeNull();
    await reader.set("page", page);
    const read = (await b.request().get("page"))?.value;

    expect(read).toEqual(page);
    expect(Buffer.isBuffer(read.rscData)).toBe(true);
    expect(read.segmentData.get("/seg")?.toString()).toBe("segment");

    await b.revalidateTag(TAG);
    expect(await a.request().get("page")).toBeNull();
  });

  it("does not make a page fresh when Next re-stores it after regeneration fails", async () => {
    const { a, b } = await twoPods();
    const initial = a.request();
    expect(await initial.get("page")).toBeNull();
    await initial.set("page", { kind: "APP_PAGE", html: "<p>old page</p>" });

    const pathTag = "_N_T_/library";
    await b.revalidateTag(pathTag);
    const regeneration = a.request();
    const previous = await regeneration.get("page");
    expect(previous?.value.html).toBe("<p>old page</p>");
    await regeneration.set("page", previous?.value);

    expect(await b.request().get("page", { softTags: [pathTag] })).toBeNull();
  });

  it("keeps a skipped lookup from borrowing another invocation's proof", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    expect(await reader.get("k", READ)).toBeNull();
    await reader.set("k", fetchEntry(["untracked"]), { ...READ, fetchIdx: 2 });
    expect(await b.request().get("k", READ)).toBeNull();

    const tracked = fetchEntry(["tracked"]);
    await reader.set("k", tracked, READ);
    expect((await b.request().get("k", READ))?.value).toEqual(tracked);
  });

  it("discards stores when two lookups share an identity", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    expect(await reader.get("k", READ)).toBeNull();
    await b.revalidateTag(TAG);
    expect(await reader.get("k", READ)).toBeNull();

    await reader.set("k", fetchEntry(["before the clear"]), READ);
    expect(await b.request().get("k", READ)).toBeNull();
    await reader.set("k", fetchEntry(["ambiguous"]), READ);
    expect(await b.request().get("k", READ)).toBeNull();
  });

  it.each(["", "   ", "<>****", "x".repeat(10_000)].map((input, index) => ({ input, index })))(
    "preserves cache key and tag identity for opaque input case $index",
    async ({ input }) => {
      const { a, b } = await twoPods();
      const reader = a.request();
      const entry = fetchEntry(["dune"]);
      const read = { ...READ, tags: [input] };
      expect(await reader.get(input, read)).toBeNull();
      await reader.set(input, entry, read);
      expect((await b.request().get(input, read))?.value).toEqual(entry);

      await b.revalidateTag(input);
      expect(await a.request().get(input, read)).toBeNull();
    },
  );

  it("discards the store after a failed lookup, even when Valkey accepts writes again", async () => {
    const { a, b, prefix, reports } = await twoPods();
    const client = await createClient({ url: VALKEY_URL }).connect();
    const rawKey = `${prefix}ordered:entry:k`;
    const reader = a.request();
    const entry = fetchEntry(["dune"]);
    try {
      // Valkey refuses to read it as an entry, so the lookup itself fails.
      await client.lPush(rawKey, "not an entry");
      expect(await reader.get("k", READ)).toBeNull();
      expect(reports).toContain("get");
      await client.del(rawKey);

      await reader.set("k", entry, READ);
      expect(await b.request().get("k", READ)).toBeNull();

      const retry = a.request();
      expect(await retry.get("k", READ)).toBeNull();
      await retry.set("k", entry, READ);
      expect((await b.request().get("k", READ))?.value).toEqual(entry);
    } finally {
      client.destroy();
    }
  });

  it.each(["corrupt JSON", "{}"])("reports an entry it can't read (%s), and replaces it", async (raw) => {
    const { a, b, prefix, reports } = await twoPods();
    const reader = a.request();
    expect(await reader.get("k", READ)).toBeNull();
    await reader.set("k", fetchEntry(["dune"]), READ);
    await withValkey((client) => client.set(`${prefix}ordered:entry:k`, raw));

    const next = b.request();
    const entry = fetchEntry(["arrakis"]);
    expect(await next.get("k", READ)).toBeNull();
    expect(reports).toEqual(["get"]);
    await next.set("k", entry, READ);
    expect((await a.request().get("k", READ))?.value).toEqual(entry);
  });

  it("keeps surviving callbacks from overwriting entries after a Valkey reset", async () => {
    const { a, b, prefix } = await twoPods();
    const before = a.request();
    expect(await before.get("k", READ)).toBeNull();

    const client = await createClient({ url: VALKEY_URL }).connect();
    try {
      expect(await client.del(`${prefix}ordered:epoch`)).toBe(1);
      const after = b.request();
      const fresh = fetchEntry(["after the reset"]);
      expect(await after.get("k", READ)).toBeNull();
      await after.set("k", fresh, READ);
      expect((await a.request().get("k", READ))?.value).toEqual(fresh);

      await before.set("k", fetchEntry(["before the reset"]), READ);
      expect((await a.request().get("k", READ))?.value).toEqual(fresh);
    } finally {
      client.destroy();
    }
  });

  it("drops a fill that outlives its lookup proof", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    const entry = fetchEntry(["dune"]);
    expect(await reader.get("k", READ)).toBeNull();

    const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 86_400_000);
    await reader.set("k", entry, READ);
    clock.mockRestore();
    expect(await b.request().get("k", READ)).toBeNull();

    const retry = a.request();
    expect(await retry.get("k", READ)).toBeNull();
    await retry.set("k", entry, READ);
    expect((await b.request().get("k", READ))?.value).toEqual(entry);
  });

  it("discards abandoned lookups when Next resets the request cache", async () => {
    const { a, b } = await twoPods();
    const reader = a.request();
    expect(await reader.get("k", READ)).toBeNull();

    reader.resetRequestCache();
    await reader.set("k", fetchEntry(["abandoned"]), READ);
    expect(await b.request().get("k", READ)).toBeNull();

    expect(await reader.get("k", READ)).toBeNull();
    const fresh = fetchEntry(["fresh"]);
    await reader.set("k", fresh, READ);
    expect((await b.request().get("k", READ))?.value).toEqual(fresh);
  });
});

describe("with Valkey unreachable", () => {
  /**
   * A cache outage costs speed, not correctness: every read is a miss, so Next runs the
   * real query. Nothing throws into a render, and the lost invalidation is reported —
   * once, not once per call.
   */
  it("misses, never throws, and reports a lost invalidation once", async () => {
    const reports: string[] = [];
    const handler = createCacheHandler({
      url: "redis://127.0.0.1:1",
      prefix: `test:${randomUUID()}:`,
      report: (operation: string) => reports.push(operation),
    });
    open.push(handler);
    await handler.connected;

    const request = handler.request();
    expect(await request.get("k", READ)).toBeNull();
    await expect(request.set("k", fetchEntry(["dune"]), READ)).resolves.toBeUndefined();
    await handler.revalidateTag(TAG);
    await handler.revalidateTag(TAG);

    expect(reports.filter((operation) => operation === "revalidateTag")).toHaveLength(1);
    expect(reports).toContain("connection");
  });
});
