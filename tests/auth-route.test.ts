import { makeSignature } from "better-auth/crypto";
import { getCookies } from "better-auth/cookies";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as schema from "@/db/schema";
import { database, setUpTestDatabase } from "./support/database";

/**
 * `/api/auth` with the real Better Auth behind it, on a scratch database (issue #826). What
 * the table takes is `tests/auth-requests.test.ts`; here, what a refused request leaves
 * behind, and that one it takes arrives whole.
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
