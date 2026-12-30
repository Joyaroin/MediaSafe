import { type ChildProcess, execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";

import type { Pool, PoolClient } from "@neondatabase/serverless";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createPool, requireDatabaseUrl, withPool } from "@/db/driver";

import { createScratchDatabase } from "./support/scratch-database";

/**
 * Scratch databases when several runs share one Postgres — issue #758: a name of its own for
 * each, and only a run that is over has its databases removed.
 *
 * Every name here is random, so this file can run beside itself.
 */

// So that one drop of a run's own database can be made to fail.
vi.mock("@/db/driver", async (original) => {
  const actual = await original<typeof import("@/db/driver")>();
  return { ...actual, withPool: vi.fn(actual.withPool) };
});

// Only stop a hang: every wait here is for something that happens.
const HANG = 60_000;
/** Shorter than a test's limit, so a wait that never ends says what it was waiting for. */
const WAIT = { timeout: 30_000 };

const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const nameOf = (connectionString: string) => new URL(connectionString).pathname.slice(1);

function urlOf(database: string): string {
  const url = new URL(requireDatabaseUrl());
  url.pathname = `/${database}`;
  return url.toString();
}

let server: Pool;
let control: PoolClient;

/**
 * A database no run holds and someone is connected to. Postgres takes about five seconds to
 * refuse to drop it, so a run is made to meet it before this file's tests, and what became of
 * it is looked at after them, in the last one.
 */
const inUse = `msrun_${hex(8)}_in_use`;
let itsPool: Pool;
let connected: PoolClient;
let keeper: PoolClient;
let meeting: ReturnType<typeof createScratchDatabase>;

beforeAll(async () => {
  server = createPool(urlOf("postgres"));
  control = await server.connect();
  keeper = await server.connect();

  await control.query("select pg_advisory_lock(hashtextextended($1, 0))", [inUse]);
  await control.query(`create database "${inUse}"`);
  itsPool = createPool(urlOf(inUse));
  connected = await itsPool.connect();
  await control.query("select pg_advisory_unlock(hashtextextended($1, 0))", [inUse]);

  meeting = createScratchDatabase("meets_one_in_use").then(async (scratch) => {
    // Held from here, so the runs the tests make don't each wait those five seconds.
    await keeper.query("select pg_advisory_lock(hashtextextended($1, 0))", [inUse]);
    return scratch;
  });
  // Until the run above is trying to drop it, or has finished.
  await Promise.race([
    meeting,
    vi.waitFor(async () => {
      const trying = await control.query(
        "select 1 from pg_stat_activity where query like $1",
        [`drop database if exists "${inUse}"%`],
      );
      expect(trying.rows).not.toHaveLength(0);
    }, WAIT),
  ]);
}, HANG);

afterAll(async () => {
  control.release();
  keeper.release();
  await server.end();
});

async function exists(name: string): Promise<boolean> {
  const found = await control.query("select 1 from pg_database where datname = $1", [name]);
  return found.rows.length === 1;
}

/** Whether no run holds the name's lock. */
async function unheld(name: string): Promise<boolean> {
  const lock = await control.query<{ taken: boolean }>(
    "select pg_try_advisory_lock(hashtextextended($1, 0)) as taken",
    [name],
  );
  if (lock.rows[0].taken) {
    await control.query("select pg_advisory_unlock(hashtextextended($1, 0))", [name]);
  }
  return lock.rows[0].taken;
}

/** A database no run holds, made under its lock so that no other run takes it half-made. */
async function makeUnheld(name: string): Promise<void> {
  await control.query("select pg_advisory_lock(hashtextextended($1, 0))", [name]);
  await control.query(`create database "${name}"`);
  await control.query("select pg_advisory_unlock(hashtextextended($1, 0))", [name]);
}

/** Waits, because another run may be the one dropping it. */
async function gone(name: string): Promise<void> {
  await vi.waitFor(async () => expect(await exists(name)).toBe(false), WAIT);
}

const drop = (name: string) => control.query(`drop database if exists "${name}" with (force)`);

/** What the next run does first: making a database removes what finished runs left. */
async function nextRun(): Promise<void> {
  const scratch = await createScratchDatabase("next_run");
  await scratch.drop();
}

