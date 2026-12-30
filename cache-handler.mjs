// @ts-check
import { randomUUID } from "node:crypto";

import { createClient } from "redis";

/**
 * The Next.js cache, shared across pods through Valkey.
 *
 * On Vercel the data cache is one store every instance reads. Self-hosted, each pod keeps
 * its own, so a `revalidateTag` reaches only the pod that ran it and every other pod keeps
 * serving what it had — up to forever, for the library reads, which carry no `revalidate`
 * window. This handler moves the entries and the tag invalidations into Valkey, so a bust
 * on one pod is a bust on all of them.
 *
 * Wired in `next.config.ts` for every build, with the in-memory layer off
 * (`cacheMaxMemorySize: 0`) — a per-pod copy in front of this would reintroduce exactly
 * the disagreement it exists to remove. Loaded by the server at run time with a plain
 * dynamic `import()`, not through the bundler, which is why it is JavaScript.
 *
 * ── Why it checks tags itself ────────────────────────────────────────────────────────
 *
 * Next's `IncrementalCache` checks an entry's tags against a tag manifest that is a `Map`
 * in the process (`incremental-cache/tags-manifest.external.js`), and only the built-in
 * file-system handler writes to it. So with this handler that check sees nothing, and the
 * only place tag state can be shared from is here. An answer whose read began before
 * one of its tags was cleared is never served after the clear. Valkey orders lookups
 * and clears, so pod clocks do not participate in tag checks.
 *
 * **A stale tag is a miss here, not a stale hit.** `revalidateTag(tag, "max")` marks a tag
 * stale, and the built-in handler answers that with stale-while-revalidate: the next reader
 * gets the old entry once. `get` cannot say "stale" — `IncrementalCache` derives that from
 * the entry's age and its `revalidate`, and the library reads have none, so an old entry
 * handed back would be served as fresh indefinitely. So both kinds of bust are a miss, and
 * the next read waits for the database. Fresher than on Vercel, and one blocking read
 * dearer, only on the read right after a write.
 *
 * ── Failure is a miss, reported ──────────────────────────────────────────────────────
 *
 * Valkey is a cache, so an outage costs speed and nothing else: `get` answers a miss and
 * the read goes to the database. That is not the lie `mediasafe/no-empty-catch` forbids —
 * a miss makes Next run the real query, whose own failure still throws. What must not be
 * silent is the failure itself, so every one goes to Sentry, at most once a minute per
 * operation, so an outage is one event rather than one per cached read.
 *
 * The one failure that costs correctness is a `revalidateTag` that never reached Valkey:
 * its entries survive the bust. Entries therefore expire from Valkey after a day whatever
 * their tags say, which bounds that staleness, and the report names the tags.
 */

/** Longest any entry lives in Valkey, and so the longest a lost invalidation can last. */
const ENTRY_TTL_SECONDS = 24 * 60 * 60;

// Clear marks outlive an entry and any pending fill that could have started before it.
const TAG_TTL_SECONDS = 2 * ENTRY_TTL_SECONDS;
const FILL_MAX_AGE_MS = 5 * 60 * 1000;
const MAX_REQUEST_LOOKUPS = 1024;

// Old pods parse the stale mark as a Date.now() timestamp. This prefix puts the
// mark beyond the Date range for those pods while leaving the revision readable here.
const ORDERED_STALE_PREFIX = "9000000000000000.";

// A clear made by an older version has no place in the order, so nothing can be stored
// against it. The first script to meet one gives it the next place: later than every read
// already begun, whose store is still refused, and no later than the reads after it. For
// a script whose KEYS are the epoch, the revision, the entry, then each tag's two keys.
const ORDER_OLD_CLEARS = `
  local prefix = '${ORDERED_STALE_PREFIX}'
  local ordered
  for i = 4, #KEYS, 2 do
    local stale = redis.call('GET', KEYS[i])
    if redis.call('EXISTS', KEYS[i + 1]) == 1 or (stale and string.sub(stale, 1, #prefix) ~= prefix) then
      if not ordered then
        redis.call('INCR', KEYS[2])
        ordered = prefix .. redis.call('GET', KEYS[2])
      end
      redis.call('SET', KEYS[i], ordered, 'EX', ${TAG_TTL_SECONDS})
      redis.call('DEL', KEYS[i + 1])
    end
  end
`;

