import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { inspect } from "node:util";

import { neonConfig, type PoolClient } from "@neondatabase/serverless";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { DrizzleQueryError, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import { describe, expect, it, vi } from "vitest";

import * as authSchema from "@/auth-schema";
import { getDb } from "@/db/client";
import { createPool, withPool } from "@/db/driver";
import { runMigrations } from "@/db/migrate";
import { withoutValues } from "@/db/query-errors";
import { authOptions } from "@/lib/auth";

import { database, setUpTestDatabase } from "./support/database";
import { createScratchDatabase } from "./support/scratch-database";

/**
 * No value of a failed query is left in what it throws — issue #700.
 *
 * Every client here is made on a pool from `createPool`, which is where the app's client
 * gets its pool and the rule with it. Every value is made up, and made here.
 */

const testDatabase = setUpTestDatabase("mediasafe_query_errors_test");

/** A made-up value that is one word, so that Postgres takes it for a name too. */
const madeUp = () => `madeup${randomUUID().replaceAll("-", "")}`;

/** What `run` threw. A run that succeeds fails the test. */
async function thrownBy(run: () => PromiseLike<unknown>): Promise<Error> {
  try {
    await run();
  } catch (error) {
    return error as Error;
  }
  throw new Error("The query did not fail.");
}

/**
 * Every string a reader of `thrown` could come to: each property, hidden and symbol ones
 * too, each getter's answer, the causes, the bytes of each buffer, and what Node prints.
 */
function everythingIn(thrown: unknown): string {
  const found = [
    inspect(thrown, {
      depth: Infinity,
      showHidden: true,
      maxArrayLength: Infinity,
      maxStringLength: Infinity,
    }),
  ];
  const seen = new Set<unknown>();
  const walk = (value: unknown): void => {
    if (typeof value !== "object" && typeof value !== "function") {
      found.push(String(value));
      return;
    }
    if (value === null || seen.has(value)) return;
    seen.add(value);
    if (ArrayBuffer.isView(value)) {
      found.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString());
      return;
    }
    if (value instanceof Map || value instanceof Set) for (const item of value) walk(item);
    for (
      let object: object | null = value;
      object && object !== Object.prototype && object !== Function.prototype;
      object = Object.getPrototypeOf(object)
    ) {
      for (const key of Reflect.ownKeys(object)) {
        const property = Object.getOwnPropertyDescriptor(object, key)!;
        if (property.get) {
          let answer: unknown;
          try {
            answer = property.get.call(value);
          } catch {
            continue;
          }
          walk(answer);
        } else if (object === value) {
          walk(property.value);
        }
      }
    }
  };
  walk(thrown);
  return found.join("\n");
}

function expectNoneOf(thrown: unknown, values: string[]): void {
  const everything = everythingIn(thrown);
  for (const value of values) expect(everything).not.toContain(value);
}

type Cause = Error & { code?: string; constraint?: string };

/** The error of a query that reached Drizzle, and what it says of the failure. */
function queryError(thrown: Error): { query: string; cause: Cause } {
  expect(thrown).toBeInstanceOf(DrizzleQueryError);
  const { query, cause } = thrown as DrizzleQueryError;
  return { query, cause: cause as Cause };
}

async function addUser(email: string): Promise<string> {
  const id = madeUp();
  await database().insert(authSchema.user).values({ id, email, name: madeUp() });
  return id;
}

type Db = ReturnType<typeof database>;
type Runner = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

interface Failing {
  run: (runner: Runner) => PromiseLike<unknown>;
  values: string[];
  code: string;
  message: string;
}

const FAILING: Record<string, () => Promise<Failing>> = {
  "a select": async () => {
    const value = madeUp();
    return {
      run: (runner) => runner.execute(sql`select ${value}::uuid`),
      values: [value],
      code: "22P02",
      message: "invalid input syntax for type uuid: [removed]",
    };
  },
  "an insert": async () => {
    const email = `${madeUp()}@example.test`;
    await addUser(email);
    const id = madeUp();
    const name = madeUp();
    return {
      run: (runner) => runner.insert(authSchema.user).values({ id, email, name }),
      values: [email, id, name],
      code: "23505",
      message: 'duplicate key value violates unique constraint "user_email_unique"',
    };
  },
  "an update": async () => {
    const email = `${madeUp()}@example.test`;
    await addUser(email);
    const id = await addUser(`${madeUp()}@example.test`);
    return {
      run: (runner) =>
        runner.update(authSchema.user).set({ email }).where(eq(authSchema.user.id, id)),
      values: [email, id],
      code: "23505",
      message: 'duplicate key value violates unique constraint "user_email_unique"',
    };
  },
};

