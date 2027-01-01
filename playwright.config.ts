import path from "node:path";

import { defineConfig, devices } from "@playwright/test";
import "dotenv/config";

/**
 * `TEST_PORT` when it is set, so two checkouts running this suite at once each build and
 * test their own app; 3100 when it is not. On one port, the second run would reuse the
 * first one's server and test its build.
 */
const PORT = process.env.TEST_PORT?.trim() || "3100";
const ORIGIN = `http://localhost:${PORT}`;

/**
 * The Playwright seam issue #304 adds — the one
 * seam that exists for properties only a real browser can show: that a navigation
 * resolving faster than `--dur-pending-hold` paints no pending bars, and that one slower
 * than the hold still does.
 *
 * ── Not the verify gate, and not `npm test` ───────────────────────────────────────────
 *
 * `foundry.config.json`'s `verify` array is `typecheck`, `build`, `test` — vitest,
 * matching `vitest.config.mts`'s own `include: ["tests/**\/*.test.ts"]`. This suite lives
 * under `tests/e2e/` and every spec is `*.spec.ts`, which that glob does not match, so
 * `npm test` never sees it and a browser harness never runs in every builder's parallel
 * verify pass. `npm run test:e2e` is the one command that does.
 *
 * ── One project, one port ─────────────────────────────────────────────────────────────
 *
 * A Chromium project alone — the three properties under test are about the pending state's own
 * timing, not about a browser engine's rendering quirks, so a second and third project
 * would triple the run for nothing this ticket asks for. Port 3100 by default, not 3000,
 * so this never fights a `next dev` server already running on the usual port.
 */
export default defineConfig({
  testDir: path.join(__dirname, "tests/e2e"),
  testMatch: "**/*.spec.ts",
  globalSetup: path.join(__dirname, "tests/e2e/global-setup.ts"),
  /**
   * One worker, deliberately. `pending-hold.spec.ts`'s fast case needs its page to arrive
   * before `--dur-pending-hold`, and a second Chromium competing for the same CPU
   * measurably widens that race: it flaked under three parallel workers on a loaded
   * machine, and was thirty-for-thirty clean at one.
   */
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // Under `CI`, the concise line output for the log and an HTML report on disk.
  // `.github/workflows/browser.yml` runs the suite there, and adds a JSON report.
  reporter: process.env.CI ? [["line"], ["html", { open: "never" }]] : "list",

  use: {
    baseURL: ORIGIN,
    storageState: path.join(__dirname, "tests/e2e/.auth/fixture-session.json"),
    trace: "retain-on-failure",
    /**
     * **Pinned, because this whole suite is about motion and the application drops motion
     * on request.** `app/globals.css`'s `@media (prefers-reduced-motion: reduce)` block
     * zeroes `::view-transition-group`, `-old` and `-new` outright — that is §6's stated
     * contract, *the event still happens, it just stops moving through space*. A browser
     * reporting `reduce` therefore has no morph to pair and no motion to time, and every
     * assertion here fails for the one reason that is not a defect.
     *
     * It is not hypothetical. Headless Chromium on a Linux runner reports `reduce` where a
     * developer's own machine reports `no-preference`, so the three motion specs passed
     * locally and failed in CI on a build where all of them were correct. Measured with
     * both settings against the same commit: `no-preference` pairs the poster on both
     * paths, `reduce` records one transition and never pairs.
     *
     * `contextOptions` rather than a bare `reducedMotion` key: it is a browser-context
     * option in this version of Playwright and not one of `PlaywrightTestOptions`' own,
     * which is why the obvious spelling does not typecheck.
     *
     * **This pins the default, it does not forbid the other value.** A spec that wants the
     * reduced-motion path asks for it with `page.emulateMedia({ reducedMotion: "reduce" })`
     * — and the contract above deserves its own test, which this suite does not yet have.
     */
    contextOptions: { reducedMotion: "no-preference" },
  },

  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        // Headless Chromium on Linux rounds each letter's width to whole pixels, and a Mac
        // doesn't: a runner drew text wider than anyone's screen. Nothing on a Mac.
        launchOptions: { args: ["--font-render-hinting=none"] },
      },
    },
  ],

  /**
   * Builds and serves the production app the same way `next start` runs it in
   * production — `next dev`'s on-demand compilation would put the pending-hold delay's
   * fast case up against JIT compile time rather than against the network, which is not
   * the property being asserted. `reuseExistingServer` is off in CI so a stale server
   * from a previous run can never be what the suite measures.
   */
  webServer: {
    // The server is given `fake-tmdb.mjs`'s answers and `slow-read.mjs`'s holds; each file's
    // own head says which.
    // `npm run start` alone gets them: the build is not given them.
    // `E2E_SKIP_BUILD=1` serves the `.next` that is there, as `browser.yml`'s groups do.
    command: `${process.env.E2E_SKIP_BUILD === "1" ? "" : "npm run build && "}NODE_OPTIONS="--import ./tests/e2e/support/fake-tmdb.mjs --import ./tests/e2e/support/slow-read.mjs" npm run start -- -p ${PORT}`,
    url: ORIGIN,
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
    // `/api/auth` takes a POST from this origin alone, and `.env` names another port.
    env: { BETTER_AUTH_URL: ORIGIN },
  },
});