// One Valkey round trip both reads the cache and observes the last clear. The epoch
// makes a Valkey reset invalidate proofs that are still in flight in a pod.
const LOOKUP = `
  local epoch = redis.call('GET', KEYS[1])
  if not epoch then
    epoch = ARGV[1]
    redis.call('SET', KEYS[1], epoch)
  end
  ${ORDER_OLD_CLEARS}
  return {epoch, redis.call('GET', KEYS[2]) or '0', redis.call('GET', KEYS[3])}
`;

// Both hard expiry and stale-while-revalidate become a miss in this handler.
const CLEAR = `
  redis.call('SET', KEYS[1], ARGV[1], 'NX')
  redis.call('INCR', KEYS[2])
  local revision = redis.call('GET', KEYS[2])
  for i = 3, #KEYS, 2 do
    redis.call('SET', KEYS[i], '${ORDERED_STALE_PREFIX}' .. revision, 'EX', ARGV[2])
    redis.call('DEL', KEYS[i + 1])
  end
`;

const STORE = `
  if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
  ${ORDER_OLD_CLEARS}
  for i = 4, #KEYS, 2 do
    local stale = redis.call('GET', KEYS[i])
    if stale then
      local cleared = tonumber(string.sub(stale, #prefix + 1))
      if not cleared or cleared > tonumber(ARGV[2]) then return 0 end
    end
  end
  redis.call('SET', KEYS[3], ARGV[3], 'EX', ARGV[4])
  return 1
`;

/** A cache that answers slower than this is worse than a miss. */
const COMMAND_TIMEOUT_MS = 500;

const REPORT_INTERVAL_MS = 60_000;

/**
 * @typedef {{ tags?: string[], softTags?: string[], fetchIdx?: number }} GetContext
 * @typedef {{ tags?: string[], fetchIdx?: number }} SetContext
 * @typedef {{ epoch: string, revision: string }} ReadOrder
 * @typedef {ReadOrder & { lastModified: number, tags: string[], value: unknown }} StoredEntry
 * @typedef {{ startedAt: number, tags: string[], order?: ReadOrder, hit?: unknown }} Lookup
 * @typedef {(operation: string, error: unknown) => void} Reporter
 */

/**
 * The handler's behaviour, with its connection and its reporting passed in, so
 * `tests/cache-handler.test.ts` can run two of them against one real Valkey — two pods'
 * worth — and one against a Valkey that is not there.
 *
 * @param {{ url: string, prefix?: string, report?: Reporter }} options
 */