describe.each(Object.entries(FAILING))("%s that fails", (_, failing) => {
  it.each([
    ["on its own", (run: Failing["run"]) => run(database())],
    ["in a transaction", (run: Failing["run"]) => database().transaction(async (tx) => run(tx))],
  ])("%s holds none of its values", async (_, within) => {
    const { run, values, code, message } = await failing();

    const thrown = await thrownBy(() => within(run));

    const { query, cause } = queryError(thrown);
    expect(query).toContain("$1");
    expect(thrown.message).toContain(query);
    expect(cause.code).toBe(code);
    expect(cause.message).toBe(message);
    expectNoneOf(thrown, values);
  });
});

describe("what Postgres says", () => {
  const select = async (query: ReturnType<typeof sql>) =>
    queryError(await thrownBy(() => database().execute(query)));

  it("loses a value that holds quotes and the words before a name", async () => {
    const value = madeUp();
    const thrown = await thrownBy(() =>
      database().execute(sql`select ${`a" constraint "${value}`}::uuid`),
    );

    expect(queryError(thrown).cause.message).toBe("invalid input syntax for type uuid: [removed]");
    expectNoneOf(thrown, [value]);
  });

  it.each([
    ["a name the SQL wrote", (value: string) => `"id"" ${value}"`],
    ["that name at both ends", (value: string) => `"id"" ${value} ""id"`],
  ])("loses a value that reads back as %s and more", async (_, spelt) => {
    const value = madeUp();
    const thrown = await thrownBy(() =>
      database().execute(sql`select ${spelt(value)}::regclass as "id"`),
    );

    expect(queryError(thrown).cause.code).toBe("42P01");
    expectNoneOf(thrown, [value]);
  });

  it("loses a value it takes for a name", async () => {
    const value = madeUp();
    const thrown = await thrownBy(() => database().execute(sql`select ${value}::regclass`));

    expect(queryError(thrown).cause.code).toBe("42P01");
    expect(queryError(thrown).cause.message).toBe('relation "[removed]" does not exist');
    expectNoneOf(thrown, [value]);
  });

  it("loses what follows a quote that never closes", () => {
    const value = madeUp();
    const refused = { severity: "ERROR", code: "42601", message: `unterminated name "${value}` };

    expectNoneOf(withoutValues(refused), [value]);
  });

  it("keeps a name the SQL wrote", async () => {
    const { cause } = await select(sql`select * from "made_up_table"`);

    expect(cause.message).toBe('relation "made_up_table" does not exist');
  });

  it("loses a value it gives bare, after a colon", async () => {
    const thrown = await thrownBy(() => database().execute(sql`select chr(${1114199})`));

    expect(queryError(thrown).cause.code).toBe("54000");
    expect(queryError(thrown).cause.message).toBe(
      "requested character too large for encoding: [removed]",
    );
    expectNoneOf(thrown, ["1114199"]);
  });

  it.each(["P0001", "23505"])("loses what a function raises as %s", async (code) => {
    const name = `made_up_refusal_${code.toLowerCase()}`;
    await database().execute(
      sql.raw(`create function ${name}(text) returns void language plpgsql
        as $$ begin raise exception using errcode = '${code}', message = 'refused ' || $1; end $$`),
    );
    const value = madeUp();
    const thrown = await thrownBy(() =>
      database().execute(sql`select ${sql.identifier(name)}(${value})`),
    );

    expect(queryError(thrown).cause.code).toBe(code);
    expectNoneOf(thrown, [value]);
  });

  it("loses a value a million characters long", async () => {
    const value = madeUp();
    const thrown = await thrownBy(() =>
      database().execute(sql`select ${value + '"'.repeat(1_000_000)}::uuid`),
    );

    expect(queryError(thrown).cause.message).toBe("invalid input syntax for type uuid: [removed]");
    expectNoneOf(thrown, [value]);
  });
});

