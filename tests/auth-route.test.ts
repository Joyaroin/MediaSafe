import { makeSignature } from "better-auth/crypto";
import { getCookies } from "better-auth/cookies";
import { eq, sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as schema from "@/db/schema";
import { database, setUpTestDatabase } from "./support/database";

/**
 * `/api/auth` with the real Better Auth behind it, on a scratch database (issue #826). What
 * the table takes is `tests/auth-requests.test.ts`; here, what a refused request leaves
 * behind, that one it takes arrives whole, and where a callback that comes back wrong is sent
 * (issue #828).
 */

const APP = vi.hoisted(() => {
  process.env.BETTER_AUTH_URL = "https://app.example.test";
  process.env.BETTER_AUTH_SECRET = `${crypto.randomUUID()}${crypto.randomUUID()}`;
  process.env.GOOGLE_CLIENT_ID = "a-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "a-client-secret";
  return process.env.BETTER_AUTH_URL;
});

vi.mock("@/db/client", () => ({ getDb: () => database() }));

const { GET, POST } = await import("@/app/api/auth/[...all]/route");
const { authOptions, getAuth } = await import("@/lib/auth");

setUpTestDatabase("mediasafe_auth_route");

const SIGN_IN = { provider: "google", callbackURL: "/", errorCallbackURL: "/sign-in" };

let handler: { mockClear: () => void };

// After the database: Better Auth opens its adapter as it is built.
beforeAll(() => {
  handler = vi.spyOn(getAuth(), "handler");
});

beforeEach(() => {
  handler.mockClear();
});

/** A signed-in reader, and the cookie header their browser would send. */
async function signedIn() {
  const userId = `reader-${crypto.randomUUID()}`;
  await database()
    .insert(schema.user)
    .values({ id: userId, name: "Before", email: `${userId}@example.test`, timezone: "UTC" });
  const token = crypto.randomUUID();
  await database()
    .insert(schema.session)
    .values({
      id: crypto.randomUUID(),
      token,
      userId,
      expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24),
    });
  const signature = await makeSignature(token, process.env.BETTER_AUTH_SECRET!);
  const { name } = getCookies(authOptions).sessionToken;
  return { userId, cookie: `${name}=${encodeURIComponent(`${token}.${signature}`)}` };
}

/** Every row of the five tables Better Auth writes. */
const rows = async () => ({
  user: await database().select().from(schema.user),
  session: await database().select().from(schema.session),
  account: await database().select().from(schema.account),
  verification: await database().select().from(schema.verification),
  rateLimit: await database().select().from(schema.rateLimit),
});

function send(
  method: "GET" | "POST" | "HEAD",
  path: string,
  { body, headers = {} }: { body?: string; headers?: Record<string, string> } = {},
) {
  const request = new Request(`${APP}/api/auth${path}`, {
    method,
    headers: {
      "cf-connecting-ip": "203.0.113.7",
      origin: APP,
      "content-type": "application/json",
      ...headers,
    },
    body,
  });
  return (method === "POST" ? POST : GET)(request);
}

const elsewhere = { origin: "https://elsewhere.example.test" };