export function createCacheHandler({ url, prefix = "mediasafe:", report = reportToSentry }) {
  /** @type {Map<string, number>} */
  const lastReported = new Map();

  /** @param {string} operation @param {unknown} error */
  function failed(operation, error) {
    const now = Date.now();
    if (now - (lastReported.get(operation) ?? -Infinity) < REPORT_INTERVAL_MS) return;
    lastReported.set(operation, now);
    report(operation, error);
  }

  const client = createClient({
    url,
    // No queue while disconnected: a command either runs now or fails now. A queue would
    // hold every cached read on the page until Valkey came back.
    disableOfflineQueue: true,
    commandOptions: { timeout: COMMAND_TIMEOUT_MS },
    socket: {
      connectTimeout: 1_000,
      reconnectStrategy: (retries) => Math.min(retries * 200, 5_000),
    },
  });
  // An `error` with no listener would take the server down with it.
  client.on("error", (error) => failed("connection", error));
  // Settles on the first answer either way. `connect()` itself never settles while
  // Valkey is down — the reconnect strategy keeps it trying.
  /** @type {Promise<void>} */
  const connected = new Promise((resolve) => {
    client.once("ready", () => resolve());
    client.once("error", () => resolve());
  });
  client.connect().catch((error) => failed("connection", error));

  // Old entries carry a write timestamp and cannot prove when their read began.
  const namespace = `${prefix}ordered:`;
  const epochKey = `${namespace}epoch`;
  const revisionKey = `${namespace}revision`;
  // A tag clear from an old pod still reaches the new handler during a rolling deploy.
  /** @param {string} tag */
  const tagKeys = (tag) => [`${prefix}tag:stale:${tag}`, `${prefix}tag:expired:${tag}`];
  /** @param {string} key */
  const entryKey = (key) => `${namespace}entry:${key}`;

  function request() {
    // Next passes the same fetchIdx to get and set for an unstable_cache invocation.
    // Time-based refreshes may set after a hit. A hit without a refresh, an abandoned
    // callback, or a failed lookup can leave a slot behind until request cleanup.
    /** @type {Map<string, Lookup | null>} */
    const lookups = new Map();

    /** @param {string} key @param {GetContext | SetContext} [ctx] */
    const lookupId = (key, ctx) => JSON.stringify([key, ctx?.fetchIdx]);

    return {
      /**
       * @param {string} key
       * @param {GetContext} [ctx]
       * @returns {Promise<{ lastModified: number, value: any } | null>}
       */
      async get(key, ctx) {
        const id = lookupId(key, ctx);
        /** @type {Lookup} */
        const lookup = {
          startedAt: performance.now(),
          tags: [...(ctx?.tags ?? []), ...(ctx?.softTags ?? [])],
        };
        if (lookups.has(id)) {
          // Two lookups with the same identity cannot be matched safely to their sets.
          lookups.set(id, null);
        } else if (lookups.size < MAX_REQUEST_LOOKUPS) {
          lookups.set(id, lookup);
        }

        // A disconnected client reports through its connection error handler.
        if (!client.isReady) return null;
        try {
          const [epoch, revision, raw] = /** @type {[string, string, string | null]} */ (
            await client.eval(LOOKUP, {
              keys: [epochKey, revisionKey, entryKey(key), ...new Set(lookup.tags.flatMap(tagKeys))],
              arguments: [randomUUID()],
            })
          );
          // Before the entry is read, so that one that can't be read is replaced.
          lookup.order = { epoch, revision };
          let entry = null;
          if (raw !== null) {
            const cached = /** @type {StoredEntry} */ (deserialize(raw));
            const tags = [...new Set([...cached.tags, ...lookup.tags])];
            if (cached.epoch === epoch) {
              if (tags.length === 0) {
                entry = cached;
              } else {
                const [currentEpoch, ...marks] = await client.mGet([epochKey, ...tags.flatMap(tagKeys)]);
                if (currentEpoch !== epoch) return null;
                if (!tags.some((_, i) => clearedSince(marks[2 * i], marks[2 * i + 1], cached.revision))) {
                  entry = cached;
                }
              }
            }
          }
          if (ctx?.fetchIdx === undefined && entry) lookup.hit = entry.value;
          return entry && { lastModified: entry.lastModified, value: entry.value };
        } catch (error) {
          failed("get", error);
          return null;
        }
      },

      /**
       * @param {string} key
       * @param {any} data
       * @param {SetContext} [ctx]
       */
      async set(key, data, ctx) {
        const id = lookupId(key, ctx);
        const lookup = lookups.get(id);
        if (lookup) lookups.set(id, null);
        if (!client.isReady) return;
        try {
          if (data === null) {
            await client.del(entryKey(key));
            return;
          }
          if (!lookup?.order || performance.now() - lookup.startedAt >= FILL_MAX_AGE_MS) return;
          // Next can re-set the same cached page on regeneration failure.
          if (data === lookup.hit) return;
          const tags = tagsOf(data, ctx);
          const checks = [...new Set([...tags, ...lookup.tags])];
          /** @type {StoredEntry} */
          const entry = { ...lookup.order, lastModified: Date.now(), tags, value: data };
          await client.eval(STORE, {
            keys: [epochKey, revisionKey, entryKey(key), ...checks.flatMap(tagKeys)],
            arguments: [entry.epoch, entry.revision, serialize(entry), String(ENTRY_TTL_SECONDS)],
          });
        } catch (error) {
          failed("set", error);
        }
      },

      resetRequestCache() {
        lookups.clear();
      },
    };
  }

  return {
    /** Resolves once the first connection attempt has succeeded or failed. For tests. */
    connected,
    request,

    /** @type {(tags: string | string[], durations?: { expire?: number }) => Promise<void>} */
    async revalidateTag(tags) {
      const list = typeof tags === "string" ? [tags] : tags;
      if (list.length === 0) return;
      try {
        await client.eval(CLEAR, {
          keys: [epochKey, revisionKey, ...list.flatMap(tagKeys)],
          arguments: [randomUUID(), String(TAG_TTL_SECONDS)],
        });
      } catch (error) {
        failed(
          "revalidateTag",
          new Error(`Tags not invalidated, and stale for up to a day: ${list.join(", ")}`, {
            cause: error,
          }),
        );
      }
    },

    /** Drops the connection and stops reconnecting. For tests. */
    close() {
      if (client.isOpen) client.destroy();
    },
  };
}

