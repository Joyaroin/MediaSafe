import { randomBytes } from "node:crypto";

import type { Pool } from "@neondatabase/serverless";
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { getCookies } from "better-auth/cookies";
import { makeSignature } from "better-auth/crypto";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  asUserId,
  ensureCalendarFeedToken,
  renewCalendarFeedToken,
  switchOffLastWatchedSharing,
  switchOnLastWatchedSharing,
} from "@/db/access";
import type { Database } from "@/db/client";
import { createPool } from "@/db/driver";
import * as schema from "@/db/schema";
import { session as sessionTable, user } from "@/db/schema";
import { authOptions } from "@/lib/auth";
import { requireCalendarFeedToken, requireLastWatchedSharing } from "@/lib/session";
import { setUpTestDatabase } from "./support/database";

/**
 * Issue #825: the session Better Auth answers with holds neither link's token, and Settings
 * reads them off the reader's own row.
 *
 * The session is a real one: the real `authOptions`, with the database and a secret swapped,
 * as `signup-timezone-integration.test.ts` does, and `lib/session.ts` asks that instance.
 *
 * A token is the whole credential, so every assertion on one is a boolean: a failure prints
 * no token.
 */

const stand = vi.hoisted(() => ({
  auth: null as unknown,
  db: null as unknown,
  cookie: "",
}));

vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getAuth: () => stand.auth,
}));
vi.mock("@/db/client", () => ({ getDb: () => stand.db }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ cookie: stand.cookie }),
  cookies: async () => {
    throw new Error("Nothing here sets a cookie.");
  },
}));

const database = setUpTestDatabase("mediasafe_session_link_fields_test");

const SECRET = "a-test-secret-that-is-long-enough-to-not-warn-0000";

function buildAuth(against: Database) {
  return betterAuth({
    ...authOptions,
    database: (options: BetterAuthOptions) =>
      drizzleAdapter(against, { provider: "pg", schema })(options),
    secret: SECRET,
    baseURL: "http://localhost:3000",
  });
}

let pool: Pool;
let db: Database;
let auth: ReturnType<typeof buildAuth>;

beforeAll(() => {
  pool = createPool(database.connectionString());
  db = drizzle(pool, { schema });
  auth = buildAuth(db);
  stand.auth = auth;
});

afterAll(async () => {
  await pool.end();
});

beforeEach(() => {
  stand.db = db;
  stand.cookie = "";
});

// A test that fails must not leave its `getSession` answering for the next one.
afterEach(() => {
  vi.restoreAllMocks();
});

let counter = 0;

/** An account and a session for it; returns the id and the cookie a browser would send. */
async function signIn(): Promise<{ id: string; cookie: string }> {
  const id = `reader-${++counter}`;
  await db.insert(user).values({ id, name: id, email: `${id}@example.test` });

  const token = randomBytes(32).toString("hex");
  await db.insert(sessionTable).values({
    id: `session-${counter}`,
    token,
    userId: id,
    expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24),
  });

  const { name } = getCookies(authOptions).sessionToken;
  const signed = `${token}.${await makeSignature(token, SECRET)}`;

  return { id, cookie: `${name}=${encodeURIComponent(signed)}` };
}

/** Both links made and sharing on. */
async function signInWithBothLinks() {
  const reader = await signIn();
  const feed = await ensureCalendarFeedToken(asUserId(reader.id), db);
  const lastWatched = await switchOnLastWatchedSharing(asUserId(reader.id), db);
  return { ...reader, feed, lastWatched };
}

/** What `read` threw. An answer is reported without its value, which may hold a token. */
function thrownBy(read: () => Promise<unknown>): Promise<unknown> {
  return read().then(
    () => "an answer",
    (error: unknown) => error,
  );
}

/** What `redirect("/sign-in")` throws. */
const TO_SIGN_IN = { digest: expect.stringContaining(";/sign-in;") };

/** The field names in an answer's `user`, after checking that it is this reader's. */
function fieldsOf(answer: { user: object & { id: string } } | null, id: string): string[] {
  expect(answer?.user.id).toBe(id);
  return Object.keys(answer!.user);
}

describe("what a session answers with", () => {
  it("holds neither link's token, in getSession's answer or in GET /get-session's", async () => {
    const reader = await signInWithBothLinks();
    const [row] = await db.select().from(user).where(eq(user.id, reader.id));
    expect(row.calendarFeedToken !== null && row.lastWatchedToken !== null).toBe(true);

    const headers = new Headers({ cookie: reader.cookie });
    const direct = fieldsOf(await auth.api.getSession({ headers }), reader.id);

    // Better Auth's own handler, not the app's route.
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/get-session", { headers }),
    );
    expect(response.status).toBe(200);
    const http = fieldsOf(await response.json(), reader.id);

    for (const fields of [direct, http]) {
      // The answer is the whole row but for these two.
      expect(fields).toContain("sharesLastWatched");
      expect(fields).not.toContain("calendarFeedToken");
      expect(fields).not.toContain("lastWatchedToken");
    }
  });
});