describe("/api/auth", () => {
  it("a refused request writes nothing", async () => {
    const { cookie } = await signedIn();
    const before = await rows();

    const signIn = JSON.stringify(SIGN_IN);
    const refused: [status: number, ...Parameters<typeof send>][] = [
      [403, "POST", "/sign-in/social", { body: signIn, headers: elsewhere }],
      [403, "POST", "/sign-in/social", { body: signIn, headers: { "content-type": "text/plain" } }],
      [403, "POST", "/sign-in/social", { body: signIn, headers: { origin: "null" } }],
      [400, "POST", "/sign-in/social", { body: "{" }],
      [400, "POST", "/sign-in/social", { body: JSON.stringify({ ...SIGN_IN, provider: "x" }) }],
      [404, "GET", "/sign-in/social"],
      [404, "HEAD", "/sign-in/social"],
      [404, "GET", "/get-session", { headers: { cookie } }],
      [404, "GET", "/list-sessions", { headers: { cookie } }],
      [403, "POST", "/sign-out", { body: "{}", headers: { ...elsewhere, cookie } }],
      [403, "POST", "/revoke-other-sessions", { body: "{}", headers: { ...elsewhere, cookie } }],
      [403, "POST", "/update-user", { body: '{"name":"A"}', headers: { ...elsewhere, cookie } }],
      [400, "POST", "/update-user", { body: '{"name":"A","image":"a"}', headers: { cookie } }],
      [404, "POST", "/delete-user", { body: "{}", headers: { cookie } }],
    ];

    for (const [status, ...request] of refused) {
      const response = await send(...request);
      const label = request.slice(0, 2).join(" ");
      expect(response.status, label).toBe(status);
      expect([...response.headers.keys()], label).toEqual(["content-type"]);
      expect(response.headers.get("content-type"), label).toContain("text/plain");
      expect((await response.text()).length, label).toBeLessThan(60);
    }

    expect(handler).not.toHaveBeenCalled();
    expect(await rows()).toEqual(before);
  });

  // The other half of the test above: the same tables do change for a request that is taken.
  it("a sign-in it takes is handed to Better Auth, which answers with Google's address", async () => {
    const before = await rows();

    const response = await send("POST", "/sign-in/social", { body: JSON.stringify(SIGN_IN) });

    expect(response.status).toBe(200);
    expect((await response.json()).url).toMatch(/^https:\/\/accounts\.google\.com\//);
    expect(handler).toHaveBeenCalledTimes(1);
    const after = await rows();
    expect(after.verification.length).toBe(before.verification.length + 1);
    expect(after.rateLimit.length).toBeGreaterThan(before.rateLimit.length);
  });

  it("a name it takes is saved, and a sign-out ends the session", async () => {
    const { userId, cookie } = await signedIn();

    const named = await send("POST", "/update-user", {
      body: '{"name":"After"}',
      headers: { cookie },
    });
    expect(named.status).toBe(200);
    expect((await rows()).user.find((row) => row.id === userId)!.name).toBe("After");

    const out = await send("POST", "/sign-out", { body: "{}", headers: { cookie } });
    expect(out.status).toBe(200);
    expect((await rows()).session.filter((row) => row.userId === userId)).toEqual([]);
  });

  it("a callback that isn't a page being opened writes nothing", async () => {
    // A sign-in that was started, so that handed on, this callback would use it up.
    const started = await send("POST", "/sign-in/social", { body: JSON.stringify(SIGN_IN) });
    const state = new URL((await started.json()).url).searchParams.get("state")!;
    const cookie = started.headers
      .getSetCookie()
      .map((each) => each.split(";")[0])
      .join("; ");
    const path = `/callback/google?error=access_denied&state=${encodeURIComponent(state)}`;
    const opening = (dest: string) => ({ headers: { cookie, "sec-fetch-dest": dest } });
    handler.mockClear();
    const before = await rows();

    for (const dest of ["image", "empty", "iframe", "script", ""]) {
      const response = await send("GET", path, opening(dest));
      expect(response.status, dest).toBe(404);
      expect([...response.headers.keys()], dest).toEqual(["content-type"]);
      expect(await response.text(), dest).toBe("There is nothing here.");
    }

    expect(handler).not.toHaveBeenCalled();
    expect(await rows()).toEqual(before);

    // The other half: opened as a page, the same request is handed on and uses it up.
    const taken = await send("GET", path, opening("document"));
    expect(taken.status).toBe(302);
    expect(new URL(taken.headers.get("location")!, APP).searchParams.get("error")).toBe("access_denied");
    expect(handler).toHaveBeenCalledTimes(1);
    expect((await rows()).verification.length).toBe(before.verification.length - 1);
  });

  it("reads BETTER_AUTH_URL when asked, and takes no POST without it", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "");
    try {
      const response = await send("POST", "/sign-out", { body: "{}" });
      expect(response.status).toBe(403);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

/** `count` more sessions of `userId`'s, and their tokens. */
async function moreSessions(userId: string, count: number) {
  const more = Array.from({ length: count }, () => ({
    id: crypto.randomUUID(),
    token: crypto.randomUUID(),
    userId,
    expiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24),
  }));
  await database().insert(schema.session).values(more);
  return more.map((row) => row.token);
}

const tokensOf = async (userId: string) =>
  (await database().select().from(schema.session).where(eq(schema.session.userId, userId)))
    .map((row) => row.token)
    .sort();

/** Runs `run` with the database refusing to delete the session with `token`. */
async function undeletable(token: string, run: () => Promise<void>) {
  await database().execute(
    sql.raw(`
      create function keep_session() returns trigger language plpgsql as
        $$ begin if old.token = '${token}' then raise exception 'kept'; end if; return old; end $$;
      create trigger keep_session before delete on session
        for each row execute function keep_session();
    `),
  );
  try {
    await run();
  } finally {
    await database().execute(sql.raw("drop function keep_session cascade"));
  }
}

const press = (path: "/sign-out" | "/revoke-other-sessions", cookie: string) =>
  send("POST", path, { body: "{}", headers: { cookie } });

/** Issue #851: a sign-out is answered as done once it is. */
describe("signing out", () => {
  it("other devices ends every other session, however many, and no other account's", async () => {
    const own = await signedIn();
    const other = await signedIn();
    await moreSessions(own.userId, 101);
    await moreSessions(other.userId, 2);
    const others = await tokensOf(other.userId);
    const [current] = (await tokensOf(own.userId)).filter((token) => own.cookie.includes(token));
    expect(await tokensOf(own.userId)).toHaveLength(102);

    const response = await press("/revoke-other-sessions", own.cookie);

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: true });
    expect(await tokensOf(own.userId)).toEqual([current]);
    expect(await tokensOf(other.userId)).toEqual(others);
  });

  it("that can't end the session is an error, keeps this device signed in, and works again", async () => {
    const { userId, cookie } = await signedIn();
    const [current] = await tokensOf(userId);

    await undeletable(current!, async () => {
      const response = await press("/sign-out", cookie);

      expect(response.status).toBe(500);
      // The cookie is left where it is.
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await tokensOf(userId)).toEqual([current]);
    });

    const again = await press("/sign-out", cookie);
    expect(again.status).toBe(200);
    expect(await again.json()).toEqual({ success: true });
    expect(await tokensOf(userId)).toEqual([]);
  });

  it("of a session already ended is done, once and twice at once", async () => {
    const { userId, cookie } = await signedIn();

    const together = await Promise.all([press("/sign-out", cookie), press("/sign-out", cookie)]);
    const after = await press("/sign-out", cookie);

    for (const response of [...together, after]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ success: true });
    }
    expect(await tokensOf(userId)).toEqual([]);
  });

  it("other devices, when one can't be ended, is an error, and works again", async () => {
    const { userId, cookie } = await signedIn();
    const [current] = await tokensOf(userId);
    const [stuck] = await moreSessions(userId, 2);

    await undeletable(stuck!, async () => {
      const response = await press("/revoke-other-sessions", cookie);

      expect(response.status).toBe(500);
      expect(response.headers.getSetCookie()).toEqual([]);
      expect(await tokensOf(userId)).toEqual(expect.arrayContaining([current, stuck]));
    });

    const again = await press("/revoke-other-sessions", cookie);
    expect(again.status).toBe(200);
    expect(await tokensOf(userId)).toEqual([current]);
  });

  it("other devices, when this session can't be read, ends nothing and says so", async () => {
    const { userId, cookie } = await signedIn();
    await moreSessions(userId, 2);
    const before = await tokensOf(userId);
    const { internalAdapter } = await getAuth().$context;
    const read = vi
      .spyOn(internalAdapter, "findSession")
      .mockRejectedValueOnce(new Error("connect refused"));

    const response = await press("/revoke-other-sessions", cookie);

    expect(read).toHaveBeenCalled();
    read.mockRestore();
    expect(response.status).toBe(401);
    expect(await tokensOf(userId)).toEqual(before);
  });
});

