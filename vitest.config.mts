import path from "node:path";

import { defineConfig } from "vitest/config";

/**
 * Tests run against the real local Docker Postgres — `docker compose up -d` first, or
 * `npm run db:up`. There is no in-memory substitute and no mocked constraint: the
 * properties worth testing here live in Postgres, and a mock of a unique constraint
 * tests the mock.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // One file after another. Not for the scratch databases' sake: each has a name of its own.
    fileParallelism: false,
    setupFiles: ["dotenv/config"],
  },
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname),
    },
  },
});
