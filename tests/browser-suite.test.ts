import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  GROUPS,
  MAC,
  playwrightArgs,
  specFiles,
  split,
  summary,
  type Report,
} from "./e2e/github-suite";

/**
 * The browser suite on GitHub (#877): which spec runs in which group, what stays on the Mac,
 * and what the run's summary says. No database and no browser.
 */

const SPECS = path.join(__dirname, "e2e");
const whole = MAC.filter((left) => left.test === undefined);
const single = MAC.filter((left) => left.test !== undefined);

const made: string[] = [];
afterEach(() => {
  for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the groups", () => {
  test("every spec is in exactly one group or on the Mac's list", () => {
    const files = specFiles(SPECS);
    const groups = split(files, MAC);
    const ran = groups.flat();

    expect(files.length).toBeGreaterThan(GROUPS);
    expect(groups).toHaveLength(GROUPS);
    expect(groups.filter((group) => group.length === 0)).toEqual([]);
    for (const file of files) {
      const places = ran.filter((other) => other === file).length;
      const left = whole.filter((entry) => entry.spec === file).length;
      expect({ file, places: places + left }).toEqual({ file, places: 1 });
    }
    // Nothing is run that isn't there, and nothing is left that isn't.
    expect([...ran, ...whole.map((entry) => entry.spec)].sort()).toEqual([...files].sort());
    for (const entry of single) expect(files).toContain(entry.spec);
    for (const entry of MAC) expect(entry.why.trim()).not.toBe("");
  });

  test("a spec file in a folder of its own is found, and one nobody timed is run", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "specs-"));
    made.push(directory);
    mkdirSync(path.join(directory, "deep"));
    writeFileSync(path.join(directory, "deep", "new.spec.ts"), "");
    writeFileSync(path.join(directory, "helper.ts"), "");

    const files = specFiles(directory);

    expect(files).toEqual(["deep/new.spec.ts"]);
    expect(split(files, []).flat()).toEqual(["deep/new.spec.ts"]);
  });

  test("the long specs are spread out before the short ones", () => {
    const files = ["a.spec.ts", "b.spec.ts", "c.spec.ts", "d.spec.ts"];
    const seconds = { "a.spec.ts": 10, "b.spec.ts": 500, "c.spec.ts": 480, "d.spec.ts": 30 };

    expect(split(files, [], seconds, 2)).toEqual([
      ["a.spec.ts", "b.spec.ts"],
      ["c.spec.ts", "d.spec.ts"],
    ]);
  });

  test("Playwright is given every test but those on the Mac's list", () => {
    const list = (args: string[]) =>
      execFileSync("npx", ["playwright", "test", "--list", ...args], {
        cwd: path.join(__dirname, ".."),
        encoding: "utf8",
      })
        .split("\n")
        .filter((line) => line.includes("›"))
        .map((line) => line.trim());
    const all = list([]);
    const given = list(playwrightArgs(split(specFiles(SPECS), MAC).flat(), MAC));

    const leftBehind = all.filter((line) => !given.includes(line));
    const expected = all.filter((line) => {
      const [, at, ...titles] = line.split(" › ");
      const file = (at ?? "").split(":")[0]!;
      return (
        whole.some((entry) => entry.spec === file) ||
        single.some((entry) => entry.spec === file && entry.test === titles.at(-1))
      );
    });
    expect(leftBehind).toEqual(expected);
    // An entry that names no test is stale.
    for (const entry of single) {
      expect(leftBehind.filter((line) => line.endsWith(`› ${entry.test}`))).not.toEqual([]);
    }
  }, 120_000);
});