/** Where a callback sent the browser, and the cookies it set on the way. */
async function callback(query: string, headers: Record<string, string> = {}) {
  const response = await send("GET", `/callback/google${query}`, { headers });
  const to = new URL(response.headers.get("location") ?? "none:", APP);
  return { status: response.status, to, cookies: response.headers.getSetCookie() };
}

/** Sign-in on the app's own address, with a word that says only that it failed. */
function expectSignInFailed({ status, to }: Awaited<ReturnType<typeof callback>>) {
  expect(status).toBe(302);
  expect([to.origin, to.pathname, [...to.searchParams.keys()]]).toEqual([
    APP,
    "/sign-in",
    ["error"],
  ]);
  expect(to.searchParams.get("error")).toBeTruthy();
}

describe("a callback that comes back wrong", () => {
  it.each([
    ["no state", ""],
    ["no state, and words of its own", "?error=planted-word&error_description=planted-words"],
    ["a state nobody started", "?code=a-code&state=nobody-started-this"],
    ["an empty state", "?code=a-code&state="],
    ["a blank state", "?code=a-code&state=%20%20"],
    ["a state of markup", "?code=a-code&state=%3C%3E"],
    ["a state of absurd length", `?code=a-code&state=${"a".repeat(10_000)}`],
    ["a state the database can't hold", "?code=a-code&state=%00"],
  ])("with %s is sent to sign-in, which says so", async (_, query) => {
    const answer = await callback(query);

    expectSignInFailed(answer);
    expect(answer.to.href).not.toContain("planted");
  });

  it("a second time, for one that was started, is sent there too", async () => {
    const started = await send("POST", "/sign-in/social", { body: JSON.stringify(SIGN_IN) });
    const state = new URL((await started.json()).url).searchParams.get("state")!;
    const cookie = started.headers
      .getSetCookie()
      .map((each) => each.split(";")[0])
      .join("; ");
    const query = `?error=access_denied&state=${encodeURIComponent(state)}`;

    const first = await callback(query, { cookie });
    expect(first.to.searchParams.get("error")).toBe("access_denied");
    const again = await callback(query, { cookie });

    expectSignInFailed(again);
    expect(again.to.searchParams.get("error")).toBe("state_mismatch");
  });

  it.each(["", "?code=a-code&state=nobody-started-this"])(
    "%j leaves a signed-in reader's session as it was",
    async (query) => {
      const { userId, cookie } = await signedIn();
      const before = (await rows()).session.filter((row) => row.userId === userId);
      expect(before).toHaveLength(1);

      const answer = await callback(query, { cookie });

      expectSignInFailed(answer);
      expect(answer.cookies.filter((each) => each.includes("session_token"))).toEqual([]);
      expect((await rows()).session.filter((row) => row.userId === userId)).toEqual(before);
    },
  );
});