/** A run in a process of its own, going until it is killed. */
async function runElsewhere(label: string): Promise<{ run: ChildProcess; name: string }> {
  const run = spawn(
    process.execPath,
    ["--import", "tsx", "tests/fixtures/scratch-database/hold.ts", label],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  let said = "";
  const name = await new Promise<string>((resolve, reject) => {
    run.stdout!.on("data", (chunk) => {
      said += chunk;
      const made = /made (\S+)\n/.exec(said);
      if (made) resolve(made[1]);
    });
    run.on("error", reject);
    run.on("exit", (code) => reject(new Error(`The run ended early, with ${code}.`)));
  });
  return { run, name };
}

async function kill(run: ChildProcess): Promise<void> {
  if (run.exitCode !== null || run.signalCode !== null) return;
  const ended = once(run, "exit");
  run.kill("SIGKILL");
  await ended;
}

describe("a scratch database", () => {
  // One after the other, so a name that came out the same fails here rather than on the lock.
  it(
    "has a new name each time its label is used",
    async () => {
      const first = await createScratchDatabase("used_twice");
      await first.drop();
      const second = await createScratchDatabase("used_twice");
      await second.drop();

      expect(nameOf(second.connectionString)).not.toBe(nameOf(first.connectionString));
    },
    HANG,
  );

  it(
    "is each run's own whatever name it is given, is kept while it runs, and goes when dropped",
    async () => {
      const labels = [
        "a_very_long_name_".repeat(20), // past Postgres's 63 bytes
        "",
        "   ",
        'a"b/c?d#e é ****',
      ];
      const made = await Promise.all(
        [...labels, ...labels].map((label) => createScratchDatabase(label)),
      );
      const names = made.map((scratch) => nameOf(scratch.connectionString));

      expect(new Set(names).size).toBe(names.length);
      // None is connected to, so only its run's lock keeps it through a later sweep.
      await nextRun();
      for (const name of names) {
        expect([name, await exists(name)]).toEqual([name, true]);
        expect(await unheld(name)).toBe(false);
      }

      // The first twice at once, as two callers might.
      await Promise.all([made[0], ...made].map((scratch) => scratch.drop()));
      for (const name of names) expect(await exists(name)).toBe(false);
    },
    HANG,
  );

  it(
    "is kept from a run whose DATABASE_URL names another database",
    async () => {
      const elsewhere = await createScratchDatabase("another_admin_database");
      const mine = process.env.DATABASE_URL;
      let theirs;
      try {
        process.env.DATABASE_URL = elsewhere.connectionString;
        theirs = await createScratchDatabase("made_from_there");
      } finally {
        process.env.DATABASE_URL = mine;
      }

      await nextRun();

      expect(await exists(nameOf(theirs.connectionString))).toBe(true);
      await theirs.drop();
      await elsewhere.drop();
    },
    HANG,
  );
});

describe("a run whose lock session is ended under it", () => {
  it(
    "says so, goes on, and still drops its database",
    async () => {
      const scratch = await createScratchDatabase("lost_lock");
      const name = nameOf(scratch.connectionString);
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

      // The last thing the lock's session ran was the statement that made the database.
      const ended = await control.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where query = $1",
        [`create database "${name}"`],
      );
      expect(ended.rows).toHaveLength(1);
      await vi.waitFor(
        () => expect(warned.mock.calls.join()).toContain(`Lost the lock on ${name}`),
        WAIT,
      );
      warned.mockRestore();

      await scratch.drop();
      expect(await exists(name)).toBe(false);
    },
    HANG,
  );
});