describe("what Settings reads for the signed-in reader", () => {
  it("answers no link before one is made, and sharing off", async () => {
    stand.cookie = (await signIn()).cookie;

    expect((await requireCalendarFeedToken()) === null).toBe(true);
    const sharing = await requireLastWatchedSharing();
    expect(sharing.on).toBe(false);
    expect(sharing.token === null).toBe(true);
  });

  it("answers this reader's own links and never another's", async () => {
    const one = await signInWithBothLinks();
    const two = await signInWithBothLinks();
    expect(one.feed !== two.feed && one.lastWatched !== two.lastWatched).toBe(true);

    for (const reader of [one, two]) {
      stand.cookie = reader.cookie;

      expect((await requireCalendarFeedToken()) === reader.feed).toBe(true);
      const sharing = await requireLastWatchedSharing();
      expect(sharing.on).toBe(true);
      expect(sharing.token === reader.lastWatched).toBe(true);
    }
  });

  it("answers the link just replaced, and keeps the other's while sharing is off", async () => {
    const reader = await signInWithBothLinks();
    stand.cookie = reader.cookie;
    expect((await requireCalendarFeedToken()) === reader.feed).toBe(true);

    const replaced = await renewCalendarFeedToken(asUserId(reader.id), db);
    await switchOffLastWatchedSharing(asUserId(reader.id), db);

    expect((await requireCalendarFeedToken()) === replaced).toBe(true);
    const off = await requireLastWatchedSharing();
    expect(off.on).toBe(false);
    expect(off.token === reader.lastWatched).toBe(true);
  });

  it("takes sharing from the row it takes the link from, not from the session", async () => {
    const reader = await signInWithBothLinks();
    stand.cookie = reader.cookie;

    // A session answered while sharing was on, then a switch off before the row is read.
    const answered = await auth.api.getSession({ headers: new Headers({ cookie: reader.cookie }) });
    expect(answered?.user.sharesLastWatched).toBe(true);
    const spy = vi.spyOn(auth.api, "getSession").mockResolvedValue(answered);
    await switchOffLastWatchedSharing(asUserId(reader.id), db);

    expect((await requireLastWatchedSharing()).on).toBe(false);
    expect(spy).toHaveBeenCalled();
  });

  it("goes to sign-in once the session has ended", async () => {
    const reader = await signInWithBothLinks();
    stand.cookie = reader.cookie;
    expect((await requireCalendarFeedToken()) === reader.feed).toBe(true);

    await db.delete(sessionTable).where(eq(sessionTable.userId, reader.id));

    expect(await thrownBy(requireCalendarFeedToken)).toMatchObject(TO_SIGN_IN);
    expect(await thrownBy(requireLastWatchedSharing)).toMatchObject(TO_SIGN_IN);
  });

  it.each([
    ["the calendar link", requireCalendarFeedToken],
    ["sharing", requireLastWatchedSharing],
  ])("goes to sign-in when the account is deleted before %s is read", async (_, read) => {
    const reader = await signInWithBothLinks();
    stand.cookie = reader.cookie;

    // The session still answers, and the row is deleted before the second read.
    const answered = await auth.api.getSession({ headers: new Headers({ cookie: reader.cookie }) });
    const spy = vi.spyOn(auth.api, "getSession").mockResolvedValue(answered);
    await db.delete(user).where(eq(user.id, reader.id));

    expect(await thrownBy(read)).toMatchObject(TO_SIGN_IN);
    expect(spy).toHaveBeenCalled();
  });

  it.each([
    ["the calendar link", requireCalendarFeedToken],
    ["sharing", requireLastWatchedSharing],
  ])("throws when %s cannot be read, and reads it the next time", async (_, read) => {
    const reader = await signInWithBothLinks();
    stand.cookie = reader.cookie;

    const failure = new Error("The read failed.");
    stand.db = {
      select: () => {
        throw failure;
      },
    };
    expect(await thrownBy(read)).toBe(failure);

    stand.db = db;
    const answer = await read();
    const token = typeof answer === "string" ? answer : answer?.token;
    expect(token === reader.feed || token === reader.lastWatched).toBe(true);
  });

  it("answers nothing while the row is still being read", async () => {
    const reader = await signInWithBothLinks();
    stand.cookie = reader.cookie;

    // The session's own read needs the table too, so it is answered beforehand.
    const answered = await auth.api.getSession({ headers: new Headers({ cookie: reader.cookie }) });
    const spy = vi.spyOn(auth.api, "getSession").mockResolvedValue(answered);

    const holder = await pool.connect();
    let settled = false;
    let reading!: Promise<string | null>;
    try {
      await holder.query("BEGIN");
      await holder.query('LOCK TABLE "user" IN ACCESS EXCLUSIVE MODE');

      reading = requireCalendarFeedToken().finally(() => {
        settled = true;
      });

      await vi.waitFor(
        async () => {
          const waiting = await holder.query(
            `SELECT 1 FROM pg_locks WHERE NOT granted AND relation = '"user"'::regclass`,
          );
          expect(waiting.rows).toHaveLength(1);
        },
        { timeout: 30_000 },
      );
      expect(settled).toBe(false);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }

    expect((await reading) === reader.feed).toBe(true);
    expect(spy).toHaveBeenCalled();
    // The limit only stops a hang.
  }, 60_000);
});
