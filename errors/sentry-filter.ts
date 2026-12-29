import type { Breadcrumb, ErrorEvent, init } from "@sentry/nextjs";

/**
 * Everything sent to Sentry passes through here first (issue #696), so nothing private
 * about a reader leaves: the session cookie, the sweep's secret, a secret link's token, a
 * failed query's values.
 *
 * `sendDefaultPii: false` does not do this. With it, the SDK (10.70.0) still copies every
 * request header and cookie onto an event, and an error's whole message.
 *
 * The three configs spread `sentryFilter` into `Sentry.init`. It runs in the browser too,
 * so it imports types only.
 */

const MASK = "[Filtered]";

/** The SDK's integration, taken from `init`'s options: the package exports no name for it. */
type Integration = Extract<
  NonNullable<NonNullable<Parameters<typeof init>[0]>["integrations"]>,
  unknown[]
>[number];

/** The one line a failure of the filter prints. It holds nothing from the report. */
const DROPPED_LINE = "[sentry] the privacy filter failed, so a report was dropped";

/** What an event or a breadcrumb may keep of a request's headers. */
const KEPT_HEADERS = new Set(["host", "user-agent"]);

/**
 * What a breadcrumb's `data` may keep. `arguments` is not among them: a console
 * breadcrumb's holds the logged objects themselves, a failed query's values included.
 */
const KEPT_BREADCRUMB_DATA = new Set([
  "url",
  "from",
  "to",
  "method",
  "http.method",
  "status_code",
  "logger",
  "ui.component_name",
]);

/**
 * Properties removed wherever they sit: a failed query's values and Postgres's own account
 * of them, request parts, and the arguments and local variables the SDK can attach.
 */
const DROPPED_KEYS = new Set([
  "params",
  "parameters",
  "detail",
  "where",
  "arguments",
  "vars",
  "cookie",
  "cookies",
  "authorization",
  "headers",
  "query_string",
]);

/** A stack frame's lines of source: our own code, and rewriting it would only garble it. */
const SOURCE_KEYS = new Set(["pre_context", "context_line", "post_context"]);

/**
 * What is cut out of any string. Each keeps what comes before the private part.
 */
