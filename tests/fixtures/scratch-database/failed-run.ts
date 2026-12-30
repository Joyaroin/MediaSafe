import { beforeAll, describe, expect, it, vi } from "vitest";

import { runMigrations } from "@/db/migrate";

import { setUpTestDatabase } from "../../support/database";

/**
 * A test file that fails on purpose, run by `tests/scratch-database.test.ts`: once in a test,
 * once while its database is being set up. It says the name of each database it made.
 */
vi.mock("@/db/migrate", async (original) => {
  const actual = await original<typeof import("@/db/migrate")>();
  return { ...actual, runMigrations: vi.fn(actual.runMigrations) };
});

const label = process.env.SCRATCH_LABEL!;
const say = (connectionString: string) =>
  process.stdout.write(`made ${new URL(connectionString).pathname.slice(1)}\n`);

describe("a test that fails", () => {
  const database = setUpTestDatabase(label);

  it("fails", () => {
    say(database.connectionString());
    expect.fail("this test is made to fail");
  });
});

describe("a setup that fails", () => {
  // Registered before `setUpTestDatabase`'s own hook, so its migrations are the ones refused.
  beforeAll(() => {
    vi.mocked(runMigrations).mockImplementationOnce(async (options) => {
      say(options!.connectionString!);
      throw new Error("this setup is made to fail");
    });
  });

  setUpTestDatabase(label);

  it("is never reached", () => {});
});
