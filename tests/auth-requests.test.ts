import { describe, expect, it } from "vitest";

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

const ask = (request: Request, appURL: string | undefined = APP) => answerFor(request, appURL);

const bare = (method: string, path: string) =>
  new Request(`${APP}/api/auth${path}`, { method, headers: { origin: APP } });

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
    const request = new Request(`${APP}/api/auth/sign-out`, {
      method: "POST",
      headers: { origin: APP, "content-type": "application/json" },
      body: new ReadableStream({ start: (stream) => stream.error(new Error("cut off")) }),
      duplex: "half",
    } as RequestInit);
    expect(await ask(request)).toBe(400);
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
    const request = new Request(`${APP}/api/auth/sign-out`, {
      method: "POST",
      headers: { origin: APP, "content-type": "application/json" },
      body,
      duplex: "half",
    } as RequestInit);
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
  ])("stops reading at the cap, with %s", async (_, length) => {
    const { request, count } = streamed(kilobytes(100 * 1024), length);
    expect(await ask(request)).toBe(400);
    await settled();
    // The fifth goes over. The copy asks for one more before it is wanted.
    expect(count.asked).toBeGreaterThanOrEqual(5);
    expect(count.asked).toBeLessThanOrEqual(6);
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
