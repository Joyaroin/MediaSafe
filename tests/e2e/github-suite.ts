/**
 * The browser suite on GitHub (`.github/workflows/browser.yml`, #877): what stays on the Mac,
 * how the rest is split into groups, and what the run's summary says.
 *
 *   tsx tests/e2e/github-suite.ts matrix          the group numbers, for the workflow's matrix
 *   tsx tests/e2e/github-suite.ts run <group>     runs that group with Playwright
 *   tsx tests/e2e/github-suite.ts summary <dir>   the summary of `<dir>/group-<n>.json`
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * What GitHub doesn't run: it stays on the Mac. With `test`, that one test of the spec, by its
 * title, with the names above it (`WebKit › …`) where another shares the title; without, the
 * whole spec. A spec file that isn't here is run on GitHub.
 */
export interface Left {
  readonly spec: string;
  readonly test?: string;
  readonly why: string;
}

const TMDB = "needs TMDB's real answers";
/* Chrome's `Input.synthesizeScrollGesture` left all three at 0 on a runner, where the keys and
   `Input.dispatchTouchEvent` move and press as on a Mac. */
const SWIPE = "Chrome's made-up swipe moves nothing in headless Chromium on Linux";

/* The two frames it compares look the same, and differ at the edges of the letters alone:
   a runner draws without a graphics card, and the transition's picture of the text comes
   out a little off. 86 and 94 of 255 where the most allowed is 24. */
const PIXELS = "compares two frames pixel for pixel, and a runner draws text differently";

export const MAC: readonly Left[] = [
  ...["on a phone", "from `lg:`"].map((from) => ({
    spec: "navigation-motion.spec.ts",
    test: `${from} the first frame of the app's back button leaves a scrolled screen where it was`,
    why: PIXELS,
  })),
  { spec: "search-idle.spec.ts", why: TMDB },
  { spec: "search-names.spec.ts", why: TMDB },
  ...[
    "adding from search",
    "Seen it, on a search row",
    "taking Seen it back, on a search row",
    "Add, on a title not owned",
    "I've seen it, on a title not owned",
  ].map((test) => ({ spec: "signed-out.spec.ts", test, why: TMDB })),
  ...[
    "Import: a request that never arrives stops the run, in the first chunk, a later one and on Try again",
    "Import: an answer lost after the server saved it stops the run, and Try again writes nothing twice",
    "Import: a refused chunk says the same sentence",
    "Import: a session the server has ended goes to sign-in, with no failure and no report",
    "Import: a cookie that is gone goes to sign-in, keeping the chunk already saved",
  ].map((test) => ({ spec: "error-treatment.spec.ts", test, why: TMDB })),
  { spec: "coral-meaning.spec.ts", test: "Search's coral Add pill gets darker under a pointer on its target", why: TMDB },
  ...[
    "a lost add from an earlier search is not tried after a later add and removal",
    "a lost Seen it all goes when its title is removed",
    "a lost Not started goes when its title is removed",
  ].map((test) => ({ spec: "lost-add-retry.spec.ts", test, why: TMDB })),
  { spec: "one-app.spec.ts", test: "one search finds films and shows together, in two groups", why: TMDB },
  { spec: "title-credits.spec.ts", test: "the cast row scrolls by touch and by keyboard", why: SWIPE },
  { spec: "title-credits.spec.ts", test: "a line that does not fit scrolls by touch and by keyboard", why: SWIPE },
  { spec: "tonight-not-started.spec.ts", test: "a swipe moves the shelf, and it keeps its place after a title and back", why: SWIPE },
];

export const GROUPS = 12;

/**
 * How long each spec took on a runner, in seconds, to balance the groups by. One that isn't
 * here counts as `UNTIMED`.
 */
