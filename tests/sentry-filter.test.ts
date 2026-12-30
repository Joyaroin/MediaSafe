import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";

import * as Sentry from "@sentry/nextjs";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { sentryFilter } from "@/errors/sentry-filter";
import { referenceFor } from "@/errors/reference";

/**
 * Issue #696 — nothing private about a reader reaches Sentry.
 *
 * The server config is imported as the app imports it, so the SDK runs with the app's own
 * options; only the transport is swapped for one that keeps what it was handed. The DSN
 * points at a closed local port. Every value here is made up.
 */

const { sent, inits, printed } = vi.hoisted(() => {
  // A closed port: were the fake transport ever bypassed, nothing would leave the machine.
  process.env.SENTRY_DSN = "http://e2e@127.0.0.1:9/1";
  // Kept from before the SDK wraps `console`: it calls `beforeBreadcrumb` with its own
  // wrapper taken off, so a spy put on afterwards would not see that line.
  const printed: unknown[][] = [];
  const error = console.error;
  console.error = (...args: unknown[]) => {
    printed.push(args);
    error(...args);
  };
  return {
    printed,
    sent: [] as unknown[],
    inits: [] as Array<Record<string, unknown>>,
  };
});

vi.mock("@sentry/nextjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sentry/nextjs")>();
  // Node's ESM view of the SDK's CommonJS build names only some exports; the rest are on
  // `default`, which the bundled app does not need.
  const whole = { ...(actual as unknown as { default: typeof actual }).default, ...actual };
  return {
    ...whole,
    init: (options: Parameters<typeof actual.init>[0]) => {
      inits.push(options as Record<string, unknown>);
      // Only the first config starts the SDK: the server one, imported first below.
      if (inits.length > 1) return undefined;
      return whole.init({
        ...options,
        transport: () => ({
          send: async (envelope: unknown) => {
            sent.push(envelope);
            return {};
          },
          flush: async () => true,
        }),
      });
    },
  };
});

/** Made-up values, assembled here so no literal in the repo looks like a secret. */
const made = (name: string) => ["made", "up", name].join("-");
const SECRETS = {
  sessionToken: made("session-token"),
  email: `${made("reader")}@example.test`,
  cookie: made("cookie"),
  bearer: made("cron-secret"),
  feed: made("feed-secret"),
  lastWatched: made("last-watched-secret"),
  query: made("search-words"),
  body: made("posted-body"),
  referer: made("referer"),
  otherHeader: made("other-header"),
  detail: made("detail-address"),
  echoed: made("echoed-value"),
  nested: made("nested-param"),
  listName: made("list-name"),
} as const;

const SQL = 'select "id" from "session" where "session"."token" = $1';

/** A failed query as drizzle throws it, over an error shaped as Postgres's. */
function failedQuery(params: unknown[], cause: Error = new Error("connect refused")): Error {
  return new DrizzleQueryError(SQL, params, cause);
}

function postgresError(message: string, detail?: string): Error {
  return Object.assign(new Error(message), { code: "23505", detail });
}

type SentEvent = {
  event_id: string;
  message?: string;
  transaction?: string;
  user?: unknown;
  request?: { url?: string; method?: string; headers?: Record<string, string> };
  tags?: Record<string, unknown>;
  extra?: Record<string, unknown>;
  contexts?: Record<string, Record<string, unknown>>;
  breadcrumbs?: Array<{ category?: string; message?: string; data?: Record<string, unknown> }>;
  exception?: { values: Array<{ type: string; value: string; stacktrace?: { frames: unknown[] } }> };
};

function sentItems(type: string): SentEvent[] {
  return sent.flatMap((envelope) =>
    (envelope as [unknown, Array<[{ type: string }, SentEvent]>])[1]
      .filter(([header]) => header.type === type)
      .map(([, payload]) => payload),
  );
}

/** Everything that would have left, envelope headers included. */
const wire = () => JSON.stringify(sent);

/** What each event held before the filter saw it, to prove a test planted what it claims. */
const raw: string[] = [];

let server: Server;
let origin: string;
/** What the next request to `server` does. */
let onRequest: (path: string, method: string, headers: Record<string, string>) => Promise<void>;

