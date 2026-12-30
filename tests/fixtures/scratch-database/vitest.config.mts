import { defineConfig } from "vitest/config";

import base from "../../../vitest.config.mts";

/** The project's own settings, over the one file the full run must never pick up. */
export default defineConfig({
  ...base,
  test: { ...base.test, include: ["tests/fixtures/scratch-database/failed-run.ts"] },
});