export const SECONDS: Readonly<Record<string, number>> = {
  "auth-no-answer.spec.ts": 71,
  "auth-route.spec.ts": 38,
  "broken-picture.spec.ts": 64,
  "calendar-feed.spec.ts": 36,
  "coming-up-list.spec.ts": 16,
  "coming-up-week.spec.ts": 84,
  "coral-meaning.spec.ts": 12,
  "dark-colours.spec.ts": 10,
  "empty-tonight-coming-up.spec.ts": 10,
  "error-treatment.spec.ts": 93,
  "gestures.spec.ts": 273,
  "last-watched.spec.ts": 8,
  "library-sections.spec.ts": 13,
  "list-newest-change.spec.ts": 63,
  "lists-empty-state.spec.ts": 2,
  "navigation-motion.spec.ts": 62,
  "newest-change.spec.ts": 70,
  "one-app.spec.ts": 27,
  "page-account.spec.ts": 300,
  "pending-hold.spec.ts": 4,
  "poster-glow.spec.ts": 51,
  "poster-grow.spec.ts": 122,
  "poster-morph.spec.ts": 10,
  "search-fold.spec.ts": 2,
  "selection-and-focus.spec.ts": 67,
  "selection-swap.spec.ts": 2,
  "signed-out.spec.ts": 143,
  "slide-webkit.spec.ts": 46,
  "slow-read.spec.ts": 9,
  "state-labels.spec.ts": 7,
  "tab-loading.spec.ts": 55,
  "tab-moves.spec.ts": 173,
  "tab-ready.spec.ts": 35,
  "tick-draw.spec.ts": 28,
  "title-backdrop.spec.ts": 22,
  "title-credits.spec.ts": 68,
  "title-from-search.spec.ts": 4,
  "title-hero-recede.spec.ts": 2,
  "title-place.spec.ts": 123,
  "title-seasons.spec.ts": 29,
  "title-state-menu.spec.ts": 128,
  "title-still.spec.ts": 65,
  "title-tint.spec.ts": 53,
  "tmdb-stand-in.spec.ts": 29,
  "tonight-been-a-while.spec.ts": 54,
  "tonight-card.spec.ts": 100,
  "tonight-coming-up.spec.ts": 28,
  "tonight-not-started.spec.ts": 20,
  "tonight-order.spec.ts": 40,
  "tonight-put-away.spec.ts": 33,
  "tonight-time-choice.spec.ts": 76,
  "tonight-toss.spec.ts": 87,
  "tonight-undo.spec.ts": 105,
  "tonight-where-to-watch.spec.ts": 23,
  "type.spec.ts": 68,
  "undo-message.spec.ts": 171,
  "unowned-seasons.spec.ts": 8,
  "up-next-featured.spec.ts": 10,
  "up-next-finish-moment.spec.ts": 3,
  "up-next-motion.spec.ts": 10,
  "up-next-restart.spec.ts": 3,
  "up-next-row-season-count.spec.ts": 17,
  "up-next-rows.spec.ts": 42,
  "up-next-season-progress.spec.ts": 51,
  "up-next-undo-remark.spec.ts": 4,
  "webkit-crash.spec.ts": 180,
  "you-figures-count.spec.ts": 5,
  "you-heatmap.spec.ts": 7,
  "you-start-again.spec.ts": 3,
};

const UNTIMED = 60;

/** Every `*.spec.ts` under `directory`, as `playwright.config.ts`'s `testMatch` finds them. */
export function specFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".spec.ts"))
    .map((file) => file.split(path.sep).join("/"))
    .sort();
}

/** The longest first, each into the group with the least so far. */
export function split(
  files: readonly string[],
  mac: readonly Left[],
  seconds: Readonly<Record<string, number>> = SECONDS,
  count: number = GROUPS,
): string[][] {
  const took = (file: string) => seconds[file] ?? UNTIMED;
  const left = new Set(mac.filter((entry) => entry.test === undefined).map((entry) => entry.spec));
  const groups = Array.from({ length: count }, () => ({ files: [] as string[], seconds: 0 }));
  for (const file of files
    .filter((file) => !left.has(file))
    .sort((a, b) => took(b) - took(a) || a.localeCompare(b))) {
    const least = groups.reduce((best, group) => (group.seconds < best.seconds ? group : best));
    least.files.push(file);
    least.seconds += took(file);
  }
  return groups.map((group) => group.files.sort());
}

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** What `playwright test` is given for these specs, but for the single tests left on the Mac. */
export function playwrightArgs(files: readonly string[], mac: readonly Left[]): string[] {
  const args = files.map((file) => `/tests/e2e/${escaped(file)}$`);
  // Playwright matches against "<project> <file> <describes> <title>".
  const left = mac.flatMap((entry) =>
    entry.test === undefined
      ? []
      : [` ${escaped(entry.spec)} (.* )?${escaped(entry.test.replaceAll(" › ", " "))}$`],
  );
  return left.length === 0 ? args : [...args, "--grep-invert", left.join("|")];
}

/** As much of Playwright's JSON report as the summary reads. */
export interface Report {
  readonly suites: readonly Suite[];
  readonly errors: readonly { readonly message?: string }[];
  readonly stats: { readonly duration: number };
}

interface Suite {
  readonly title: string;
  readonly suites?: readonly Suite[];
  readonly specs: readonly {
    readonly title: string;
    readonly tests: readonly { readonly status: string; readonly expectedStatus: string }[];
  }[];
}

