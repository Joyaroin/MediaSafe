/**
 * What `/api/auth` takes: the requests the app and Google make, and no others. The route
 * (`app/api/auth/[...all]/route.ts`) asks this before it hands anything on to Better Auth.
 *
 * A new `authClient` call needs its row here, with every field it sends, or it is answered
 * 404 or 400.
 */

type Body = Record<string, unknown>;

/** Each is a page being opened: see `answerFor`. */
const GETS = new Set([
  // Google's redirect back.
  "/api/auth/callback/google",
]);

/** Each POST, and whether its JSON is what the app sends. */
const POSTS = new Map<string, (body: Body) => boolean>([
  // `sign-in-surface.tsx`. Better Auth's client adds no field of its own.
  [
    "/api/auth/sign-in/social",
    (body) =>
      isExactly(body, { provider: "google", callbackURL: "/", errorCallbackURL: "/sign-in" }),
  ],
  // `sign-out-button.tsx` and `sign-out-other-devices-button.tsx`. The client sends `{}`.
  ["/api/auth/sign-out", (body) => isExactly(body, {})],
  ["/api/auth/revoke-other-sessions", (body) => isExactly(body, {})],
  // `display-name-control.tsx` sends `name`, `timezone-control.tsx` sends `timezone`.
  [
    "/api/auth/update-user",
    (body) => {
      const fields = Object.entries(body);
      return (
        fields.length > 0 &&
        fields.every(
          ([field, value]) =>
            (field === "name" || field === "timezone") && typeof value === "string",
        )
      );
    },
  ],
]);

const JSON_TYPE = /^application\/json\s*(;\s*charset=[^;]*)?$/i;

/**
 * In bytes, which a name in another script has more of than letters. Far past anything the
 * app sends all the same.
 */
const LONGEST_BODY = 4096;

/**
 * `"yes"` to hand the request on, or the status to refuse it with. `appURL` is
 * `BETTER_AUTH_URL`: a POST is taken from its origin alone, and none without it. The
 * request's body is read from a copy, so it is handed on unread.
 */
export async function answerFor(
  request: Request,
  appURL: string | undefined,
): Promise<"yes" | 400 | 403 | 404> {
  const { pathname } = new URL(request.url);

  if (request.method === "GET") {
    // A browser says `document` when it is opening a page. Without the header it is let through.
    const dest = request.headers.get("sec-fetch-dest");
    return GETS.has(pathname) && (dest === null || dest === "document") ? "yes" : 404;
  }

  const carries = request.method === "POST" ? POSTS.get(pathname) : undefined;
  if (!carries) return 404;

  const origin = originOf(appURL);
  if (origin === null || request.headers.get("origin") !== origin) return 403;
  if (!JSON_TYPE.test(request.headers.get("content-type") ?? "")) return 403;

  const body = await objectIn(request);
  return body !== null && carries(body) ? "yes" : 400;
}

/** `null` where there is no origin to compare with. An opaque one reads `"null"`. */
function originOf(url: string | undefined): string | null {
  if (url === undefined || !URL.canParse(url)) return null;
  const { origin } = new URL(url);
  return origin === "null" ? null : origin;
}

/** The body as a JSON object, or `null` where it isn't one or is longer than `LONGEST_BODY`. */
async function objectIn(request: Request): Promise<Body | null> {
  const length = request.headers.get("content-length");
  if (length !== null && !(/^\d+$/.test(length) && Number(length) <= LONGEST_BODY)) return null;

  try {
    const text = await textIn(request);
    if (text === null) return null;
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Body)
      : null;
  } catch {
    return null;
  }
}

/**
 * The body as text, or `null` once more than `LONGEST_BODY` of it has come, whatever length
 * it was said to have. The rest is then read and thrown away, with nobody waiting for it:
 * left unread, it would hold up the next request on its connection.
 */
async function textIn(request: Request): Promise<string | null> {
  const reader = request.clone().body?.getReader();
  if (!reader) return "";

  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    bytes += value.byteLength;
    if (bytes > LONGEST_BODY) {
      // The copy goes first, or it would keep all that is read here. Either may fail with the
      // body, which is refused already.
      void Promise.allSettled([reader.cancel(), request.body?.pipeTo(new WritableStream())]);
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** These fields with these values, and no other. */
function isExactly(body: Body, fields: Record<string, string>): boolean {
  const names = Object.keys(fields);
  return (
    Object.keys(body).length === names.length && names.every((name) => body[name] === fields[name])
  );
}
