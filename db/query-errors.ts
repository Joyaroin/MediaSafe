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
 * Always kept: the SQL text with its placeholders, and Postgres's code. The rest of what
 * Postgres says goes by who wrote it, which `routine` tells, and by the code's class:
 *
 * - **A function's own words** (`RAISE`, `ASSERT`): nothing. The message and the names it
 *   gives its error (`constraint`, `table` and so on) are whatever the function put there.
 *   The names in any other error are those of objects that exist, and stay: one that a
 *   function itself had named after a value would show it.
 * - **Class 23**, a broken constraint: the message whole. It names objects, and the row is in
 *   `detail`, which always goes.
 * - **Class 42**, about a statement. With a `position` it is about ours, so the message stays,
 *   but for quoted names our SQL didn't write and what follows a colon. `op_error` keeps that
 *   too: `operator does not exist: text = uuid` names only types. With no `position` the
 *   statement or the name can be a value, given bare (`function <value>(integer) does not
 *   exist`), so only `relation "…" does not exist` and its like stay.
 * - **Any other class**, about a value: what is quoted, what follows a colon and every number
 *   go (`setseed parameter 7 is out of allowed range`).
 *
 * Where a part of a message might hold a value, it goes.
 */

const REMOVED = "[removed]";

/** Postgres's fields that hold a code or a place. */
const PLACE_FIELDS = ["severity", "code", "position", "file", "line", "routine"];

/** Its fields that name a schema object, unless a function filled them in. */
const NAME_FIELDS = ["schema", "table", "column", "dataType", "constraint"];

/** Where PL/pgSQL raises what a function's own `RAISE` or `ASSERT` says. */
const FUNCTIONS_OWN_WORDS = new Set<unknown>(["exec_stmt_raise", "exec_stmt_assert"]);

/** The driver's own fixed sentences, for a query Postgres never answered. */
const DRIVER_SENTENCES = new Set([
  "Client has encountered a connection error and is not queryable",
  "Client was closed and is not queryable",
  "Connection terminated",
  "Connection terminated due to connection timeout",
  "Connection terminated unexpectedly",
  "timeout exceeded when trying to connect",
]);

/** A quoted name, where the words before it say that it names an object. */
const NAMED_OBJECT = /\b(?:constraint|relation|table|column|index|schema|type) ("[^"]*")/g;

/**
 * `message` with what it quotes taken out, unless every quote in it is round a name the SQL
 * wrote too. It is all or nothing, from the first quote to the last: a value can hold quotes
 * of its own, and so read as a name with more after it.
 */
function maskQuoted(message: string, sql: string): string {
  const rest = message.replace(NAMED_OBJECT, (found, name: string) =>
    sql.includes(name) ? "" : found,
  );
  if (!rest.includes('"')) return message;

  const first = message.indexOf('"');
  const last = message.lastIndexOf('"');
  return `${message.slice(0, first)}"${REMOVED}"${last > first ? message.slice(last + 1) : ""}`;
}

/** A whole sentence about a named object, with no place for a bare name. */
const OBJECT_SENTENCE =
  /^\w+ "[^"]*"(?: (?:of|for) relation "[^"]*")? (?:does not exist|already exists)$/;

/** A number, with what is written against it: `-5`, `0xe2`, `1e+30`, and `NaN` too. */
const NUMBER = /[\w.+-]*\d[\w.+-]*|[+-]?\b(?:nan|inf(?:inity)?)\b/gi;

const cutAfterColon = (message: string) => message.replace(/: [\s\S]*/, `: ${REMOVED}`);

/** As much of Postgres's message as holds no value, by the rule at the top of this file. */
function safeMessage(from: Record<string, unknown>, sql: string): string {
  const message = String(from.message);
  const code = String(from.code);
  if (FUNCTIONS_OWN_WORDS.has(from.routine)) return REMOVED;
  if (code.startsWith("23")) return message;

  const masked = maskQuoted(message, sql);
  if (!code.startsWith("42")) return cutAfterColon(masked).replace(NUMBER, REMOVED);
  if (typeof from.position !== "string") return OBJECT_SENTENCE.test(masked) ? masked : REMOVED;
  return from.routine === "op_error" ? masked : cutAfterColon(masked);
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
    const fields = FUNCTIONS_OWN_WORDS.has(from.routine)
      ? PLACE_FIELDS
      : [...PLACE_FIELDS, ...NAME_FIELDS];
    const kept = Object.fromEntries(
      fields.flatMap((field) => (typeof from[field] === "string" ? [[field, from[field]]] : [])),
    );
    return Object.assign(new Error(safeMessage(from, sql)), kept);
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
 * on the prototype, because a transaction makes a session of its own. The method is internal
 * to Drizzle: without it this throws, so no pool is made and the migration Job fails before
 * a deploy; `tests/query-errors.test.ts` fails if an upgrade goes round it.
 */
export function stripFailedQueryValues(): void {
  const prototype = PgPreparedQuery.prototype as unknown as {
    queryWithCache?: RunQuery;
    [INSTALLED]?: true;
  };
  if (prototype[INSTALLED]) return;

  const run = prototype.queryWithCache;
  if (typeof run !== "function") {
    throw new Error(
      "This version of Drizzle runs its queries another way, so a failed query would put its " +
        "values in the log. Update db/query-errors.ts before using it.",
    );
  }
  prototype[INSTALLED] = true;
  prototype.queryWithCache = async function (sql, params, query) {
    try {
      return await run.call(this, sql, params, query);
    } catch (error) {
      const cause = error instanceof DrizzleQueryError ? error.cause : error;
      throw new DrizzleQueryError(sql, params.length ? [REMOVED] : [], withoutValues(cause, sql));
    }
  };
}
