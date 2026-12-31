import { Agent, createServer, request as send } from "node:http";
import type { AddressInfo } from "node:net";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { answerFor } from "@/lib/auth-requests";

/**
 * What `/api/auth` takes (issue #826), with no Better Auth and no database. The route that
 * asks is in `tests/auth-route.test.ts`.
 */

const APP = "https://app.example.test";

/** What the app sends to each POST, as a browser was seen to send it. */
const SIGN_IN = { provider: "google", callbackURL: "/", errorCallbackURL: "/sign-in" };

const POSTS: [path: string, body: object][] = [
  ["/sign-in/social", SIGN_IN],
  ["/sign-out", {}],
  ["/revoke-other-sessions", {}],
  ["/update-user", { name: "A Name" }],
  ["/update-user", { timezone: "Africa/Cairo" }],
  ["/update-user", { name: "A Name", timezone: "Africa/Cairo" }],
];

const GETS = ["/callback/google"];

/** A POST as the app makes one, but for what a test changes. `null` leaves a header out. */
function post(
  path: string,
  body: object | string | null,
  {
    origin = APP,
    type = "application/json",
  }: { origin?: string | null; type?: string | null } = {},
) {
  const headers = new Headers();
  if (origin !== null) headers.set("origin", origin);
  const text = typeof body === "string" || body === null ? body : JSON.stringify(body);
  // A string body is given `text/plain` by `Request` itself, so bytes are sent.
  const request = new Request(`${APP}/api/auth${path}`, {
    method: "POST",
    headers,
    body: text === null ? null : new TextEncoder().encode(text),
  });
  if (type !== null) request.headers.set("content-type", type);
  return request;
}

/** A sign-out whose body is this stream. */
const sending = (body: ReadableStream) =>
  new Request(`${APP}/api/auth/sign-out`, {
    method: "POST",
    headers: { origin: APP, "content-type": "application/json" },
    body,
    duplex: "half",
  } as RequestInit);

const ask = (request: Request, appURL: string | undefined = APP) => answerFor(request, appURL);

const bare = (method: string, path: string, headers: Record<string, string> = {}) =>
  new Request(`${APP}/api/auth${path}`, { method, headers: { origin: APP, ...headers } });

describe("the requests the app and Google make", () => {
  it.each(GETS)("GET %s", async (path) => {
    expect(await ask(bare("GET", path))).toBe("yes");
  });

  it.each(GETS)("GET %s with a query string", async (path) => {
    expect(await ask(bare("GET", `${path}?state=abc&error=access_denied`))).toBe("yes");
  });

  // Google's redirect back carries no `Origin` this route could ask for.
  it("GET needs no Origin, content type or BETTER_AUTH_URL", async () => {
    const request = new Request(`${APP}/api/auth/callback/google?state=abc`);
    expect(await answerFor(request, undefined)).toBe("yes");
  });

  it.each(POSTS)("POST %s %j", async (path, body) => {
    expect(await ask(post(path, body))).toBe("yes");
  });

  it("POST with a query string", async () => {
    expect(await ask(post("/sign-out?from=settings", {}))).toBe("yes");
  });

  it.each(["application/json; charset=utf-8", "application/json;charset=UTF-8", "Application/JSON"])(
    "POST as %s",
    async (type) => {
      expect(await ask(post("/sign-out", {}, { type }))).toBe("yes");
    },
  );

  it.each([`${APP}/`, `${APP}/api/auth`, "https://APP.example.test:443"])(
    "compares origins, with BETTER_AUTH_URL as %s",
    async (appURL) => {
      expect(await ask(post("/sign-out", {}), appURL)).toBe("yes");
    },
  );

  it("leaves the body unread, to be handed on whole", async () => {
    const request = post("/sign-in/social", SIGN_IN);
    expect(await ask(request)).toBe("yes");
    expect(request.bodyUsed).toBe(false);
    expect(await request.json()).toEqual(SIGN_IN);
  });
});