/** Each test's full name, with how it ended. */
function tests(suites: readonly Suite[], above: readonly string[] = []) {
  const found: { name: string; status: string; expected: string }[] = [];
  for (const suite of suites) {
    const titles = [...above, suite.title];
    for (const spec of suite.specs) {
      for (const test of spec.tests) {
        found.push({
          name: [...titles, spec.title].join(" › "),
          status: test.status,
          expected: test.expectedStatus,
        });
      }
    }
    found.push(...tests(suite.suites ?? [], titles));
  }
  return found;
}

/** A name as code, so that markup in it is shown as written. */
function asCode(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence} ${text.replace(/\s+/g, " ")} ${fence}`;
}

/** An error's first line, without the terminal's colours. */
function firstLine(message: string): string {
  return message.replace(/\u001b\[[0-9;]*m/g, "").trim().split("\n")[0] ?? "";
}

/**
 * The run's summary, and whether it is green. `reports` has one entry for each group in order,
 * `null` for a group that gave none.
 */
export function summary(
  reports: readonly (Report | null)[],
  mac: readonly Left[],
): { markdown: string; ok: boolean } {
  const table = [
    "| Group | Passed | Failed | Unsteady | Skipped | Minutes |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  const red: string[] = [];
  const unsteady: string[] = [];
  const skipped: string[] = [];
  const unrun: string[] = [];

  reports.forEach((report, at) => {
    const group = at + 1;
    if (report === null) {
      table.push(`| ${group} | – | – | – | – | – |`);
      red.push(`Group ${group} gave no results: see its log.`);
      return;
    }
    const ran = tests(report.suites);
    const of = (status: string) => ran.filter((test) => test.status === status);
    const failed = of("unexpected");
    table.push(
      `| ${group} | ${of("expected").length} | ${failed.length} | ${of("flaky").length} | ` +
        `${of("skipped").length} | ${(report.stats.duration / 60_000).toFixed(1)} |`,
    );
    red.push(...failed.map((test) => asCode(test.name)));
    unsteady.push(...of("flaky").map((test) => asCode(test.name)));
    for (const test of of("skipped")) {
      (test.expected === "skipped" ? skipped : unrun).push(asCode(test.name));
    }
    for (const error of report.errors) {
      red.push(`Group ${group}: ${firstLine(error.message ?? "an error with no message")}`);
    }
    if (ran.length === 0 && report.errors.length === 0) {
      red.push(`Group ${group} ran no test.`);
    }
  });

  const section = (heading: string, lines: readonly string[]) => [
    "",
    `### ${heading}`,
    "",
    ...(lines.length === 0 ? ["None."] : lines.map((line) => `- ${line}`)),
  ];
  const markdown = [
    "## Browser suite",
    "",
    ...table,
    ...section("Red", red),
    ...section("Passed the second time (unsteady)", unsteady),
    ...section(
      "Left on the Mac",
      mac.map((entry) =>
        entry.test === undefined
          ? `${entry.spec}: ${entry.why}`
          : `${entry.spec} › ${entry.test}: ${entry.why}`,
      ),
    ),
    ...section("Skipped", skipped),
    // After a failure in a spec whose tests run in order, or a run that was cut off.
    ...section("Did not run", unrun),
    "",
  ].join("\n");
  return { markdown, ok: red.length === 0 };
}

function main(command: string | undefined, argument: string | undefined): number {
  const root = path.join(import.meta.dirname, "..", "..");
  const groups = () => split(specFiles(import.meta.dirname), MAC);

  if (command === "matrix") {
    console.log(JSON.stringify(Array.from({ length: GROUPS }, (_, at) => at + 1)));
    return 0;
  }
  if (command === "run") {
    const files = groups()[Number(argument) - 1];
    // Playwright given no file runs every one.
    if (files === undefined || files.length === 0) {
      console.error(`There is no group ${argument} with a spec in it.`);
      return 1;
    }
    console.log(files.join("\n"));
    const run = spawnSync(
      "npx",
      [
        "playwright",
        "test",
        ...playwrightArgs(files, MAC),
        "--reporter=line,html,json",
        // Ends a hang while there is still time to say which test it was.
        "--global-timeout=1500000",
      ],
      { cwd: root, stdio: "inherit" },
    );
    return run.status ?? 1;
  }
  if (command === "summary" && argument !== undefined) {
    const reports = Array.from({ length: GROUPS }, (_, at): Report | null => {
      const file = path.join(argument, `group-${at + 1}.json`);
      if (!existsSync(file)) return null;
      const text = readFileSync(file, "utf8");
      // A report cut off by a killed run isn't one.
      return text.trimEnd().endsWith("}") ? (JSON.parse(text) as Report) : null;
    });
    const { markdown, ok } = summary(reports, MAC);
    console.log(markdown);
    return ok ? 0 : 1;
  }
  console.error("matrix | run <group> | summary <directory>");
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv[2], process.argv[3]);
}
