# Testing

| Kind | How to select it | Where it runs |
|---|---|---|
| Unit and surface | `npx vitest run tests/<file>.test.ts` | Builder. CI runs only its named suites |
| Whole Vitest suite | `npx vitest run`, through `heavy` | Once per batch, on the batch branch before it merges. Needs the local Docker Postgres and `.env` |
| Browser | `npx playwright test tests/e2e/<file>.spec.ts`, 1 worker | Builder, only the specs touched. Each batch: only the specs of the screens it touches. Every spec at once: before a promotion to production, on the build that is promoted. Needs Postgres and `.env`. On GitHub too, most of the suite, when a pull request asks for it (below) |

- **The suite on GitHub** (`.github/workflows/browser.yml`, #877). It runs on a pull request whose
  branch is `batch-*` in this repository, or that carries the label `browser-tests`, again at each
  push to it, and blocks nothing by itself. One build is shared by 12 groups side by side, each
  with its own Postgres, `wsproxy` and Valkey and 1 worker. It has no secret and no `.env`. The
  run's summary has each group's counts and names each red, unsteady and skipped test. A red group
  keeps its traces and report for 7 days: `gh run download <run> -n traces-group-<n>`.
  - **What stays on the Mac** is one list, `MAC` in `tests/e2e/github-suite.ts`, each entry with
    its reason: a whole spec, or one test of it by its title, with the names above it where two share
    one. It is for what needs TMDB's real answers, a swipe made by Chrome's own gesture, which
    moves nothing in headless Chromium on Linux, a comparison of two frames pixel for pixel, what
    measures real time and isn't steady on a runner, and a known fault with its own ticket. Run
    those here before a merge that touches them. A test that expects a failure can need TMDB too:
    the made-up token has every read of a real title fail, so it would pass whatever the app did.
  - **One test is skipped there and isn't on the list:** *the reference id is a plain button…* in
    `selection-and-focus.spec.ts`. The build there has no Sentry address, and it needs one.
  - **A runner draws text a little differently.** It is given Arial, which it hasn't got, and its
    headless Chromium is told not to round each letter to whole pixels. A spec can still fail
    there alone by measuring while something moves, such as the page's rise (`rise-in`): wait
    for what the test claims, or ask for reduced motion.
  - **A new spec file is run on GitHub** with nothing to add. `SECONDS` there says how long each
    spec took on a runner, which the groups are balanced by; one that isn't in it counts as a
    minute. `tests/browser-suite.test.ts` fails when a spec is in neither a group nor the list, or
    when an entry names nothing.
  - **`E2E_SKIP_BUILD=1`** makes `playwright.config.ts` serve the `.next` that is there instead of
    building.
- **Scratch databases.** A database test makes its own, `msrun_<random>_<the name its file
  gives>` (`tests/support/scratch-database.ts`), so runs from several worktrees on one Postgres
  don't share one. The files of a run still go one after another. A killed run leaves its
  databases behind, and the next run to make one drops them. One that somebody is still connected
  to, say from `psql`, is left, and each database made meanwhile waits about five seconds for
  Postgres to refuse. `tests/fixtures/scratch-database/` holds the runs
  `tests/scratch-database.test.ts` starts: ones that stay until killed, and one made to fail.
- **A `53100`** (*could not resize shared memory segment*, in `docker logs mediasafe-postgres`)
  means the local Postgres ran out of shared memory, so a read fails and Library says *This did
  not load*. It is the database's limit, not a fault in the app. `docker-compose.yml` sets
  `shm_size`, and a container made before that keeps Docker's 64 MB
  (`docker exec mediasafe-postgres df -h /dev/shm` says which). Make it again with
  `docker compose -p <project> up -d postgres wsproxy`, where `<project>` is the container's
  `com.docker.compose.project` label: its data is in that project's volume. Never `down -v`.
- **Playwright's port.** `playwright.config.ts` uses `TEST_PORT` when it is set and 3100 when it
  isn't, and reuses a server already on that port. Two checkouts testing at once need different
  ports, or one tests the other's build. For a browser run against shared local Valkey, set
  `VALKEY_CACHE_PREFIX` to a run-specific prefix for the Next server.
- **The server's address.** `/api/auth` takes a POST from `BETTER_AUTH_URL`'s origin alone
  (`lib/auth-requests.ts`), and `.env` names port 3000, so `playwright.config.ts` gives the
  server it starts its own address. A server started by hand needs the same, or sign-out and
  the other POSTs are answered 403.
- **WebKit, Safari's engine.** `playwright.config.ts` has one project, Chromium, and no second
  one: that would run every test twice. `npx playwright install webkit` installs WebKit, and a
  test that needs it picks it itself, with `webkit.launch()`, then `browser.newContext` with
  `...devices["Desktop Safari"]` (or a phone's) and `baseURL`. Playwright gives that context the
  project's `use` wherever it isn't told otherwise, Chrome's user agent included, and the
  signed-in session with it. Skip the test, saying why, where `webkit.executablePath()` isn't
  there. The last test of `tests/e2e/dark-colours.spec.ts` is one to copy:
  `npx playwright test tests/e2e/dark-colours.spec.ts -g WebKit`.
- **A page's errors in WebKit** (#855). What React hands to `reportError`, such as a hydration
  mismatch (#418), reaches neither `page.on("pageerror")` nor `page.on("console")` there. Listen
  for the window's `error` event from an `addInitScript`, as the WebKit test of
  `tests/e2e/you-heatmap.spec.ts` does.
- **The crash in WebKit** (#813). `tests/e2e/webkit-crash.spec.ts` opens a title, on a phone, in
  12 fresh WebKit browsers from each of three screens, and presses a tab or back once it is
  drawn: the first press of a browser often passes. Run it after a change to the flight or to
  how a screen change is seen or ended. `document.getAnimations()` is what crashed, so lint
  refuses it in `app/`; `runningScreenChange` (`app/screen-change.ts`) says whether a screen is
  changing.
- **Screen changes in a browser.** `tests/e2e/support/view-transition.ts` stops a view
  transition's own clock at a chosen millisecond, so a slide or a fade is looked at without
  racing it. Screens slide below `lg:` alone, so a test of a slide sets a phone's viewport;
  Playwright's default, Desktop Chrome, is wider. While a screen fades or slides its content can't be hit: a locator's click waits
  and retries, scrolling as it does, so a test that stops a transition, or that cares where
  something is scrolled, presses through `page.mouse` once the target can be hit. A page just loaded
  fades in from its loading screen, so a press made through `page.mouse` after `goto` waits the
  same way. Below `lg:` a press that grows a poster into its title page runs no view
  transition, so a test of the poster morph sets a window from `lg:`. In WebKit, stop a change
  with a style (`animation-delay` and `animation-play-state`) instead, as
  `tests/e2e/slide-webkit.spec.ts` does.
- **The title page holds still.** `tests/e2e/title-still.spec.ts` holds, answers and fails each
  of a title page's three reads and reads places: nothing above the synopsis may move. Run it
  after a change to what stands there. Where it holds a save, it picks it by what the save sends
  (`libraryEntryId`), so a read made by a server action is not held with it.
- **Two accounts in one browser** (#863). `tests/e2e/page-account.spec.ts` opens two real pages
  of one context, in Chromium and WebKit, with `tests/e2e/support/two-accounts.ts`:
  `signInReader` seeds a fresh account before it signs it in, and
  `swallowStorage` keeps a page from hearing the other, for a press it hasn't noticed yet.
  `signIn(page, { as: userId })` signs an account in again. The rule itself, with no browser,
  is `tests/page-account.test.ts`.
- **Many copies of one component on a page.** A browser spec can't render React itself, because
  Playwright's JSX isn't React's. `tests/e2e/support/season-rows.tsx` renders the season bar's
  server markup under `tsx`, and `up-next-season-progress.spec.ts` puts it into the running app's
  page, under its stylesheet.
- **A tab with nothing to draw.** A browser route holds back the router's loading screen with
  the page, since the server sends both. 400 ms after the press the app then draws its own
  (`app/(signed-in)/tab-screen.tsx`, `[data-own-loading]`), or once what is open on the screen
  has closed: a dialog, a menu, a selection in Library. `holdTabs` in
  `tests/e2e/support/tabs.ts` holds, releases, drops and fails each tab's requests, and
  `stopClock` there makes those 400 ms the test's to run. Hold from before the app opens, or move
  the page's clock 6 minutes on, so that the tab has no copy. A test that holds a tab's request and
  looks at the screen behind it stops the page's clock first. `tests/e2e/tab-loading.spec.ts`
  is the example.
- **A tab's slow or failed read.** To see the router's loading screen, hold the server's read,
  with `test` from `tests/e2e/support/slow-read.ts` and its `slowRead` fixture:

  ```ts
  const read = slowRead(userId, "/library");
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await read.reached();
  await libraryLink.click();
  await expect(loading).toBeVisible();
  await read.release();                        // or read.fail(), for *This did not load*
  ```

  - `release` and `fail` wait until the server is holding the read; `read.reached()` waits for
    that alone. Each hold is used once.
  - `tests/e2e/support/slow-read.mjs`, preloaded beside the TMDB stand-in, keeps the first
    query of a GET of that tab that carries the account's id from reaching Postgres, and makes
    the account's cache lookups miss. So a tab visited before is held all the same.
  - Until a hold has caught its read, the test server answers that account's page requests
    one at a time: a queued query doesn't say which request it is for. After that they run
    as they come.
  - The session's read (`from "user"`) is let through, or the layout would wait and send no
    loading screen. A tab whose page reads nothing of its own before it draws, as Search's
    doesn't, can't be given its loading screen this way.
  - A held read takes one of the server's 10 database connections.
  - The test's end lets everything go. A test that passed with a hold that never held anything
    is failed.
  - For a press from another screen, make the hold before opening that screen. The bars
    can start the read as soon as they appear. Wait for `read.reached()` before pressing and
    for the loading screen before releasing the read.
  - A first opening or reload can be held by making the hold before `goto` or `reload`,
    then waiting for the loading screen before releasing it.
  - While a fetch ahead is held the page never goes `networkidle`. Its own fade in from its
    loading screen may still be running at `domcontentloaded`, and a transition frozen or a
    press made then meets that fade: wait for it with `settled`, as `navigation-motion.spec.ts`
    does.
  - A held account's requests are answered uncompressed. WebKit keeps back part of a gzip
    answer that hasn't ended, and a loading screen with it.
- **Tab moves at random.** `tests/e2e/tab-moves.spec.ts` checks the address, visible screen,
  coral icon and `aria-current` through overlapping tab presses, a watch, browser Back and
  reload. Run a single seed with `-g 'seed 835'`, which runs all three of its groups: the ready
  orders, the orders on tabs that aren't ready, and the WebKit one below. The ready-tab sweep
  waits for each full fetch before pressing the tabs on both bars. Set `TAB_MOVES_SHEET` to an external directory
  to save Chromium frames for a ready press, a slow read and two quick presses. A third group
  of the same seeds presses by finger and by mouse in WebKit, at rest and while a screen
  slides, and goes offline and back.
- **A tap while a screen slides.** WebKit makes no `click` of a tap that falls through the
  bar, where Chromium does. So a test of a press on the bar mid-slide taps, with
  `page.touchscreen.tap` in a context with `hasTouch`, in both engines.
- **A lost page load.** With `context.setOffline(true)`, or a route that aborts the page's own
  request, WebKit stays on the page, where Chromium shows its error page. So what a tab does
  after one is tested in WebKit (`tests/e2e/tab-loading.spec.ts`). Offline, the requests fail
  at the press, before a route can hold them: listen for `requestfailed` first. A press on a
  tab still on its way does nothing for the first 5 seconds of the move (`PRESS_AGAIN_WAIT_MS` in
  `app/loading-wait.ts`), and from then loads the tab as a new page, but not while the browser
  says it is offline. A test runs the page's clock to either side of it.
- **TMDB's live facts in a browser.** The server asks TMDB for a title page's synopsis, cast and
  watch providers, so a browser route never sees the request. `playwright.config.ts` preloads
  `tests/e2e/support/fake-tmdb.mjs` into the server it starts, and `slow-read.mjs` above. It answers where to watch for
  every film and show, and everything about one whose id is 1,900,000,000 or more, and passes
  every other request on. So a real title in a test keeps its name, synopsis and cast from TMDB,
  and is streamed nowhere. The app caches that *nowhere* for 6 hours for the account that asked, so
  a local server on the same Valkey and `VALKEY_CACHE_PREFIX` can show it a real title as not
  streaming. A server started by hand, which Playwright then reuses, needs both, as
  `playwright.config.ts` writes its `NODE_OPTIONS`, or tests that depend on either fail.
  - **It answers** the details (name, year, synopsis, genres, poster and wide picture), the
    credits, and where to watch with services, rent and buy. It has no episodes.
  - **A test asks** with `test` from `tests/e2e/support/fake-title.ts` and its `tmdb` fixture.
    Each call is a new title, so nothing cached for another test answers it:

    ```ts
    const show = tmdb({ genres: 5, synopsis: false, services: 0, rent: true, credits: "held" });
    await seedShowWithSeason(userId, { episodes: 2, watched: [], tmdbId: show.tmdbId });
    await page.goto(url, { waitUntil: "commit" });
    await show.release("credits");
    ```

    A film takes `seedFilm`'s `tmdbId`. A title that isn't in the database needs no seeding:
    open `/catalogue/film/<id>` or `/catalogue/show/<id>`.
  - **What it holds:** `genres` 0 to 5, `services` 0 to 8, `synopsis`, `cast`, `crew` and
    `backdrop` (`false` for none), `rent`, `buy`. What is left out is the full answer, with no
    rent or buy.
  - **What happens to a read** (`details`, `credits` or `providers`): answered, or `"held"`,
    `"held then fails"`, `"fails once"`, `"fails"`, `"never"`. `asked("credits")` counts the
    server's requests. `"held"` and `"held then fails"` wait for `release` however long that
    takes, then answer or fail; `"never"` ends at the app's own 8 s limit, as a failed read. For a title that isn't in the database, `details` is what the whole
    page is made from, so to hold or fail its synopsis alone, put the title in the database.
  - **The test fails, in words,** when it ends with a held read never let go, or when it passed and
    a read it chose to hold, fail or never answer was never asked for. What a test chose for the
    answers to hold isn't checked: a page that never asked for them still passes.
  - **While a read is held** the page never finishes loading, so `goto` waits for `"commit"`. While
    the page streams, React can hold a hidden second copy of a section, with a `<main>` of its
    own. So find a part by its role, inside `getByRole("main")` or not, which leaves the hidden
    copy out, or add `.filter({ visible: true })`. `locator("main …")` and `getByText` find both.
- **Where to watch, at the browser.** Tonight asks `GET /api/where-to-watch/<film|show>/<tmdbId>`
  from the browser, so a browser route sees that request and can stand in for the app's answer,
  with no TMDB behind it. `tests/e2e/support/where-to-watch.ts` does: `standInForWhereToWatch`
  answers, holds back or fails each title's request and counts how many are held at once, and
  `standInForPictures` draws every TMDB picture. By hand, on
  `page.route("**/api/where-to-watch/**", …)`:
  - **answers:** `route.fulfill({ json: { services: [{ name, logoPath }], rentOrBuy } })`;
  - **holds back:** keep the `Route` the handler is given, and `fulfill` it later. The page's
    `fetch` stays pending for up to the app's own 10 s, so a test that looks while it is held
    stops the page's clock (`page.clock`);
  - **fails:** `route.fulfill({ status: 500 })` for an error answer, or `route.abort()` for a
    request that gets none.

  A request no route catches reaches the app, whose read of TMDB the stand-in above answers: a
  title made with `tmdb(…)` as the test chose, its `providers` fates included, and any other
  title with nowhere.
  The order of the requests and the 10 s are `tests/where-to-watch-asking.test.ts`'s, with a
  fetch and a clock handed in. With `WHERE_SHEET` set to an external directory,
  `tests/e2e/tonight-where-to-watch.spec.ts` saves pictures of every state of the pick's line
  there, at 360, 390 and 1280 wide, light and dark.
- **A hold by real touch.** `tests/e2e/gestures.spec.ts`, *a hold takes no press from the
  finger that opened it*, sends touches with CDP's `Input.dispatchTouchEvent`, so Chromium makes
  the lifted finger's `mousedown` and `click` itself. It sends no `contextmenu` for a long press:
  the test of Android's dispatches one. `tests/refuse-this-press.test.ts` is the same rule with
  no browser.
- **The watch store at random.** `tests/watch-marks-random.test.ts` presses the real store and
  compares it with a fake server that keeps rows (`tests/support/fake-watch-server.ts`). It needs no
  database or browser. `WATCH_STORE_SEED=<n>` runs one seed. The test draws bulk marks, a second
  one lost among them, requests that never reach the server, and saves that commit before their
  answers are lost. It checks the watch named by *Undo* and its retry, and compares the alerts
  and counts after each step. It presses *Stop watching* and *Start again* too. The same file plays every short
  order of *Rewatch*, *Undo*, *Unwatch*, *Mark season* and *Try again* on one episode. It plays longer
  ones after a lost mark that was pressed again and undone.
- **A setting's message at random** (#848, #850). `tests/newest-change.test.ts` presses
  `errors/newest-change.ts` against a server in memory whose answers come back late and in any
  order, with no database or browser. It compares what a screen shows, and which messages
  stand, with what the server holds, over a setting, *Last watched* and a list's name, with
  its *Cancel* and a name another list has. It also orders adds, take-offs, Undo, moves,
  renames, selection retries and deletes across late answers, and a title's place in the library
  from a Search row, its own page and its removal (#861). `CHANGE_SEED=<n>` runs one seed, and a
  failure prints its steps. `tests/e2e/newest-change.spec.ts` holds Settings' saves at the browser,
  and keeps to digests of the two secret links. `tests/e2e/list-newest-change.spec.ts` holds a
  list's saves the same way, from whichever page sends them. With `LIST_SHEET` set to an
  external directory, it saves pictures of the rename form as *Try again* opens it there, at
  390 and 1280 wide, light and dark. `tests/e2e/list-add-retry.spec.ts` drops adds and
  list creations and tries their messages after newer list writes.
  `tests/e2e/list-move-delete-retry.spec.ts` drops a delete reply after the save and checks
  that newer moves and renames take away the older messages. `tests/e2e/lost-add-retry.spec.ts`
  does the same for a lost add, *Seen it all* or *Not started* after a removal; its Search tests
  need a real TMDB token.
- **Tonight at random.** `tests/tonight-screen.test.ts` presses the real store over
  `tonight-screen.ts`, using individual watches from the same fake server, with no database
  or browser. It opens and closes *Been a while* too, and makes time choices over episodes of
  several lengths. What is put away goes through the app's own store and a cookie of the test's,
  which every third seed refuses, and the page is left and come back to.
  `tests/e2e/tonight-order.spec.ts` presses the screen itself, with saves held and lost and the
  page's clock stopped. Both press *Not tonight*, *Bring back* and the shared message's *Undo*.
  `TONIGHT_SEED=<n>` runs one seed of either, and a failure prints its presses.
  `tests/tonight-screen.test.ts` also plays every short order of mark, hold's end, save and time
  choice over one row and the pick.
- **A stroke retried from its alert.** With `UNDO_SCREENSHOTS` set to an external directory,
  `tests/e2e/gestures.spec.ts` saves the failure, pending retry, returned Undo, result after Undo,
  and a newer press's bar at phone and desktop widths.
- **Watch saves that lose their answer.** The random store test compares the last confirmed
  rows for an episode until a later save answers for it. It checks the persisted watch count
  even during that gap. The Postgres races in `tests/watch-idempotency.test.ts` hold one write
  open while the other runs on another connection. In `tests/e2e/gestures.spec.ts`,
  `WATCH_742_SCREENSHOTS` saves the focused cases at phone and desktop widths.
- **Undo retried after a dropped reply.** The browser holds and commits a menu *Undo*, drops its
  reply, and activates *Try again* with the keyboard. It checks which watch was sent both times,
  where focus lands, and the count on reload. `WATCH_797_SCREENSHOTS` saves the five states at
  phone and desktop widths to an external directory.
- **Undo on Tonight.** `tests/undo-place.test.ts` sweeps the rule that keeps the shared
  message off the pick's buttons. `tests/e2e/tonight-undo.spec.ts` resizes a page under it, in
  Chromium and WebKit, and holds where the keyboard goes. With `UNDO_SHEET` set to an external
  directory, it saves the message in each of its places there, at 390 and 1280 wide, light and
  dark.
- **The message's look.** `tests/e2e/undo-message.spec.ts` raises every kind of message and
  measures it: its words and poster, both buttons at four widths, and its motion. In WebKit and
  Chromium it stops the slide at a chosen millisecond and presses the message, its words and the
  tabs, and by real touch it lifts a finger off something else than it came down on. With `MESSAGE_SHEET` set to an external directory, it saves every kind there, in
  WebKit at 390 by 844 and by 664 and in Chromium at 1360, light and dark.
- **Not tonight.** `tests/tonight-put-away.test.ts` passes an explicit clock and zone through
  midnight, 05:00 and both clock changes. `tests/e2e/tonight-put-away.spec.ts` covers the first
  HTML, two tabs, an open page crossing 05:00, cookie refusal and focus. With `PUT_AWAY_SHEET`
  set to an external directory, it saves the card, the message, the put-away line, the all-away
  panel and the no-more-films panel at 390 and 1280 wide, light and dark.
- **Tonight's rows.** `tests/e2e/up-next-rows.spec.ts` checks them at several widths and browser
  fonts. With `ROW_SHEET` set to an external directory, it saves pictures of the rows, a held one,
  a finish line and the loading screen there, at 390 and 1280 wide, light and dark.
- **Been a while.** `tests/e2e/tonight-been-a-while.spec.ts` opens and closes it, leaves for a
  title and comes back, and closes it during holds with saves held and lost. With `BEEN_SHEET`
  set to an external directory, it saves pictures of it closed, open and with one row there, at
  390 and 1280 wide, light and dark.
- **The time choice.** `tests/e2e/tonight-time-choice.spec.ts` chooses, holds saves with the
  page's clock stopped, and checks the toss, the closing row, what stands when nothing fits, the
  keyboard and the loading screen. It checks each choice's focus ring in Chromium and WebKit,
  where a press by mouse or finger scrolls nothing. With `TIME_SHEET` set to an external
  directory, it saves pictures of each choice and of nothing fitting, at 320, 390 and 1280 wide,
  light and dark, of the loading screen at 390 and 1280, and of the focused choices at 320, 360
  and 1280.
- **Tonight's dates.** `tests/e2e/tonight-coming-up.spec.ts` checks where *Coming up* stands on
  Tonight, its keyboard order and a long name. With `TONIGHT_DATES_SHEET` set to an external
  directory, it saves pictures of it with five rows, one row and a long name, on the empty
  Tonight and on the loading screen, at 390, 1280 and 1360 wide, light and dark.
- **Title state.** `tests/e2e/title-state-menu.spec.ts` opens the state menu at five widths
  and runs five seeded write sequences, comparing each answered press with a fresh tab.
  With `TITLE_STATE_SHEET` set to an external directory, the width sweep saves the open
  and closed menu at 390 and 1360 pixels there.
- **A picture that didn't load.** `tests/e2e/broken-picture.spec.ts` fails TMDB's pictures and
  the account's at the browser, mostly in WebKit, which draws a mark for a broken one. A spec
  that looks for a fixture's `<img>` has to answer it with a picture: its file isn't on TMDB,
  and one that fails is taken away.
- **Counting the pictures a screen asks for.** The tabs are fetched ahead and ask for posters
  of their own, some at the same addresses. Drop them with `holdTabs`
  (`tests/e2e/support/tabs.ts`), as `fetchNoTab` in `broken-picture.spec.ts` does.
- **The reference id in a browser.** The app shows one only when it can report to Sentry, so
  `tests/e2e/selection-and-focus.spec.ts` skips that test unless
  `NEXT_PUBLIC_SENTRY_DSN` is set, for the build and the run alike. A DSN that points nowhere
  will do: `http://e2e@localhost:<port>/1`. A failed read on the server also needs `SENTRY_DSN`
  when the server starts, or it has no id.
- **CI** (`ci.yml`; the browser suite is `browser.yml`, above): typecheck, lint, build, route manifest, fixture archive, conversion mapping,
  corners, cache handler, squawk, the colour and timing rules (`tests/contrast.test.ts`,
  `tests/motion-timing.test.ts`), which need no database, and the sign-in gate
  (`tests/proxy.test.ts`), which needs none either. **It does not run the full suite, so the
  batch's own full run is the proof**, and its result goes on the batch PR. A builder runs the tests
  its ticket names or touches.
- **TMDB.** The import tests in `tests/e2e/error-treatment.spec.ts` send a file to the server,
  which looks each title up on TMDB, and the search and unowned-title tests in
  `tests/e2e/signed-out.spec.ts` read from it. They need `TMDB_READ_ACCESS_TOKEN` in `.env`.
  Specs that use the stand-in above (`tests/e2e/support/fake-title.ts`) need it set too, to any
  value but an empty one: the server throws without it before it asks (`bearerToken` in
  `tmdb/catalogue.ts`). On GitHub the token is one that isn't real (`test-…`): tests that skip
  on such a token are counted as skipped there.
- No test carries a timing or heavy-rendering tag.

## States to try a screen change in

- A ticket that changes a screen names the states that apply.
- The builder tries those before the push, and says in the PR what was seen in each. Where the
  ticket names none, the builder picks them from the list.
- It is a list to choose from, not a full matrix: a state the change cannot affect is left out.

| State | What it caught in #638 | Already set up in `tests/e2e/` |
|---|---|---|
| A scrolled page, on both sides of a change | The app's back button made the screen jump (#685) | `navigation-motion.spec.ts`, *…leaves a scrolled screen where it was* |
| A slow read, and a slow save | A blank loading screen (#685); a heading that faded in twice (#684) | Read: a tab's, `slowRead` (above); a title page's TMDB reads, `tmdb-stand-in.spec.ts`. Save: `holdWrites` in `tonight-toss.spec.ts` |
| Keyboard focus, not only the mouse | A moving fill hid the words of other options (#672) | `selection-and-focus.spec.ts`, *the fill passes under the words of the options between* |
| 1024 and 1280 wide, as well as 390 and 1360 | Coming up scrolled sideways by 2px (#677) | `selection-and-focus.spec.ts`, *Coming up's list never makes the page scroll sideways* |
| A title whose text is taller than its poster, on a phone | The loading screen drew the poster 29px above the page, and a growing poster jumped (#699) | `poster-grow.spec.ts`, *…one place, and the copy never goes back* |
| A finished, a dropped and a no-artwork title | A tick and a half-transparent poster that snapped at the landing (#686) | Film: `seedFilm` in `support/fixture-film.ts`. Show: `seedShowWithSeason` in `support/fixture-library.ts`. No artwork: `poster-grow.spec.ts` sets `posterPath: null` |
| A long name with one very long word, and a browser font set larger or smaller | A word ran out of a dialog; a smaller font broke a size floor (#664) | Long word: `type.spec.ts`. A font set larger and smaller: `type.spec.ts`, *at 390 with the browser's font set larger and smaller*, which sets it through Chromium's DevTools protocol (`Page.setFontSizes`), so `rem` and `lg:` follow it. A larger one too: `title-place.spec.ts`, *the poster has one place…* |

## Heavy commands

`next build`, Playwright and the whole Vitest suite go through `heavy`
(`~/.claude/scripts/mac/heavy`), which queues them behind other heavy jobs on the machine.

## A new worktree

It has no dependencies and no `.env`. Run `npm ci`, then copy the clone's `.env`, which points at
the local database. **Never copy `.env.development.local`: it points at a remote one.**