describe("the callback, by Sec-Fetch-Dest", () => {
  const callback = (headers: Record<string, string>) =>
    bare("GET", "/callback/google?code=a-code&state=abc", headers);

  it.each<[string, Record<string, string>]>([
    ["a page being opened", { "sec-fetch-dest": "document" }],
    ["no Sec-Fetch header at all", {}],
    [
      "no Sec-Fetch-Dest beside the other Sec-Fetch headers",
      { "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" },
    ],
  ])("takes %s", async (_, headers) => {
    expect(await ask(callback(headers))).toBe("yes");
  });

  it.each([
    ["image", "image"],
    ["empty", "empty"],
    ["iframe", "iframe"],
    ["script", "script"],
    ["an empty value", ""],
    ["a blank value", "   "],
    ["another case", "Document"],
    ["given twice", "document, document"],
    ["markup", "<>"],
    ["a value of absurd length", "document".repeat(10_000)],
  ])("answers 404 to %s", async (_, dest) => {
    // Navigating, from another site: the other headers don't make up for this one.
    const headers = {
      "sec-fetch-dest": dest,
      "sec-fetch-site": "cross-site",
      "sec-fetch-mode": "navigate",
    };
    expect(await ask(callback(headers))).toBe(404);
  });

  // `fetch`, which the app sends each POST with, says `empty`.
  it.each(POSTS)("leaves POST %s %j as it was", async (path, body) => {
    const request = post(path, body);
    request.headers.set("sec-fetch-dest", "empty");
    expect(await ask(request)).toBe("yes");
  });
});

describe("404: not in the table", () => {
  it.each(GETS.flatMap((path) => ["POST", "PUT", "PATCH", "DELETE", "HEAD"].map((m) => [m, path])))(
    "%s %s",
    async (method, path) => {
      expect(await ask(bare(method!, path!))).toBe(404);
    },
  );

  it.each(
    [...new Set(POSTS.map(([path]) => path))].flatMap((path) =>
      ["GET", "PUT", "PATCH", "DELETE", "HEAD"].map((method) => [method, path]),
    ),
  )("%s %s", async (method, path) => {
    expect(await ask(bare(method!, path!))).toBe(404);
  });

  it.each([
    "",
    "/",
    "/get-session",
    "/list-sessions",
    "/error",
    "/sign-up/email",
    "/callback/github",
    "/sign-out/",
    "//sign-out",
    "/sign-in//social",
    "/sign%2Dout",
    "/sign-in%2Fsocial",
    "/Sign-Out",
  ])("the path %j", async (path) => {
    expect(await ask(post(path, {}))).toBe(404);
    expect(await ask(bare("GET", path))).toBe(404);
  });

  it("is said before anything about where a request is from or what it carries", async () => {
    const request = post("/get-session", "not json", { origin: null, type: null });
    expect(await ask(request, undefined)).toBe(404);
  });
});

describe.each(POSTS)("403: POST %s %j", (path, body) => {
  it.each([
    ["another address", "https://elsewhere.example.test"],
    ["the same host without TLS", "http://app.example.test"],
    ["another port", `${APP}:8443`],
    ["an address that starts the same", `${APP}.elsewhere.example.test`],
    ["an opaque origin", "null"],
    ["an empty Origin", ""],
    ["no Origin", null],
  ])("from %s", async (_, origin) => {
    expect(await ask(post(path, body, { origin }))).toBe(403);
  });

  it.each([
    "text/plain",
    "text/plain;charset=UTF-8",
    "application/x-www-form-urlencoded",
    "multipart/form-data; boundary=x",
    "application/jsonp",
    "application/json-patch+json",
    "application/vnd.api+json",
    "application/json, text/plain",
    "application/json; boundary=x",
    "",
    null,
  ])("as %j", async (type) => {
    expect(await ask(post(path, body, { type }))).toBe(403);
  });
});