describe("what a run that is over left behind", () => {
  it(
    "goes with the next run when the run was killed, while a run beside it keeps its own",
    async () => {
      const [killed, beside] = await Promise.all([
        runElsewhere("killed_run"),
        runElsewhere("run_beside"),
      ]);
      try {
        for (const { name } of [killed, beside]) {
          expect(await exists(name)).toBe(true);
          expect(await unheld(name)).toBe(false);
        }

        await kill(killed.run);
        // Postgres releases the lock when it sees the session is gone.
        await vi.waitFor(async () => expect(await unheld(killed.name)).toBe(true), WAIT);
        await nextRun();

        await gone(killed.name);
        expect(await exists(beside.name)).toBe(true);
      } finally {
        await kill(killed.run);
        await kill(beside.run);
      }

      await vi.waitFor(async () => expect(await unheld(beside.name)).toBe(true), WAIT);
      await nextRun();
      await gone(beside.name);
    },
    HANG,
  );

  it(
    "goes once, without an error, when two runs clean up at once",
    async () => {
      const left = `msrun_${hex(8)}_left_behind`;
      await makeUnheld(left);

      const runs = await Promise.all([
        createScratchDatabase("cleaning_up"),
        createScratchDatabase("cleaning_up"),
      ]);

      await gone(left);
      for (const scratch of runs) {
        expect(await exists(nameOf(scratch.connectionString))).toBe(true);
        await scratch.drop();
      }
    },
    HANG,
  );

  it(
    "is never a database whose name was not made here",
    async () => {
      const suffix = hex(4);
      const others = [
        `mediasafe_${suffix}_test`,
        `msrun_${hex(8).slice(1)}_${suffix}`,
        `msrun_${"g".repeat(16)}_${suffix}`,
        `msrun_${hex(8)}${suffix}`,
        `not_msrun_${hex(8)}_${suffix}`,
        `msrun_${hex(8)}_${suffix}-kept`,
      ];
      const left = `msrun_${hex(8)}_left_behind`;
      try {
        for (const name of [...others, left]) await makeUnheld(name);

        await nextRun();

        await gone(left);
        for (const name of others) expect([name, await exists(name)]).toEqual([name, true]);
      } finally {
        for (const name of [...others, left]) await drop(name);
      }
    },
    HANG,
  );

  it(
    "goes with the next run when a run's own drop failed",
    async () => {
      const scratch = await createScratchDatabase("drop_that_failed");
      const name = nameOf(scratch.connectionString);

      vi.mocked(withPool).mockRejectedValueOnce(new Error("the drop is made to fail"));
      await expect(scratch.drop()).rejects.toThrow("the drop is made to fail");

      // The run let go of its lock all the same.
      await vi.waitFor(async () => expect(await unheld(name)).toBe(true), WAIT);
      await nextRun();
      await gone(name);
    },
    HANG,
  );
});

describe("a run that fails", () => {
  it(
    "leaves no database, whether a test failed or its setup did",
    async () => {
      const label = `failed_${hex(4)}`;

      const output = await new Promise<string>((resolve) => {
        execFile(
          process.execPath,
          [
            "node_modules/vitest/vitest.mjs",
            "run",
            "--config",
            "tests/fixtures/scratch-database/vitest.config.mts",
          ],
          { env: { ...process.env, SCRATCH_LABEL: label } },
          (_, stdout, stderr) => resolve(stdout + stderr),
        );
      });

      expect(output).toContain("this test is made to fail");
      expect(output).toContain("this setup is made to fail");
      const made = [...output.matchAll(/^made (\S+)$/gm)].map((match) => match[1]);
      expect(made).toHaveLength(2);
      for (const name of made) {
        expect(name).toContain(label);
        expect(await exists(name)).toBe(false);
      }
    },
    HANG,
  );
});

describe("a database that could not be made", () => {
  it(
    "is an error when no connection can be made",
    async () => {
      const url = new URL(requireDatabaseUrl());
      url.port = "1";
      const mine = process.env.DATABASE_URL;

      try {
        process.env.DATABASE_URL = url.toString();
        // The local proxy's answer for an address it can't forward to.
        await expect(createScratchDatabase("unreachable")).rejects.toMatchObject({
          message: "Unexpected server response: 400",
        });
      } finally {
        process.env.DATABASE_URL = mine;
      }
    },
    HANG,
  );

  it(
    "leaves no session, and so no lock, behind",
    async () => {
      const application = `refused_${hex(4)}`;
      const url = new URL(requireDatabaseUrl());
      url.searchParams.set("application_name", application);
      url.searchParams.set("options", "-c default_transaction_read_only=on");
      const mine = process.env.DATABASE_URL;
      // A leftover this run can't drop either, so it warns.
      const warned = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        process.env.DATABASE_URL = url.toString();
        await expect(createScratchDatabase("refused")).rejects.toThrow(
          "cannot execute CREATE DATABASE",
        );
      } finally {
        process.env.DATABASE_URL = mine;
        warned.mockRestore();
      }

      await vi.waitFor(async () => {
        const open = await control.query(
          "select 1 from pg_stat_activity where application_name = $1",
          [application],
        );
        expect(open.rows).toHaveLength(0);
      }, WAIT);
    },
    HANG,
  );
});

// Last in the file: it looks at what became of the database `beforeAll` left connected to.
describe("a database no run holds, that someone is connected to", () => {
  it(
    "is left, and goes with the next run once nobody is",
    async () => {
      const scratch = await meeting;
      await scratch.drop();

      expect(await exists(inUse)).toBe(true);
      expect((await connected.query("select 1 as alive")).rows).toEqual([{ alive: 1 }]);

      connected.release();
      await itsPool.end();
      await keeper.query("select pg_advisory_unlock(hashtextextended($1, 0))", [inUse]);
      await nextRun();
      await gone(inUse);
    },
    HANG,
  );
});
