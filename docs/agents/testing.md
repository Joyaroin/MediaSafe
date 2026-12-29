# Testing

| Kind | How to select it | Where it runs |
|---|---|---|
| Unit and surface | `npx vitest run tests/<file>.test.ts` | Builder. CI runs only its named suites |
| Whole Vitest suite | `npx vitest run`, through `heavy` | Once per batch, on the batch branch before it merges. Needs the local Docker Postgres and `.env` |
| Browser | `npx playwright test tests/e2e/<file>.spec.ts`, 1 worker | Builder, only the specs touched. Needs Postgres and `.env`. Not in CI |

- **Playwright's port.** `playwright.config.ts` uses `TEST_PORT` when it is set and 3100 when it
  isn't, and reuses a server already on that port. Two checkouts testing at once need different
  ports, or one tests the other's build.
- **Screen changes in a browser.** `tests/e2e/support/view-transition.ts` stops a view
  transition's own clock at a chosen millisecond, so a slide or a fade is looked at without
  racing it. Screens slide below `lg:` alone, so a test of a slide sets a phone's viewport;
  Playwright's default, Desktop Chrome, is wider. While a screen fades or slides its content can't be hit: a locator's click waits
  and retries, scrolling as it does, so a test that stops a transition, or that cares where
  something is scrolled, presses through `page.mouse` once the target can be hit. A page just loaded
  fades in from its loading screen, so a press made through `page.mouse` after `goto` waits the
  same way.
- **Many copies of one component on a page.** A browser spec can't render React itself, because
  Playwright's JSX isn't React's. `tests/e2e/support/season-rows.tsx` renders the season bar's
  server markup under `tsx`, and `up-next-season-progress.spec.ts` puts it into the running app's
  page, under its stylesheet.
- **The reference id in a browser.** The app shows one only when it can report to Sentry, so
  `tests/e2e/selection-and-focus.spec.ts` skips that test unless
  `NEXT_PUBLIC_SENTRY_DSN` is set, for the build and the run alike. A DSN that points nowhere
  will do: `http://e2e@localhost:<port>/1`.
- **CI** (`ci.yml`): typecheck, lint, build, route manifest, fixture archive, conversion mapping,
  corners, cache handler, squawk, and the colour and timing rules (`tests/contrast.test.ts`,
  `tests/motion-timing.test.ts`), which need no database. **It does not run the full suite, so the
  batch's own full run is the proof**, and its result goes on the batch PR. A builder runs the tests
  its ticket names or touches.
- **TMDB.** The import tests in `tests/e2e/error-treatment.spec.ts` send a file to the server,
  which looks each title up on TMDB. They need `TMDB_READ_ACCESS_TOKEN` in `.env`.
- No test carries a timing or heavy-rendering tag.

## Heavy commands

`next build`, Playwright and the whole Vitest suite go through `heavy`
(`~/.claude/scripts/mac/heavy`), which queues them behind other heavy jobs on the machine.

## A new worktree

It has no dependencies and no `.env`. Run `npm ci`, then copy the clone's `.env`, which points at
the local database. **Never copy `.env.development.local`: it points at a remote one.**