describe("a query Postgres never answered", () => {
  /** A client of its own, on a proxy nothing listens on. */
  async function unreachable<T>(run: (db: Db) => Promise<T>): Promise<T> {
    const reachable = neonConfig.wsProxy;
    neonConfig.wsProxy = () => "127.0.0.1:1/v1";
    const pool = createPool(testDatabase.connectionString());
    try {
      return await run(drizzle(pool) as unknown as Db);
    } finally {
      neonConfig.wsProxy = reachable;
      await pool.end();
    }
  }

  it("on its own, with no database, holds no value", async () => {
    const value = madeUp();

    const thrown = await unreachable((db) =>
      thrownBy(() => db.execute(sql`select ${value}::text`)),
    );

    const { query, cause } = queryError(thrown);
    expect(query).toBe("select $1::text");
    expect(cause.code).toBe("ECONNREFUSED");
    expectNoneOf(thrown, [value]);
  });

  it("in a transaction, with no database, holds no value", async () => {
    const value = madeUp();
    const body = vi.fn();

    const thrown = await unreachable((db) =>
      thrownBy(() =>
        db.transaction(async (tx) => {
          body();
          await tx.execute(sql`select ${value}::text`);
        }),
      ),
    );

    // The bare socket event, thrown before any SQL.
    expect(thrown.constructor.name).toBe("ErrorEvent");
    expect(body).not.toHaveBeenCalled();
    expectNoneOf(thrown, [value]);
  });

  /** A statement whose session ends itself, and the sleep is where Postgres notices. */
  const cutsItsConnection = (value: string) =>
    sql`select pg_terminate_backend(pg_backend_pid()), pg_sleep(60), ${value}::text`;

  it("on its own, with its connection cut midway, holds no value", async () => {
    const value = madeUp();
    const pool = createPool(testDatabase.connectionString());

    const thrown = await thrownBy(() => drizzle(pool).execute(cutsItsConnection(value)));

    expect(queryError(thrown).cause.code).toBe("57P01");
    expectNoneOf(thrown, [value]);
    await pool.end();
  });

  it("in a transaction, with its connection cut midway, holds no value", async () => {
    const value = madeUp();
    const pool = createPool(testDatabase.connectionString());
    // Drizzle leaves a transaction's client with no listener, so its `error` would be
    // uncaught: that is the other thing a reader of the log gets.
    const raised = new Promise((resolve) =>
      pool.on("connect", (client: PoolClient) => client.on("error", resolve)),
    );

    const thrown = await thrownBy(() =>
      drizzle(pool).transaction(async (tx) => tx.execute(cutsItsConnection(value))),
    );

    // The `rollback` fails too, and is what comes out.
    expect(queryError(thrown).query).toContain("rollback");
    expectNoneOf([thrown, await raised], [value]);
    await pool.end();
  });

  // Not by way of a query: after a value the driver can't serialise, the next query fails
  // too, on another pool.
  it("that failed in the driver loses the driver's words, unless they are its own", () => {
    const value = madeUp();

    const thrown = withoutValues(new TypeError(`cannot send ${value}`));

    expectNoneOf(thrown, [value]);
    expect(withoutValues(new Error("Connection terminated unexpectedly")).message).toBe(
      "Connection terminated unexpectedly",
    );
  });
});

describe("the other ways in", () => {
  it("a migration that fails on a row's value holds it nowhere", async () => {
    const value = madeUp();
    const scratch = await createScratchDatabase("mediasafe_query_errors_migration_test");
    const folder = await mkdtemp(path.join(tmpdir(), "mediasafe-migration-"));

    try {
      await withPool(scratch.connectionString, async (pool) => {
        await pool.query("create table made_up (value text)");
        await pool.query("insert into made_up values ($1)", [value]);
      });
      await mkdir(path.join(folder, "meta"));
      await writeFile(
        path.join(folder, "meta", "_journal.json"),
        JSON.stringify({
          version: "7",
          dialect: "postgresql",
          entries: [{ idx: 0, version: "7", when: 1, tag: "0000_cast", breakpoints: true }],
        }),
      );
      await writeFile(
        path.join(folder, "0000_cast.sql"),
        'ALTER TABLE "made_up" ALTER COLUMN "value" TYPE uuid USING "value"::uuid;',
      );

      const thrown = await thrownBy(() =>
        runMigrations({ connectionString: scratch.connectionString, migrationsFolder: folder }),
      );

      const { query, cause } = queryError(thrown);
      expect(query).toContain('ALTER TABLE "made_up"');
      expect(cause.code).toBe("22P02");
      expectNoneOf(thrown, [value]);
    } finally {
      await rm(folder, { recursive: true });
      await scratch.drop();
    }
  });

  it("a query Better Auth's adapter sends holds no value", async () => {
    const email = `${madeUp()}@example.test`;
    await addUser(email);
    const name = madeUp();
    const printed = (["error", "warn", "log"] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const adapter = drizzleAdapter(database(), { provider: "pg", schema: authSchema })(
      authOptions,
    );

    const thrown = await thrownBy(() =>
      adapter.create({
        model: "user",
        data: { name, email, emailVerified: false, createdAt: new Date(), updatedAt: new Date() },
      }),
    );

    const { cause } = queryError(thrown);
    expect(cause.constraint).toBe("user_email_unique");
    expectNoneOf([thrown, printed.map((spy) => spy.mock.calls)], [email, name]);
    printed.forEach((spy) => spy.mockRestore());
  });

  it("the pool's own error is printed without what it carries", async () => {
    const value = madeUp();
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    const pool = createPool(testDatabase.connectionString());

    // As pg-pool emits it for an idle client: Postgres's error, with the client on it.
    pool.emit(
      "error",
      Object.assign(new Error(`terminating connection: "${value}"`), {
        severity: "FATAL",
        code: "57P01",
        detail: value,
        client: { lastValue: value },
      }),
    );

    expect(printed).toHaveBeenCalledOnce();
    expect(everythingIn(printed.mock.calls)).toContain("57P01");
    expectNoneOf(printed.mock.calls, [value]);
    printed.mockRestore();
    await pool.end();
  });

  it("the app's own pool is still refused under test", () => {
    expect(() => getDb()).toThrow("The application pool is not available under test");
  });
});