describe("the summary", () => {
  const one = (title: string, status: "expected" | "unexpected" | "flaky" | "skipped") => ({
    title,
    tests: [{ status, expectedStatus: status === "skipped" ? "skipped" : "passed" }],
  });
  const report = (specs: ReturnType<typeof one>[], errors: string[] = []): Report => ({
    suites: [
      {
        title: "a.spec.ts",
        specs: [],
        suites: [{ title: "on a phone", specs }],
      },
    ],
    errors: errors.map((message) => ({ message })),
    stats: { duration: 90_000 },
  });
  const green = () => report([one("opens", "expected")]);

  test("counts each group and names the red, the unsteady and the skipped", () => {
    const { markdown, ok } = summary(
      [
        report([
          one("opens", "expected"),
          one("closes", "unexpected"),
          one("waits", "flaky"),
          one("sleeps", "skipped"),
        ]),
        green(),
      ],
      [{ spec: "z.spec.ts", why: "needs TMDB" }],
    );

    expect(ok).toBe(false);
    expect(markdown).toContain("| 1 | 1 | 1 | 1 | 1 | 1.5 |");
    expect(markdown).toContain("| 2 | 1 | 0 | 0 | 0 | 1.5 |");
    const part = (heading: string) => markdown.split(`### ${heading}`)[1]!.split("###")[0]!;
    expect(part("Red")).toContain("a.spec.ts › on a phone › closes");
    expect(part("Red")).not.toContain("waits");
    expect(part("Passed the second time")).toContain("a.spec.ts › on a phone › waits");
    expect(part("Left on the Mac")).toContain("z.spec.ts: needs TMDB");
    expect(part("Skipped")).toContain("a.spec.ts › on a phone › sleeps");
  });

  test("a test that never got to run is not said to be skipped on purpose", () => {
    const never = { title: "waits its turn", tests: [{ status: "skipped" as const, expectedStatus: "passed" }] };
    const { markdown } = summary([report([one("sleeps", "skipped"), never])], []);

    const part = (heading: string) => markdown.split(`### ${heading}`)[1]!.split("###")[0]!;
    expect(part("Did not run")).toContain("waits its turn");
    expect(part("Skipped")).not.toContain("waits its turn");
    expect(part("Did not run")).not.toContain("sleeps");
  });

  test("an unsteady test doesn't make the run red", () => {
    expect(summary([report([one("waits", "flaky")])], []).ok).toBe(true);
  });

  test("a group that gave no results is red, and said to be", () => {
    const { markdown, ok } = summary([green(), null], []);

    expect(ok).toBe(false);
    expect(markdown).toContain("Group 2 gave no results");
  });

  test("an error outside any test is red, with its first line", () => {
    const { markdown, ok } = summary(
      [report([], ["\u001b[31mError: the server did not start\u001b[39m\n    at stack"])],
      [],
    );

    expect(ok).toBe(false);
    expect(markdown).toContain("Group 1: Error: the server did not start");
    expect(markdown).not.toContain("at stack");
  });

  test("a group that ran no test at all is red", () => {
    expect(summary([report([])], []).ok).toBe(false);
  });

  test("markup in a test's name is shown as it is written", () => {
    const { markdown } = summary([report([one("draws <main> | **bold**", "unexpected")])], []);

    expect(markdown).toContain("` a.spec.ts › on a phone › draws <main> | **bold** `");
  });
});

describe("the command line", () => {
  const script = (...args: string[]) =>
    spawnSync("npx", ["tsx", path.join(SPECS, "github-suite.ts"), ...args], { encoding: "utf8" });

  // Playwright given no file runs every one.
  test.each(["0", String(GROUPS + 1), "", "two"])("group %j runs nothing and fails", (group) => {
    const run = script("run", group);

    expect(run.status).toBe(1);
    expect(run.stderr).toContain("There is no group");
    expect(run.stdout).toBe("");
  }, 60_000);

  test("a report cut off by a killed run counts as none", () => {
    const directory = mkdtempSync(path.join(tmpdir(), "reports-"));
    made.push(directory);
    writeFileSync(path.join(directory, "group-1.json"), '{"suites": [{"title": "a.sp');

    const run = script("summary", directory);

    expect(run.status).toBe(1);
    expect(run.stdout).toContain("Group 1 gave no results");
    expect(run.stdout).toContain(`Group ${GROUPS} gave no results`);
  }, 60_000);
});