beforeAll(async () => {
  await import("@/sentry.server.config");

  Sentry.getGlobalScope().addEventProcessor((event) => {
    const { request, exception, extra, contexts, transaction, breadcrumbs } = event;
    raw.push(JSON.stringify({ request, exception, extra, contexts, transaction, breadcrumbs }));
    return event;
  });

  // The handler runs in the request's own async context, as Next's do, so the SDK's
  // request data is on whatever it reports.
  server = createServer(async (request, response) => {
    request.resume();
    // Not for the requests the handler itself makes, which are there for their breadcrumbs.
    if (request.headers["x-inner"] === undefined) {
      await onRequest(request.url!, request.method!, request.headers as Record<string, string>);
    }
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await Sentry.close(1000);
});

afterEach(() => {
  sent.length = 0;
  raw.length = 0;
  // Also the transaction name, `extra` and event processors a test put on it.
  Sentry.getIsolationScope().clear();
  vi.restoreAllMocks();
});

describe("a failed query on a secret link, reported by onRequestError", () => {
  let events: SentEvent[];
  let before: string;
  let envelopes: string;

  beforeAll(async () => {
    onRequest = async (path, method, headers) => {
      const inner = { headers: { "x-inner": "1" } };
      // Real outgoing requests to both secret links: the SDK's own fetch breadcrumbs.
      await fetch(`${origin}/api/calendar/${SECRETS.feed}.ics?q=${SECRETS.query}`, inner);
      await fetch(`${origin}/api/last-watched/${SECRETS.lastWatched}`, inner);
      // The browser's shapes of the same.
      Sentry.addBreadcrumb({
        category: "fetch",
        data: { url: `/api/calendar/${SECRETS.feed}?q=${SECRETS.query}`, method: "GET" },
      });
      Sentry.addBreadcrumb({
        category: "navigation",
        data: {
          from: `/search?q=${SECRETS.query}`,
          to: `/api/last-watched/${SECRETS.lastWatched}`,
        },
      });

      // Put straight on the scope, which `beforeBreadcrumb` never sees.
      Sentry.getIsolationScope().addBreadcrumb({
        category: "ui.input",
        message: `input[name="${SECRETS.listName}"]`,
        data: { arguments: [SECRETS.sessionToken] },
      });

      const nested = new Error("Could not add the title.", {
        cause: failedQuery(
          [SECRETS.nested, SECRETS.sessionToken],
          postgresError(
            `invalid input syntax for type uuid: "${SECRETS.echoed}"`,
            `Key (email)=(${SECRETS.detail}) already exists.`,
          ),
        ),
      });
      const pool = postgresError(
        'duplicate key value violates unique constraint "user_email_unique"',
        `Key (email)=(${SECRETS.detail}) already exists.`,
      );
      // Console breadcrumbs: a failed query handed to `console`, and one printed out whole,
      // causes and `detail` included.
      console.error("[cache] get failed; answering as a miss", failedQuery([SECRETS.nested]));
      console.error(inspect(nested));
      console.log({ params: [SECRETS.sessionToken], at: "object" });

      Sentry.withScope((scope) => {
        scope.setExtra("failure", {
          query: SQL,
          params: [SECRETS.sessionToken],
          message: failedQuery([SECRETS.email]).message,
          detail: `Key (email)=(${SECRETS.detail}) already exists.`,
        });
        scope.setContext("failed", { said: String(failedQuery([SECRETS.email])), pool });
        Sentry.captureRequestError(
          new Error(`A list name must be 1-100 characters; got "${SECRETS.listName}".`, {
            cause: nested,
          }),
          { path, method, headers },
          { routerKind: "App Router", routePath: "/api/calendar/[feed]", routeType: "route" },
        );
      });
      Sentry.captureRequestError(
        failedQuery([SECRETS.sessionToken, SECRETS.email], pool),
        { path, method, headers },
        { routerKind: "App Router", routePath: "/api/calendar/[feed]", routeType: "route" },
      );
      // An event that takes its request and transaction name from the SDK alone.
      Sentry.captureException(failedQuery([SECRETS.email]));
    };

    await fetch(`${origin}/api/calendar/${SECRETS.feed}?q=${SECRETS.query}`, {
      method: "POST",
      body: SECRETS.body,
      headers: {
        cookie: `better-auth.session_token=${SECRETS.cookie}`,
        authorization: `Bearer ${SECRETS.bearer}`,
        referer: `${origin}/search?q=${SECRETS.referer}`,
        "x-other": SECRETS.otherHeader,
        "user-agent": "made-up-agent",
      },
    });
    await Sentry.flush(2000);
    // Told apart by what they hold: the order they are sent in is the SDK's affair.
    const all = sentItems("event");
    const last = (event: SentEvent) => event.exception!.values.at(-1)!.value;
    events = [
      all.find((event) => last(event).startsWith("A list name"))!,
      all.find((event) => last(event).startsWith("Failed query:") && event.contexts?.nextjs)!,
      all.find((event) => last(event).startsWith("Failed query:") && !event.contexts?.nextjs)!,
    ];
    expect(all).toHaveLength(3);
    before = raw.join("\n");
    envelopes = wire();
  });

  it("had every private value in what the SDK gathered", () => {
    // No body here: with these options the SDK does not gather one. The browser-shaped
    // request further down plants it. Breadcrumbs are filtered as they are added, so what
    // shows they were planted is that each kind arrived, below.
    for (const name of [
      "sessionToken",
      "email",
      "cookie",
      "bearer",
      "feed",
      "query",
      "referer",
      "otherHeader",
      "nested",
      "echoed",
      "detail",
      "listName",
    ] as const) {
      expect(before, name).toContain(SECRETS[name]);
    }
    const crumbs = events[0].breadcrumbs!;
    expect(crumbs.filter((crumb) => crumb.category === "console")).toHaveLength(3);
    expect(crumbs.filter((crumb) => crumb.category === "http")).toHaveLength(2);
    expect(crumbs.map((crumb) => crumb.category)).toContain("fetch");
    expect(crumbs.map((crumb) => crumb.category)).toContain("navigation");
    expect(crumbs.map((crumb) => crumb.category)).toContain("ui.input");
    // The nested cause arrived as its own exceptions, the failed query among them.
    expect(events[0].exception!.values.length).toBeGreaterThanOrEqual(4);
  });

  it("holds none of them anywhere in what would have been sent", () => {
    for (const [name, value] of Object.entries(SECRETS)) {
      expect(envelopes, name).not.toContain(value);
    }
  });

  it("keeps the method, the path, host and user-agent from the request, and nothing else", () => {
    for (const event of events) {
      expect(event.request).toEqual({
        method: "POST",
        url: "/api/calendar/[Filtered]",
        headers: { host: new URL(origin).host, "user-agent": "made-up-agent" },
      });
      expect(event.user).toBeUndefined();
    }
    expect(events[0].contexts!.nextjs.request_path).toBe("/api/calendar/[Filtered]");
    expect(events[0].contexts!.nextjs.router_path).toBe("/api/calendar/[feed]");
    expect(events[0].transaction).toBe("POST /api/calendar/[feed]");
    expect(events[2].transaction).toBe("POST /api/calendar/[Filtered]");
  });

  it("keeps the SQL, the stack and the rest of each breadcrumb", () => {
    const values = events[1].exception!.values;
    const failed = values.find((value) => value.value.startsWith("Failed query:"))!;
    expect(failed.value).toBe(`Failed query: ${SQL}\nparams: [Filtered]`);
    expect(failed.stacktrace!.frames.length).toBeGreaterThan(0);
    expect(values.map((value) => value.value)).toContain(
      'duplicate key value violates unique constraint "user_email_unique"',
    );
    expect((events[0].extra!.failure as { query: string }).query).toBe(SQL);
    expect(events[0].contexts!.failed.said).toContain(SQL);

    const crumbs = events[0].breadcrumbs!;
    const [logged, printed] = crumbs.filter((crumb) => crumb.category === "console");
    expect(logged.message).toBe(
      `[cache] get failed; answering as a miss Error: Failed query: ${SQL}\nparams: [Filtered]`,
    );
    expect(printed.message).toContain("Could not add the title.");
    expect(printed.message).toContain(SQL);
    expect(crumbs.find((crumb) => crumb.category === "http")!.data).toMatchObject({
      url: `${origin}/api/calendar/[Filtered]`,
      status_code: 200,
    });
    expect(crumbs.find((crumb) => crumb.category === "navigation")!.data).toEqual({
      from: "/search",
      to: "/api/last-watched/[Filtered]",
    });
  });
});

describe("what a report keeps", () => {
  it("is sent under the reference id the reader sees, with the digest and our own tags", async () => {
    const error = failedQuery([SECRETS.sessionToken]);
    const reference = referenceFor(error, {
      digest: "1234567890",
      surface: "nightly-sweep",
      cache_handler: "get",
      tmdbId: "550",
    });
    Sentry.captureMessage("Nightly sweep: 3 of 4 refreshed, 1 skipped", {
      level: "warning",
      tags: { surface: "nightly-sweep" },
    });
    await Sentry.flush(2000);

    const all = sentItems("event");
    expect(reference).toMatch(/^[0-9a-f]{32}$/);
    const event = all.find((one) => one.event_id === reference)!;
    const message = all.find((one) => one.message !== undefined)!;
    expect(event.tags).toMatchObject({
      digest: "1234567890",
      surface: "nightly-sweep",
      cache_handler: "get",
      tmdbId: "550",
    });
    expect(event.exception!.values.at(-1)!.value).toContain(SQL);
    expect(event.exception!.values.at(-1)!.stacktrace!.frames.length).toBeGreaterThan(0);
    expect(message.message).toBe("Nightly sweep: 3 of 4 refreshed, 1 skipped");
    expect(wire()).not.toContain(SECRETS.sessionToken);
  });
});

/*
 * The SDK finds an error's frames by reading `error.stack`, and its message is at the head of
 * that: a line of it holding `at ` reads as a frame, and the file it names used to be opened.
 */
describe("a message that reads as a stack frame", () => {
  const FILE_TEXT = made("line-of-a-server-file");
  const folder = mkdtempSync(join(tmpdir(), "sentry-filter-"));
  const file = join(folder, "stand-in.txt");

  beforeAll(() => writeFileSync(file, `${FILE_TEXT}-1\n${FILE_TEXT}-2\n${FILE_TEXT}-3\n`));
  afterAll(() => rmSync(folder, { recursive: true }));

  type Frame = { filename?: string };
  const OWN_FRAME = "sentry-filter.test";

  async function reported(error: unknown) {
    const id = Sentry.captureException(error);
    await Sentry.flush(2000);
    return sentItems("event").find((event) => event.event_id === id)!;
  }

  const files = (exception: { stacktrace?: { frames: unknown[] } }) =>
    (exception.stacktrace?.frames ?? []).map((frame) => (frame as Frame).filename ?? "");

  const VALUES = [
    ["a name with `at ` inside a word", "Great Favourites", "Favourites"],
    ["another", "Cat on a Tin Roof", "Tin Roof"],
    ["a server file", `at ${file}:2:1`, file],
    ["a server file, laid out as a frame is", `a\n    at made.up (${file}:2:1)`, file],
    ["more of them than the SDK keeps frames", `\n    at ${file}:2:1`.repeat(80), file],
  ] as const;

  const own = (error: Error) => error;
  const deep = (error: Error) =>
    new Error("The page failed.", { cause: new Error("The list failed.", { cause: error }) });
  const grouped = (error: Error) => new AggregateError([error], "Several failed.");

  it.each(
    VALUES.flatMap(([name, value, trace]) => [
      [name, "on the error itself", value, trace, own] as const,
      [name, "on a nested cause", value, trace, deep] as const,
      [name, "on one of several errors", value, trace, grouped] as const,
    ]),
  )("%s, %s: no frame comes from it", async (_name, _where, value, trace, wrap) => {
    const event = await reported(
      wrap(new Error(`Failed query: insert into "list" values ($1, $2)\nparams: u1,${value}`)),
    );

    expect(wire()).not.toContain(trace);
    expect(wire()).not.toContain(FILE_TEXT);
    const values = event.exception!.values;
    expect(values.map((exception) => exception.value)).toContain(
      'Failed query: insert into "list" values ($1, $2)\nparams: [Filtered]',
    );
    // Every error in the chain was made in this file, and still says so.
    for (const exception of values) {
      expect(files(exception).at(-1), exception.value).toContain(OWN_FRAME);
    }
  });

  it("keeps no frame when the message is not the one the stack was made with", async () => {
    const error = new Error("got Great Favourites");
    // The stack is written when it is first read.
    expect(error.stack).toContain("Favourites");
    error.message = "Rewritten since.";
    const event = await reported(error);

    expect(wire()).not.toContain("Favourites");
    expect(event.exception!.values[0]).toMatchObject({ value: "Rewritten since." });
    expect(event.exception!.values[0].stacktrace).toBeUndefined();
  });

  /** `error` with its message replaced, its stack still holding the old one when it was `read`. */
  const saying = (message: unknown, error = new Error()) => Object.assign(error, { message });
  const read = (text: string) => {
    const error = new Error(text);
    void error.stack;
    return error;
  };

  it.each([
    ["a number", () => saying(500)],
    ["an object", () => saying({ said: SECRETS.listName, params: [SECRETS.nested] })],
    ["an array", () => saying([SECRETS.listName])],
    ["an object whose getter throws", () => saying({
      get said(): string {
        throw new Error(SECRETS.nested);
      },
    })],
    ["a number, and no stack", () => Object.assign(saying(500), { stack: undefined })],
    ["null, over text", () => saying(null, read(`got at ${SECRETS.listName}:1:1`))],
    ["emptied, over text", () => saying("", read(`got at ${SECRETS.listName}:1:1`))],
  ])("sends an error once, without its frames, when its message is %s", async (_name, make) => {
    const wrapped = new Error("The page failed.", { cause: make() });
    const ids = [Sentry.captureException(make()), Sentry.captureException(wrapped)];
    await Sentry.flush(2000);

    const all = sentItems("event");
    expect(all.map((event) => event.event_id)).toEqual(ids);
    const [alone, chain] = all.map((event) => event.exception!.values);
    expect(alone).toEqual([expect.objectContaining({ type: "Error", value: "[Filtered]" })]);
    expect(alone[0].stacktrace).toBeUndefined();
    expect(chain[0].stacktrace).toBeUndefined();
    // The error round it is an ordinary one, and keeps its own.
    expect(chain[1].value).toBe("The page failed.");
    expect(files(chain[1]).at(-1)).toContain(OWN_FRAME);
    for (const name of ["listName", "nested"] as const) {
      expect(wire(), name).not.toContain(SECRETS[name]);
    }
  });

  it.each([
    ["no message", () => new Error()],
    ["the host the SDK adds to a dropped request", () => {
      const error = new TypeError("Failed to fetch");
      void error.stack;
      error.message += " (mediasafe.example)";
      return error;
    }],
    ["something thrown that is no error", () => ({ code: 1 })],
    ["a rewritten name", () => Object.assign(new Error("at sea"), { name: "Renamed" })],
  ])("keeps the frames with %s", async (_name, make) => {
    const event = await reported(make());
    expect(files(event.exception!.values.at(-1)!).at(-1)).toContain(OWN_FRAME);
  });

  it("keeps the debug id that a source map is found by", async () => {
    const debugId = "00000000-0000-4000-8000-000000000696";
    const ids = { [new Error("a bundle's own stack").stack!]: debugId };
    Object.assign(globalThis, { _sentryDebugIds: ids });
    try {
      const event = await reported(new Error("got Great Favourites"));
      expect((event as { debug_meta?: { images: unknown[] } }).debug_meta!.images).toEqual([
        expect.objectContaining({ debug_id: debugId }),
      ]);
    } finally {
      Reflect.deleteProperty(globalThis, "_sentryDebugIds");
    }
  });

  it("opens none of the server's files for the lines round a frame", async () => {
    expect(Sentry.getClient()!.getIntegrationByName("ContextLines")).toBeUndefined();
    const event = await reported(new Error("in this file"));
    expect(JSON.stringify(event.exception)).not.toContain("context_line");
  });

  /** The integration over a stack written out here, and one frame for each `at` line. */
  function framesKept(stack: string, message: string) {
    const parse = (text: string) =>
      [...text.matchAll(/^ {4}at (.*)$/gm)].map(([, filename]) => ({ filename }));
    const options = { stackParser: parse };
    let preprocess: (event: unknown) => void = () => {};
    const on = (_hook: string, run: typeof preprocess) => void (preprocess = run);
    sentryFilter
      .integrations([])
      .find(({ name }) => name === "DropFramesFromMessages")!
      .setup!({ getOptions: () => options, on } as never);

    const exception = { value: message, stacktrace: { frames: options.stackParser(stack) } };
    preprocess({ exception: { values: [exception] } });
    return (exception.stacktrace?.frames ?? []).map(({ filename }) => filename);
  }

  it.each([
    ["as V8 writes one", "Error: got\n    at x:1:1\n    at a.js:1:2", "got\n    at x:1:1", ["a.js:1:2"]],
    ["with no message", "Error\n    at a.js:1:2", "", ["a.js:1:2"]],
    ["with none, as the browser SDK says it", "Error\n    at a.js:1:2", "No error message", ["a.js:1:2"]],
    ["the SDK's own, for what is no error", "Error: Sentry syntheticException\n    at a.js:1:2", "Object captured as exception", ["a.js:1:2"]],
    ["with more in it than the message", "Error: got\n    at x:1:1 y\nz\n    at a.js:1:2", "z", []],
    ["with the message cut short since", "Error: got\nmore\n    at x:1:1\n    at a.js:1:2", "got", []],
    ["with the message only further down", "Error: old\nkey: z\n    at x:1:1\n    at a.js:1:2", "z", []],
    ["with a message said to be empty", "Error: got\n    at x:1:1\n    at a.js:1:2", "", []],
  ])("a stack %s", (_name, stack, message, kept) => {
    expect(framesKept(stack, message)).toEqual(kept);
  });

  it("leaves the frames alone in a browser whose stacks hold no message", () => {
    const { prepareStackTrace } = Error;
    Error.prepareStackTrace = () => "load@https://mediasafe.example/a.js:1:2";
    try {
      expect(framesKept("    at a.js:1:2", "got Great Favourites")).toEqual(["a.js:1:2"]);
    } finally {
      Error.prepareStackTrace = prepareStackTrace;
    }
  });
});

describe("tracing", () => {
  const traced = (sampled: "0" | "1") =>
    Sentry.continueTrace(
      { sentryTrace: `${"a".repeat(32)}-${"b".repeat(16)}-${sampled}`, baggage: undefined },
      () =>
        Sentry.startSpan({ name: `GET /api/calendar/${SECRETS.feed}` }, async () => {
          Sentry.captureException(new Error("during a span"));
        }),
    );

  it("sends no transaction, even when a caller's headers ask for one", async () => {
    await traced("1");
    await Sentry.flush(2000);

    expect(sentItems("event")).toHaveLength(1);
    expect(sentItems("transaction")).toEqual([]);
    expect(wire()).not.toContain(SECRETS.feed);
  });

  it("masks the secret link in an envelope's trace header", async () => {
    // The header is written from the caller's `baggage` when a request carries one.
    const trace = "a".repeat(32);
    const transaction = encodeURIComponent(`GET /api/calendar/${SECRETS.feed}`);
    Sentry.continueTrace(
      {
        sentryTrace: `${trace}-${"b".repeat(16)}-0`,
        baggage: `sentry-trace_id=${trace},sentry-transaction=${transaction}`,
      },
      () => Sentry.captureException(new Error("in a continued trace")),
    );
    await Sentry.flush(2000);

    type Envelope = [{ trace?: { transaction?: string } }, Array<[{ type: string }]>];
    const [header] = (sent as Envelope[]).find(([, items]) => items[0][0].type === "event")!;
    expect(header.trace!.transaction).toBe("GET /api/calendar/[Filtered]");
    expect(wire()).not.toContain(SECRETS.feed);
  });
});

describe("the SDK's report of its own failure, which skips beforeSend", () => {
  it("is filtered too", async () => {
    const isolation = Sentry.getIsolationScope();
    isolation.setTransactionName(`GET /api/calendar/${SECRETS.feed}`);
    isolation.setExtra("failure", String(failedQuery([SECRETS.email])));
    let threw = false;
    isolation.addEventProcessor((event) => {
      if (threw) return event;
      threw = true;
      throw new Error(`Failed query: ${SQL}\nparams: ${SECRETS.sessionToken}`);
    });

    Sentry.captureException(new Error("the report that is lost"));
    await Sentry.flush(2000);

    const [event, ...others] = sentItems("event");
    expect(others).toEqual([]);
    // The SDK's own report, holding what the scope planted.
    expect(JSON.stringify(event.exception)).toContain('"type":"internal"');
    expect(event.extra!.failure).toContain(SQL);
    expect(event.transaction).toBe("GET /api/calendar/[Filtered]");
    for (const name of ["feed", "email", "sessionToken"] as const) {
      expect(wire(), name).not.toContain(SECRETS[name]);
    }
  });

  it("is left with its id alone when the filter throws on it", async () => {
    const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
    const isolation = Sentry.getIsolationScope();
    // Not a string, so cutting the transaction's query throws.
    isolation.setTransactionName(404 as unknown as string);
    isolation.setExtra("failure", SECRETS.email);
    let threw = false;
    isolation.addEventProcessor((event) => {
      if (threw) return event;
      threw = true;
      throw new Error(SECRETS.sessionToken);
    });

    Sentry.captureException(new Error("the report that is lost"));
    await Sentry.flush(2000);

    const [event, ...others] = sentItems("event");
    expect(others).toEqual([]);
    // `sdk` is added afterwards, by the SDK: its own name and version.
    expect(Object.keys(event).sort()).toEqual(["event_id", "sdk"]);
    expect(console_.mock.calls).toEqual([["[sentry] the privacy filter failed, so a report was dropped"]]);
    for (const name of ["email", "sessionToken"] as const) {
      expect(wire(), name).not.toContain(SECRETS[name]);
    }
  });
});

describe("a filter that throws", () => {
  const LINE = "[sentry] the privacy filter failed, so a report was dropped";

  it("sends nothing and says so in one line with nothing from the event", async () => {
    const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
    let planted = 0;
    Sentry.withScope((scope) => {
      scope.addEventProcessor((event) => {
        planted++;
        event.request = {
          get headers(): Record<string, string> {
            throw new Error(SECRETS.cookie);
          },
        };
        return event;
      });
      Sentry.captureException(new Error(SECRETS.email));
    });
    await Sentry.flush(2000);

    expect(planted).toBe(1);
    expect(sentItems("event")).toEqual([]);
    expect(wire()).not.toContain(SECRETS.email);
    expect(console_.mock.calls).toEqual([[LINE]]);
  });

  it("does the same when it can't read an error's frames again, and the caller hears nothing", async () => {
    const console_ = vi.spyOn(console, "error").mockImplementation(() => {});
    // `captureEvent`, as the browser SDK reports an uncaught error: a throw in the hook that
    // reads the frames comes back out of it.
    const id = Sentry.captureEvent({
      message: SECRETS.email,
      exception: {
        values: [
          {
            stacktrace: {
              get frames(): never {
                throw new Error(SECRETS.cookie);
              },
            },
          },
        ],
      },
    });
    const next = Sentry.captureException(new Error("the next report"));
    await Sentry.flush(2000);

    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(sentItems("event").map((event) => event.event_id)).toEqual([next]);
    expect(wire()).not.toContain(SECRETS.email);
    expect(console_.mock.calls).toEqual([[LINE]]);
  });

  it("drops a breadcrumb it cannot filter, without a breadcrumb of its own line", async () => {
    printed.length = 0;
    Sentry.addBreadcrumb({
      category: "fetch",
      data: {
        get url(): string {
          throw new Error(SECRETS.cookie);
        },
      },
    });
    Sentry.captureException(new Error("after the breadcrumb"));
    await Sentry.flush(2000);

    expect(printed).toEqual([[LINE]]);
    expect(sentItems("event")[0].breadcrumbs ?? []).toEqual([]);
  });
});

describe("each spelling a private value comes in", () => {
  const send = (message: string) => sentryFilter.beforeSend({ type: undefined, message })!.message;
  const value = made("value");

  it.each([
    ["a failed query", `Failed query: ${SQL}\nparams: ${value},2`, `Failed query: ${SQL}\nparams: [Filtered]`],
    ["one on a single line", `Failed query: ${SQL} params: ${value}`, `Failed query: ${SQL} params: [Filtered]`],
    ["the values on their own line", `${SQL}\nparams: ${value}`, `${SQL}\nparams: [Filtered]`],
    ["printed as an object", `{ query: 'q', params: [ '${value}' ] }`, "{ query: 'q', params: [Filtered]"],
    ["printed as JSON", `{"params":["${value}"]}`, `{"params": [Filtered]`],
    ["detail, as Node prints it", `{ code: '23505', detail: '${value}' }`, "{ code: '23505', detail: [Filtered]"],
    ["where, as Node prints it", `{ where: "$1 = '${value}'" }`, "{ where: [Filtered]"],
    ["a duplicate key", `Key (lower(email))=(${value}) already exists.`, "Key [Filtered]"],
    ["a refused row", `Failing row contains (1, ${value}).`, "Failing row contains [Filtered]"],
    ["an echoed value", `invalid input syntax for type uuid: "a "${value}"`, 'invalid input syntax for type uuid: "[Filtered]"'],
    ["one cut short", `invalid input syntax for type json: "${value}`, 'invalid input syntax for type json: "[Filtered]"'],
    ["out of range", `value "${value}" is out of range for type integer`, 'value "[Filtered]" is out of range for type integer'],
    ["out of range, unnamed", `"${value}" is out of range for type double precision`, '"[Filtered]" is out of range for type double precision'],
    ["a time zone", `time zone "${value}" not recognized`, 'time zone "[Filtered]" not recognized'],
    ["a refused name", `got "${value}".`, 'got "[Filtered]".'],
    ["a secret link in a sentence", `GET /api/calendar/${value}.ics answered 500`, "GET /api/calendar/[Filtered] answered 500"],
    ["a query string in a sentence", `GET https://x.example/search?q=${value} answered 500`, "GET https://x.example/search answered 500"],
  ])("%s", (_name, message, kept) => {
    expect(send(message)).toBe(kept);
  });

  it("drops the named properties wherever they sit, and keeps the SQL", () => {
    const event = sentryFilter.beforeSend({
      type: undefined,
      extra: {
        list: [{ query: SQL, params: [value], parameters: [value], where: value, detail: value }],
        arguments: [value],
      },
      contexts: { failed: { cookie: value, cookies: value, authorization: value, headers: { a: value } } },
      exception: {
        values: [
          {
            stacktrace: {
              frames: [{ vars: { token: value }, filename: "/app/chunk.js" }],
            },
          },
        ],
      },
    })!;

    expect(event.extra).toEqual({ list: [{ query: SQL }] });
    expect(event.contexts).toEqual({ failed: {} });
    expect(event.exception!.values![0].stacktrace!.frames).toEqual([{ filename: "/app/chunk.js" }]);
  });

  it("cuts a path field at its query, whatever the query holds", () => {
    const event = sentryFilter.beforeSend({
      type: undefined,
      transaction: `GET /search?q=a "${value}`,
      contexts: { nextjs: { request_path: `/search?q=a "${value}` } },
    })!;

    expect(event.transaction).toBe("GET /search");
    expect(event.contexts!.nextjs!.request_path).toBe("/search");
    const crumb = sentryFilter.beforeBreadcrumb({ data: { url: `/search?q=a "${value}` } })!;
    expect(crumb.data).toEqual({ url: "/search" });
  });

  it("keeps a breadcrumb's named data alone", () => {
    const crumb = sentryFilter.beforeBreadcrumb({
      category: "console",
      data: { logger: "console", arguments: [value], other: value },
    })!;

    expect(crumb.data).toEqual({ logger: "console" });
  });
});

describe("what a DOM breadcrumb and a browser report carry", () => {
  const crumb = (message: string) => sentryFilter.beforeBreadcrumb({ category: "ui.click", message })!;

  it("drops the labels that name a reader's titles and lists", () => {
    expect(crumb(`div.rail > button.btn[aria-label="Remove ${SECRETS.listName} from your library"]`).message).toBe(
      "div.rail > button.btn[Filtered]",
    );
    // A quote inside the name, and a second labelled ancestor.
    const two = crumb(
      `li[title="a "] ${SECRETS.listName}"] > img.poster[alt="${SECRETS.listName}"]`,
    ).message!;
    expect(two).not.toContain(SECRETS.listName);
    // Cut off before its closing bracket.
    expect(crumb(`a[name="${SECRETS.listName}`).message).toBe("a[Filtered]");
  });

  it("keeps the path alone from a browser's request, without the referrer", () => {
    const event = sentryFilter.beforeSend({
      type: undefined,
      request: {
        url: `https://mediasafe.example/api/calendar/${SECRETS.feed}?q=${SECRETS.query}#x`,
        headers: { "User-Agent": "made-up-agent", Referer: SECRETS.referer },
        query_string: SECRETS.query,
        cookies: { session: SECRETS.cookie },
        data: SECRETS.body,
      },
      user: { ip_address: "192.0.2.1" },
      extra: { arguments: [SECRETS.body] },
    })!;

    expect(event.request).toEqual({
      url: "/api/calendar/[Filtered]",
      headers: { "User-Agent": "made-up-agent" },
    });
    expect(event.user).toBeUndefined();
    expect(event.extra).toEqual({});
  });

  it.each([
    ["", ""],
    ["   ", "   "],
    ["<> ****", "<> ****"],
    ["/api/calendar/", "/api/calendar/"],
  ])("leaves %j as it is", (message, kept) => {
    expect(sentryFilter.beforeSend({ type: undefined, message })!.message).toBe(kept);
  });

});

describe("an absurdly long string", () => {
  const LENGTH = 2_000_000;
  const run = (text: string) => text.repeat(Math.ceil(LENGTH / text.length));
  const long = run(`${SECRETS.sessionToken} `);

  /** `text` in each place a string can stand, once it has been filtered. */
  const everywhere = (text: string) => ({
    message: sentryFilter.beforeSend({ type: undefined, message: text })!.message!,
    path: sentryFilter.beforeSend({ type: undefined, request: { url: text } })!.request!.url!,
    breadcrumb: sentryFilter.beforeBreadcrumb({ category: "console", message: text })!.message!,
    click: sentryFilter.beforeBreadcrumb({ category: "ui.click", message: text })!.message!,
    url: String(sentryFilter.beforeBreadcrumb({ data: { url: text } })!.data!.url),
  });

  // Quadratic at this length is many times the test's own time limit.
  it.each([
    ["Failed query:"],
    ["Failed query: params"],
    ["params: "],
    ["\nparams"],
    ["detail: "],
    ["Key ("],
    ["Key (a)="],
    ["Failing row contains "],
    [': "'],
    ['got "'],
    ['"'],
    ["api/calendar/"],
    ["/"],
    ["?"],
    ['[aria-label="'],
    ["\n    at "],
    [" "],
  ])("a run of %j is filtered without stalling", (marker) => {
    for (const kept of Object.values(everywhere(run(marker)))) {
      expect(kept.length).toBeLessThan(20_000);
    }
  });

  it.each([
    ["a value whose last quote is cut away", `got "a" ${long}".`, 'got "[Filtered]"'],
    ["one named only after it", `"${long}" is out of range for type integer`, '"[Filtered]"'],
    ["one with a quote in it, named only after it", `"a" ${long}" is out of range`, '"[Filtered]"'],
    ["a failed query's values", `Failed query: ${SQL}\nparams: ${long}`, `Failed query: ${SQL}\nparams: [Filtered]`],
    ["a secret link", `GET /api/calendar/${run(SECRETS.feed)}`, "GET /api/calendar/[Filtered]"],
    ["a query string", `GET /search?q=${run(SECRETS.query)}`, "GET /search"],
    ["a duplicate key", `Key (email)=(${long}) already exists.`, "Key [Filtered]"],
  ])("cutting leaves nothing of %s", (_name, text, kept) => {
    const event = sentryFilter.beforeSend({ type: undefined, message: text })!;
    expect(event.message).toBe(kept);
    const crumb = sentryFilter.beforeBreadcrumb({ category: "console", message: text })!;
    expect(crumb.message).toBe(kept);
  });

  it("cutting leaves nothing of a label whose last quote is cut away", () => {
    const message = `li[title="a "] ${long}"] > a`;
    const crumb = sentryFilter.beforeBreadcrumb({ category: "ui.click", message })!;
    expect(crumb.message).toBe("li[Filtered]");
  });

  it("cutting leaves nothing of a secret link the cut falls in", () => {
    const start = `${"x".repeat(8192 - "/api/calendar/".length - 6)} /api/calendar/`;
    const { message } = sentryFilter.beforeSend({
      type: undefined,
      message: `${start}${SECRETS.feed}`,
    })!;
    expect(message).toBe(`${start}[Filtered]`);
  });
});

describe("the three configs", () => {
  beforeAll(async () => {
    await import("@/sentry.server.config");
    await import("@/sentry.edge.config");
    await import("@/instrumentation-client");
  });

  it("each use the filter's hooks", () => {
    expect(inits).toHaveLength(3);
    for (const options of inits) {
      expect(options.beforeSend).toBe(sentryFilter.beforeSend);
      expect(options.beforeBreadcrumb).toBe(sentryFilter.beforeBreadcrumb);
      expect(options.beforeSendTransaction).toBe(sentryFilter.beforeSendTransaction);
      expect(options.integrations).toBe(sentryFilter.integrations);
      expect(options.tracesSampleRate).toBe(0);
    }
  });
});
