import { createScratchDatabase } from "../../support/scratch-database";

/**
 * A run that stays going until it is killed, for `tests/scratch-database.test.ts`: it makes a
 * scratch database, says its name, and drops nothing.
 */
async function main(): Promise<void> {
  const scratch = await createScratchDatabase(process.argv[2]);
  console.log(`made ${new URL(scratch.connectionString).pathname.slice(1)}`);
  setInterval(() => {}, 60_000);
}

void main();