describe("403: BETTER_AUTH_URL names no address", () => {
  it.each([
    ["unset", undefined],
    ["empty", ""],
    ["blank", "   "],
    ["not an address", "****"],
  ])("%s", async (_, appURL) => {
    expect(await answerFor(post("/sign-out", {}), appURL)).toBe(403);
  });

  // With no scheme it reads as one, `app:`, whose origin is the text "null".
  it("written without its scheme, and asked from an opaque origin", async () => {
    const request = post("/sign-out", {}, { origin: "null" });
    expect(await ask(request, "app.example.test:443")).toBe(403);
  });
});

describe.each(POSTS)("400: POST %s %j", (path, body) => {
  it("with a field more", async () => {
    expect(await ask(post(path, { ...body, image: "https://elsewhere.example.test/a.png" }))).toBe(
      400,
    );
  });

  it.each([
    ["no body", null],
    ["an empty body", ""],
    ["a blank body", "   "],
    ["a broken body", '{"name":'],
    ["markup", "<>"],
    ["an array", "[]"],
    ["null", "null"],
    ["a string", '"{}"'],
    ["a number", "1"],
  ])("with %s", async (_, text) => {
    expect(await ask(post(path, text))).toBe(400);
  });
});

describe("400: not what the app sends", () => {
  it("a body cut off on its way", async () => {
    const body = new ReadableStream({ start: (stream) => stream.error(new Error("cut off")) });
    expect(await ask(sending(body))).toBe(400);
  });

  it.each([
    ["another provider", { ...SIGN_IN, provider: "github" }],
    ["another address to return to", { ...SIGN_IN, callbackURL: "https://elsewhere.example.test" }],
    ["another path to return to", { ...SIGN_IN, callbackURL: "/settings" }],
    ["a protocol-relative address", { ...SIGN_IN, errorCallbackURL: "//elsewhere.example.test" }],
    ["the app's own address written out", { ...SIGN_IN, callbackURL: `${APP}/` }],
    ["no provider", { callbackURL: "/", errorCallbackURL: "/sign-in" }],
    ["no errorCallbackURL", { provider: "google", callbackURL: "/" }],
    ["a flag the app never sets", { ...SIGN_IN, disableRedirect: true }],
    ["a list where the provider goes", { ...SIGN_IN, provider: ["google"] }],
  ])("sign-in with %s", async (_, body) => {
    expect(await ask(post("/sign-in/social", body))).toBe(400);
  });

  it.each([
    ["nothing", "{}"],
    ["another field alone", '{"image":"a"}'],
    ["a name that is no string", '{"name":null}'],
    ["a time zone that is no string", '{"timezone":1}'],
    ["a key that names the prototype", '{"name":"A","__proto__":{}}'],
    ["a name of absurd length", JSON.stringify({ name: "a".repeat(100_000) })],
  ])("update-user with %s", async (_, text) => {
    expect(await ask(post("/update-user", text))).toBe(400);
  });
});

