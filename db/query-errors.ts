import { DrizzleQueryError } from "drizzle-orm";
import { PgPreparedQuery } from "drizzle-orm/pg-core";

/**
 * A failed query's error, without the query's values — issue #700.
 *
 * Next prints a thrown error to the server's log, and Drizzle puts the values in it: in
 * the message, in `params`, and so in the stack. What Postgres says can hold one too. So
 * the error is built again from what is known to hold none, rather than searched for the
 * values: a value can be short, or a word the message has anyway.
 *
 * Kept: the SQL text with its placeholders, Postgres's code and the names it gives for
 * what failed, and as much of its message as `safeMessage` can vouch for.
 */

const REMOVED = "[removed]";

/** Postgres's fields that hold a code, a place or a schema object's name, never a value. */
const KEPT_FIELDS = [
  "severity",
  "code",
  "schema",
  "table",
  "column",
  "dataType",
  "constraint",
  "position",
  "file",
  "line",
  "routine",
] as const;

/** The driver's own fixed sentences, for a query Postgres never answered. */
const DRIVER_SENTENCES = new Set([
  "Client has encountered a connection error and is not queryable",
  "Client was closed and is not queryable",
  "Connection terminated",
  "Connection terminated due to connection timeout",
  "Connection terminated unexpectedly",
  "timeout exceeded when trying to connect",
]);

/** The words before a quote which say that a name follows. */
const NAMES_AN_OBJECT = /\b(?:constraint|relation|table|column|index|schema|type) $/;

/**
 * `message` with what it quotes taken out. A quoted name stays when the words before it
 * say it names an object, and the SQL wrote it too. From the first that does not, all up
 * to the last quote goes: a value can hold quotes of its own.
 */
function maskQuoted(message: string, sql: string): string {
  let from = 0;
  for (;;) {
    const open = message.indexOf('"', from);
    if (open === -1) return message;
    const close = message.indexOf('"', open + 1);
    const isName =
      close !== -1 &&
      NAMES_AN_OBJECT.test(message.slice(Math.max(0, open - 12), open)) &&
      sql.includes(message.slice(open, close + 1));
    if (!isName) {
      const last = message.lastIndexOf('"');
      const after = last > open ? message.slice(last + 1) : "";
      return `${message.slice(0, open)}"${REMOVED}"${after}`;
    }
    from = close + 1;
  }
}

function safeMessage(message: string, code: string, sql: string): string {
  // A broken constraint: Postgres names objects here, and puts the row in `detail`.
  if (code.startsWith("23")) return message;
  // `RAISE`: the words are whoever wrote the function's.
  if (code === "P0001") return REMOVED;
  const masked = maskQuoted(message, sql);
  // Class 42 is about the statement. Elsewhere what follows a colon can be the value, bare:
  // `date field value out of range: 2024-13-45`.
  return code.startsWith("42") ? masked : masked.replace(/: [\s\S]*/, `: ${REMOVED}`);
}

/**
 * A new error that says what `cause` did, with no value in it. `sql` is the query's text,
 * which says which quoted names may stay.
 */
export function withoutValues(cause: unknown, sql = ""): Error {
  const from = (typeof cause === "object" && cause !== null ? cause : {}) as Record<string, unknown> & {
    error?: { code?: unknown };
  };

  // Only Postgres's own answer has a severity.
  if (typeof from.severity === "string") {
    const kept = Object.fromEntries(
      KEPT_FIELDS.flatMap((field) =>
        typeof from[field] === "string" ? [[field, from[field]]] : [],
      ),
    );
    const message = safeMessage(String(from.message), String(from.code), sql);
    return Object.assign(new Error(message), kept);
  }

  // A socket's `ErrorEvent`, or the driver's own error. The code (`ECONNREFUSED`) can be
  // on the event or on the error it holds.
  const code = from.code ?? from.error?.code;
  const message =
    typeof from.message === "string" && DRIVER_SENTENCES.has(from.message)
      ? from.message
      : "The query failed before the database answered it";
  return Object.assign(
    new Error(message),
    typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? { code } : {},
  );
}

type RunQuery = (sql: string, params: unknown[], query: () => Promise<unknown>) => Promise<unknown>;

const INSTALLED = Symbol.for("mediasafe.query-errors");

/**
 * Makes every Drizzle Postgres query that fails throw an error with none of its values.
 *
 * Drizzle makes the error in `queryWithCache`, above the driver, so that is what is wrapped:
 * on the prototype, because a transaction makes a session of its own, and Better Auth
 * queries through its own adapter. The method is internal to Drizzle;
 * `tests/query-errors.test.ts` fails if an upgrade goes round it.
 */
export function stripFailedQueryValues(): void {
  const prototype = PgPreparedQuery.prototype as unknown as {
    queryWithCache: RunQuery;
    [INSTALLED]?: true;
  };
  if (prototype[INSTALLED]) return;
  prototype[INSTALLED] = true;

  const run = prototype.queryWithCache;
  prototype.queryWithCache = async function (sql, params, query) {
    try {
      return await run.call(this, sql, params, query);
    } catch (error) {
      const cause = error instanceof DrizzleQueryError ? error.cause : error;
      throw new DrizzleQueryError(sql, params.length ? [REMOVED] : [], withoutValues(cause, sql));
    }
  };
}