/**
 * A legacy mark gives no order relative to the entry's read, so it always makes a miss.
 * @param {string | null} stale
 * @param {string | null} expired
 * @param {string} revision
 */
function clearedSince(stale, expired, revision) {
  if (expired !== null) return true;
  if (stale === null) return false;
  if (!stale.startsWith(ORDERED_STALE_PREFIX)) return true;
  const suffix = stale.slice(ORDERED_STALE_PREFIX.length);
  const cleared = Number(suffix);
  return suffix === "" || !Number.isSafeInteger(cleared) || cleared > Number(revision);
}

/**
 * The tags an entry is written with. `unstable_cache` passes them in `ctx`; a cached page
 * or route handler carries its own in the `x-next-cache-tags` header.
 *
 * @param {any} data
 * @param {SetContext} [ctx]
 * @returns {string[]}
 */
function tagsOf(data, ctx) {
  const header = data?.headers?.["x-next-cache-tags"];
  const fromHeader = typeof header === "string" ? header.split(",") : [];
  return [...new Set([...(ctx?.tags ?? []), ...fromHeader])];
}

/**
 * JSON, except that the page kinds carry `Buffer`s and a `Map` of them, which JSON would
 * flatten into something that does not read back. The replacer reads `this[key]` because
 * `Buffer#toJSON` has already run by the time it sees `value`.
 *
 * @param {StoredEntry} entry
 */
function serialize(entry) {
  return JSON.stringify(entry, function (key, value) {
    const original = this[key];
    if (Buffer.isBuffer(original)) return { $buffer: original.toString("base64") };
    if (original instanceof Map) return { $map: [...original.entries()] };
    return value;
  });
}

/** @param {string} raw */
function deserialize(raw) {
  return JSON.parse(raw, (_key, value) => {
    if (value && typeof value === "object") {
      if (typeof value.$buffer === "string") return Buffer.from(value.$buffer, "base64");
      if (Array.isArray(value.$map)) return new Map(value.$map);
    }
    return value;
  });
}

/** @type {Reporter} */
function reportToSentry(operation, error) {
  console.error(`[cache] ${operation} failed; answering as a miss`, error);
  // Imported when first needed: the tests never report here, and the server has long since
  // initialised Sentry by the time anything fails.
  import("@sentry/nextjs").then(
    (Sentry) => Sentry.captureException(error, { tags: { cache_handler: operation } }),
    (importError) => console.error("[cache] could not load Sentry to report", importError),
  );
}

/**
 * One connection per process. Next constructs a handler per request, so the instance
 * below is a thin face over this module-level one.
 */
const shared = process.env.VALKEY_URL
  ? createCacheHandler({ url: process.env.VALKEY_URL, prefix: process.env.VALKEY_CACHE_PREFIX })
  : undefined;

if (!shared) {
  // Not an error: with no store every read is a miss, which is slow and never wrong. A
  // build is the usual case — nothing is cached at build time here.
  console.warn("[cache] VALKEY_URL is not set; caching nothing");
}

export default class CacheHandler {
  #request = shared?.request();

  /**
   * @param {string} key
   * @param {GetContext} ctx
   */
  get(key, ctx) {
    return this.#request ? this.#request.get(key, ctx) : Promise.resolve(null);
  }

  /**
   * @param {string} key
   * @param {any} data
   * @param {SetContext} ctx
   */
  set(key, data, ctx) {
    return this.#request ? this.#request.set(key, data, ctx) : Promise.resolve();
  }

  /**
   * @param {string | string[]} tags
   * @param {{ expire?: number }} [durations]
   */
  revalidateTag(tags, durations) {
    return shared ? shared.revalidateTag(tags, durations) : Promise.resolve();
  }

  resetRequestCache() {
    this.#request?.resetRequestCache();
  }
}