describe("how long a body may be", () => {
  /** The cap, in bytes. */
  const LONGEST = 4096;

  /** What a sign-out carries, in this many bytes: JSON may end in blanks. */
  const blanks = (bytes: number) => new TextEncoder().encode("{}".padEnd(bytes));

  /**
   * A sign-out sent in pieces, each made only when it is asked for. `length` is what it says
   * of itself, and `asked` counts the pieces.
   */
  function streamed(pieces: Uint8Array[], length?: string, cutOff = false) {
    const count = { asked: 0 };
    const body = new ReadableStream<Uint8Array>(
      {
        pull(stream) {
          const piece = pieces[count.asked++];
          if (piece) stream.enqueue(piece);
          else if (cutOff) stream.error(new Error("cut off"));
          else stream.close();
        },
      },
      { highWaterMark: 0 },
    );
    const request = sending(body);
    if (length !== undefined) request.headers.set("content-length", length);
    return { request, count };
  }

  /** A body of `bytes`, in pieces of a kilobyte. */
  function kilobytes(bytes: number) {
    const whole = blanks(bytes);
    return Array.from({ length: Math.ceil(bytes / 1024) }, (_, index) =>
      whole.slice(index * 1024, (index + 1) * 1024),
    );
  }

  /** What is read ahead of need is read by now. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 10));

  it.each([
    ["its length", String(LONGEST)],
    ["no length", undefined],
    ["a length that says less", "2"],
  ])("takes one exactly at the cap, with %s, and leaves it whole", async (_, length) => {
    const { request } = streamed(kilobytes(LONGEST), length);
    expect(await ask(request)).toBe("yes");
    expect(request.bodyUsed).toBe(false);
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(blanks(LONGEST));
  });

  it.each([
    ["one byte over", String(LONGEST + 1)],
    ["far over", "9".repeat(400)],
    ["not a number", "two"],
    ["empty", ""],
    ["below nothing", "-2"],
    ["written as a power", "2e0"],
    ["written in hexadecimal", "0x2"],
    ["given twice", "2, 2"],
  ])("refuses a length that is %s, and reads nothing", async (_, length) => {
    const { request, count } = streamed([blanks(2)], length);
    expect(await ask(request)).toBe(400);
    await settled();
    expect(count.asked).toBe(0);
  });

  it.each([
    ["no length", undefined],
    ["a length that says less", "2"],
  ])("refuses one a byte over, with %s", async (_, length) => {
    expect(await ask(streamed(kilobytes(LONGEST + 1), length).request)).toBe(400);
  });

  it.each([
    ["no length", undefined],
    ["a length that says less", "2"],
  ])("answers at the cap, then reads the rest and drops it, with %s", async (_, length) => {
    const { request, count } = streamed(kilobytes(100 * 1024), length);
    expect(await ask(request)).toBe(400);
    // The fifth goes over. A few more may be asked for before the answer is seen.
    expect(count.asked).toBeGreaterThanOrEqual(5);
    expect(count.asked).toBeLessThan(20);
    await settled();
    // Every piece, and the one that isn't there.
    expect(count.asked).toBe(101);
  });

  it("answers at the cap when the rest never comes", async () => {
    const body = new ReadableStream({ start: (stream) => stream.enqueue(blanks(LONGEST + 1)) });
    expect(await ask(sending(body))).toBe(400);
  });

  it("keeps none of what it drops, while more is still to come", async () => {
    setFlagsFromString("--expose-gc");
    const collect: () => void = runInNewContext("gc");
    const kept = () => {
      collect();
      return process.memoryUsage().arrayBuffers / 1024 ** 2;
    };

    let sent = 0;
    const body = new ReadableStream({
      pull(stream) {
        if (sent < 64) stream.enqueue(new Uint8Array(1024 ** 2));
        // The last one is waited for, and never comes.
        else return new Promise(() => {});
        sent += 1;
      },
    });
    const request = sending(body);
    const before = kept();
    expect(await ask(request)).toBe(400);
    await settled();
    expect(sent).toBe(64);
    // One collection may leave some of what nothing holds, so it is read until it settles.
    await expect.poll(() => kept() - before, { timeout: 4_000 }).toBeLessThan(8);
    expect(request.bodyUsed).toBe(true);
  });

  // It is refused by then, so its failing has nobody to tell.
  it.each([
    ["with the piece that goes over", (fail: () => void) => fail()],
    ["later", (fail: () => void) => void setTimeout(fail, 5)],
  ])("a body that fails past the cap, %s, is nobody's error", async (_, when) => {
    const unhandled: unknown[] = [];
    const note = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", note);
    try {
      let pulled = false;
      const body = new ReadableStream(
        {
          pull(stream) {
            if (pulled) return;
            pulled = true;
            stream.enqueue(blanks(LONGEST + 1));
            when(() => stream.error(new Error("cut off")));
          },
        },
        { highWaterMark: 0 },
      );
      expect(await ask(sending(body))).toBe(400);
      await settled();
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  it("counts bytes, not letters", async () => {
    const text = JSON.stringify({ name: "名".repeat(2000) });
    expect(text.length).toBeLessThan(LONGEST);
    expect(await ask(post("/update-user", text))).toBe(400);
  });

  it("refuses a body cut off after what could stand alone", async () => {
    expect(await ask(streamed([blanks(2)], undefined, true).request)).toBe(400);
  });

  // 24 is the field's `maxLength` (`display-name-control.tsx`), which counts as `length` does.
  it.each([
    ["of three bytes a letter", "名".repeat(24)],
    ["of emoji", "🎬".repeat(12)],
    ["of letters JSON writes as six", "\u0001".repeat(24)],
  ])("the longest name fits, %s, with the longest zone", async (_, name) => {
    expect(name).toHaveLength(24);
    const timezone = Intl.supportedValuesOf("timeZone").reduce((longest, zone) =>
      zone.length > longest.length ? zone : longest,
    );
    const request = post("/update-user", { name, timezone });
    const { byteLength } = await request.clone().arrayBuffer();
    request.headers.set("content-length", String(byteLength));
    expect(await ask(request)).toBe("yes");
    expect(await request.json()).toEqual({ name, timezone });
  });
});

describe("over one kept-open connection", () => {
  const server = createServer(async (incoming, outgoing) => {
    const request = new Request(`${APP}${incoming.url}`, {
      method: "POST",
      headers: incoming.headers as Record<string, string>,
      // As Next hands it over: read only once it is asked for.
      body: incoming,
      duplex: "half",
    } as unknown as RequestInit);
    const answer = await ask(request);
    outgoing.writeHead(answer === "yes" ? 200 : answer).end("answered");
  });
  let agent: Agent;

  beforeEach(async () => {
    agent = new Agent({ keepAlive: true, maxSockets: 1 });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });

  afterEach(async () => {
    agent.destroy();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  /** The answer, and the port it was asked from, which tells one connection from another. */
  function over(path: string, body: string, headers: Record<string, string> = {}) {
    return new Promise<{ status?: number; from?: number }>((resolve, reject) => {
      const sent = send(
        {
          agent,
          port: (server.address() as AddressInfo).port,
          path: `/api/auth${path}`,
          method: "POST",
          headers: { origin: APP, "content-type": "application/json", ...headers },
        },
        (answer) => {
          const from = answer.socket.localPort;
          answer.resume().on("end", () => resolve({ status: answer.statusCode, from }));
        },
      );
      sent.on("error", reject);
      // Written before it is ended, a body with no length goes in chunks.
      sent.write(body);
      sent.end();
    });
  }

  // More than the connection's own buffers hold: a small one passes either way.
  const LARGE = "{}".padEnd(4_000_000);
  const length = { "content-length": String(LARGE.length) };
  const elsewhere = { origin: "https://elsewhere.example.test" };
  const text = { "content-type": "text/plain" };

  it.each<[string, number, string, Record<string, string>]>([
    ["goes over the cap", 400, "/sign-out", {}],
    ["says it is too long", 400, "/sign-out", length],
    ["is on a path not in the table", 404, "/get-session", {}],
    ["is on a path not in the table, with its length", 404, "/get-session", length],
    ["is from another address", 403, "/sign-out", elsewhere],
    ["is from another address, with its length", 403, "/sign-out", { ...elsewhere, ...length }],
    ["is of another type", 403, "/sign-out", text],
    ["is of another type, with its length", 403, "/sign-out", { ...text, ...length }],
  ])("a large body that %s doesn't hold up the next request", async (_, status, path, headers) => {
    const refused = await over(path, LARGE, headers);
    expect(refused.status).toBe(status);

    // Held up, it is reset once the server gives up on the connection, seconds later.
    const next = await Promise.race([
      over("/sign-out", "{}"),
      new Promise((resolve) => setTimeout(resolve, 2000, "no answer")),
    ]);
    expect(next).toEqual({ status: 200, from: refused.from });
  });
});
