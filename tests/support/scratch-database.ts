import { randomBytes } from "node:crypto";

import type { PoolClient } from "@neondatabase/serverless";

import { createPool, requireDatabaseUrl, withPool } from "@/db/driver";

/**
 * A throwaway database, created and dropped per test file.
 *
 * Migrations are schema changes, so they cannot be isolated by rolling back a
 * transaction — the thing under test *is* the transaction. A separate database is the
 * only isolation that works here, and it keeps `npm test` from destroying the migration
 * history in the database you develop against.
 *
 * Issue #40's harness is a different shape: it isolates by transaction rollback, which
 * is right for row-level tests and wrong for these.
 *
 * ── Several runs, one Postgres ───────────────────────────────────────────────────────
 *
 * Runs from several worktrees share a server, so each database gets a name of its own, with
 * the random part in front, where the 63-byte cut can't reach it.
 *
 * A killed run drops nothing, so the next one does. It tells that a run is over by a Postgres
 * advisory lock: a run holds one on its database's name from before the database exists until
 * it has dropped it, and Postgres releases it when the holder's session ends. No process id,
 * host name or clock is read. A database is dropped as left over only when its name has the
 * form made here, its lock can be taken, and Postgres sees nobody connected to it.
 *
 * An advisory lock is seen only within one database, and runs' `DATABASE_URL`s name different
 * ones, so every lock is taken on `postgres`.
 */

/** The whole of a name `uniqueName` makes. Nothing else is ever dropped as left over. */
const MADE_HERE = "^msrun_[0-9a-f]{16}_[A-Za-z0-9_]*$";

/**
 * Cut to Postgres's 63 bytes here: Postgres would cut a longer one itself, and the lock would
 * then be on a name no database has.
 */
function uniqueName(label: string): string {
  const plain = label.replace(/[^A-Za-z0-9_]/g, "_");
  return `msrun_${randomBytes(8).toString("hex")}_${plain}`.slice(0, 63);
}

/** `session` must hold no lock of its own yet: a session can always take its own again. */
async function dropLeftovers(session: PoolClient): Promise<void> {
  const { rows } = await session.query<{ datname: string }>(
    "select datname from pg_database where datname ~ $1",
    [MADE_HERE],
  );

  for (const { datname } of rows) {
    const lock = await session.query<{ taken: boolean }>(
      "select pg_try_advisory_lock(hashtextextended($1, 0)) as taken",
      [datname],
    );
    // Its run is still going, or another run is dropping it now.
    if (!lock.rows[0].taken) continue;

    try {
      // Never `with (force)`: Postgres refuses while anybody is connected.
      await session.query(`drop database if exists "${datname}"`);
    } catch (error) {
      // Another run's leftover is no reason to fail this run.
      console.warn(`Left ${datname} where it was: ${(error as Error).message}`);
    } finally {
      await session.query("select pg_advisory_unlock(hashtextextended($1, 0))", [datname]);
    }
  }
}

function replaceDatabaseName(connectionString: string, name: string): string {
  const url = new URL(connectionString);
  url.pathname = `/${name}`;
  return url.toString();
}

export interface ScratchDatabase {
  connectionString: string;
  drop: () => Promise<void>;
}

/** `label` is the end of the database's name, for whoever reads a list of them. */
export async function createScratchDatabase(
  label: string,
): Promise<ScratchDatabase> {
  const adminUrl = requireDatabaseUrl();
  const serverUrl = replaceDatabaseName(adminUrl, "postgres");
  const name = uniqueName(label);

  // One session for as long as the database lives. It is never handed back to the pool in
  // that time, so the pool's idle timeout can't close it.
  const pool = createPool(serverUrl);
  let session: PoolClient | undefined;
  const release = async () => {
    session?.release();
    await pool.end();
  };

  try {
    session = await pool.connect();
    // Unheard, this would fail the run. The lock is gone with the session, so say which.
    session.on("error", (error: Error) => {
      console.warn(`Lost the lock on ${name}, so another run may drop it: ${error.message}`);
    });
    await dropLeftovers(session);
    // Locked first, so there is no moment when another run can see it unlocked.
    await session.query("select pg_advisory_lock(hashtextextended($1, 0))", [name]);
    // `CREATE DATABASE` cannot run inside a transaction block, which is why these are
    // bare queries rather than anything wrapped.
    await session.query(`create database "${name}"`);
  } catch (error) {
    await release();
    throw error;
  }

  let dropped: Promise<void> | undefined;

  return {
    connectionString: replaceDatabaseName(adminUrl, name),
    // Over a connection of its own, so a lost lock session doesn't stop the drop. The lock
    // goes even if the drop fails, and a later run then removes the database.
    drop: () =>
      (dropped ??= withPool(serverUrl, async (server) => {
        await server.query(`drop database if exists "${name}" with (force)`);
      }).finally(release)),
  };
}