const RULES: ReadonlyArray<readonly [RegExp, string]> = [
  // A failed query's values. Drizzle writes `Failed query: <sql>\nparams: <values>`, and
  // the values can hold anything, so everything after the marker goes. The other two
  // spellings are the same list printed as an object or as JSON.
  [/(\bFailed query:[\s\S]*?\bparams:|\nparams:|\bparams["']?\s*:(?=\s*\[))[\s\S]*/, `$1 ${MASK}`],
  // Postgres's `detail` and `where`, as Node prints an error, and as they read on their own.
  [/(\b(?:detail|where)["']?\s*:\s*)(?=["'`])[\s\S]*/, `$1${MASK}`],
  [/\bKey \([^\n]{0,500}?\)=\([\s\S]*/, `Key ${MASK}`],
  [/\bFailing row contains \([\s\S]*/, `Failing row contains ${MASK}`],
  // A message that quotes the value it refused: `invalid input syntax for type uuid: "x"`,
  // `value "x" is out of range`, `time zone "x" not recognized`, and the data layer's own
  // `…; got "x"`.
  [/((?::|\bvalue|\btime zone|\bgot) )"(?:[\s\S]*"|[\s\S]*)/g, `$1"${MASK}"`],
  [/^"[\s\S]*"(?= is out of range)/, `"${MASK}"`],
  // The secret segment of the two links that answer without a session. The route's own
  // name, `[feed]` or `[token]`, stays.
  [/(\bapi\/(?:calendar|last-watched)\/+)(?!\[(?:feed|token)\])[^/?#\s"'`<>]+/gi, `$1${MASK}`],
  // Any query string on a path or a URL. The segment before `?` may not hold a `/`, which
  // keeps a long run of slashes from being rescanned from each one.
  [/(\/[^\s"'`?<>/]*)\?[^\s"'`<>]*/g, "$1"],
];

function scrubText(text: string): string {
  return RULES.reduce((result, [pattern, kept]) => result.replace(pattern, kept), text);
}

/** `text`, cut back to the path: for the fields that hold a URL or a path and nothing else. */
function pathOf(url: string): string {
  const path = url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "").replace(/[?#][\s\S]*/, "");
  return scrubText(path || "/");
}

/** `url` without its query string and fragment, anything before them kept. */
function withoutQuery(url: string): string {
  return scrubText(url.replace(/[?#][\s\S]*/, ""));
}

function scrub<T>(value: T, depth = 0): T {
  if (typeof value === "string") return scrubText(value) as T;
  if (typeof value !== "object" || value === null) return value;
  // The SDK has already cut `extra` and `contexts` far shallower than this.
  if (depth > 20) return MASK as T;
  if (Array.isArray(value)) return value.map((item) => scrub(item, depth + 1)) as T;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !DROPPED_KEYS.has(key))
      .map(([key, item]) => [key, SOURCE_KEYS.has(key) ? item : scrub(item, depth + 1)]),
  ) as T;
}

/** The method, the path, `host` and `user-agent`. Anything not named here is not sent. */
function keptRequest(request: NonNullable<ErrorEvent["request"]>): ErrorEvent["request"] {
  const headers = Object.entries(request.headers ?? {})
    .filter(([name]) => KEPT_HEADERS.has(name.toLowerCase()))
    .map(([name, value]) => [name, scrubText(value)]);

  return {
    ...(request.method && { method: request.method }),
    ...(request.url && { url: pathOf(request.url) }),
    headers: Object.fromEntries(headers),
  };
}

function keptBreadcrumb({ data, message, ...rest }: Breadcrumb): Breadcrumb {
  const kept: Breadcrumb = scrub(rest);

  if (message !== undefined) {
    // A click's breadcrumb names the element by its labels, and those name the reader's
    // titles and lists. A name may hold a quote, so it goes up to the last `"]`.
    const unlabelled = rest.category?.startsWith("ui.")
      ? message.replace(/\[(?:aria-label|name|title|alt)="(?:[\s\S]*"\]|[\s\S]*)/, MASK)
      : message;
    kept.message = scrubText(unlabelled);
  }

  if (data) {
    kept.data = Object.fromEntries(
      Object.entries(data)
        .filter(([key]) => KEPT_BREADCRUMB_DATA.has(key))
        .map(([key, value]) => [
          key,
          (key === "url" || key === "from" || key === "to") && typeof value === "string"
            ? withoutQuery(value)
            : scrub(value),
        ]),
    );
  }

  return kept;
}

function filtered(event: ErrorEvent): ErrorEvent {
  const { request, breadcrumbs, sdkProcessingMetadata, ...rest } = event;
  const kept: ErrorEvent = scrub(rest);

  // Dropped whole: the app sets no user, so anything there is the SDK's guess.
  delete kept.user;

  if (request) kept.request = keptRequest(request);
  if (breadcrumbs) kept.breadcrumbs = breadcrumbs.map(keptBreadcrumb);
  // These two hold a path and nothing else, so their query goes whole, whatever it holds.
  // Cut from the event as it came: the rules for any string stop at a space or a quote.
  if (event.transaction !== undefined) kept.transaction = withoutQuery(event.transaction);
  const path = event.contexts?.nextjs?.request_path;
  if (typeof path === "string") kept.contexts!.nextjs!.request_path = pathOf(path);

  // Not part of the event, but the envelope's `trace` header is written from it, and it
  // names the transaction.
  const trace = sdkProcessingMetadata?.dynamicSamplingContext;
  if (trace) {
    kept.sdkProcessingMetadata = {
      dynamicSamplingContext: {
        ...scrub(trace),
        ...(trace.transaction !== undefined && { transaction: withoutQuery(trace.transaction) }),
      },
    };
  }

  return kept;
}

/** Set while the line below is printed, so that it does not become a breadcrumb itself. */
let printing = false;

/** Run `filter`; if it throws, drop what it was filtering and say so. */
function orDrop<T>(filter: () => T): T | null {
  try {
    return filter();
  } catch {
    printing = true;
    try {
      console.error(DROPPED_LINE);
    } finally {
      printing = false;
    }
    return null;
  }
}

/**
 * When something in its own pipeline throws, the SDK reports that failure without calling
 * `beforeSend`, and the report carries the scope's transaction name, `extra` and
 * `contexts`. `beforeSendEvent` is the hook it does pass, so such a report is filtered
 * there, in place.
 */
const filterSdkOwnReports: Integration = {
  name: "FilterSdkOwnReports",
  setup(client) {
    client.on("beforeSendEvent", (event, hint) => {
      if ((hint?.data as { __sentry__?: boolean } | undefined)?.__sentry__ !== true) return;
      const kept = orDrop(() => filtered(event as ErrorEvent));
      // The event object itself is what is sent, so it is emptied rather than replaced. If
      // the filter threw, the id is all that is left in it.
      for (const key of Object.keys(event)) {
        if (key !== "event_id") delete event[key as keyof typeof event];
      }
      Object.assign(event, kept);
    });
  },
};

export const sentryFilter = {
  /** Added to the SDK's default integrations, not in place of them. */
  integrations: [filterSdkOwnReports],

  beforeSend: (event: ErrorEvent): ErrorEvent | null => orDrop(() => filtered(event)),

  beforeBreadcrumb: (breadcrumb: Breadcrumb): Breadcrumb | null =>
    printing ? null : orDrop(() => keptBreadcrumb(breadcrumb)),

  /**
   * Tracing is off, and `tracesSampleRate: 0` does not hold it off alone: a request
   * carrying a sampled `sentry-trace` header is traced anyway, and its transaction holds
   * what an error's event does.
   */
  beforeSendTransaction: (): null => null,
};
