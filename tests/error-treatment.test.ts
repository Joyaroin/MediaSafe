import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { DESTRUCTIVE_BUTTON, ERROR_BUTTON, SECONDARY_BUTTON } from "@/app/buttons";
import RootFailure from "@/app/global-error";
import { ReadFailure } from "@/errors/read-failure";
import { ERROR_RECOVERY, ERROR_RECOVERY_COMPACT, GHOST_RECOVERY } from "@/errors/recovery-buttons";
import { ReferenceLine } from "@/errors/reference-line";
import { SignInFailure } from "@/errors/sign-in-failure";
import { StandaloneSignInInstruction } from "@/errors/standalone-sign-in-instruction";
import { writeFailures } from "@/errors/write-failure";
import { WriteFailureToasts } from "@/errors/write-failure-toast";

/**
 * What an error looks like (spec #638, section 3; #641): a `danger` line, a warning sign
 * hidden from screen readers, words in `text`, and a solid `text` button for its own
 * *Try again*. The resolved colours, and the failures that only appear after a press, are
 * held in `tests/e2e/error-treatment.spec.ts`.
 */

/** `global-error.tsx` imports the font loader, which only the Next build can resolve. */
vi.mock("@/app/fonts", () => ({ fontVariables: "" }));
/** Server actions reach the database and TMDB; nothing drawn here calls one. */
vi.mock("@/app/(signed-in)/import/actions", () => ({ applyImportChunkAction: vi.fn() }));
vi.mock("@/app/(signed-in)/library/title-detail-actions", () => ({
  titleCastAndCrewAction: vi.fn(),
  titleSynopsisAction: vi.fn(),
  titleWhereToWatchAction: vi.fn(),
}));

const { ImportPhase } = await import("@/app/(signed-in)/import/import-surface");
const { SynopsisFactSection } = await import("@/app/(signed-in)/library/live-title-facts");
const { WhereToWatchLine } = await import("@/app/(signed-in)/library/title-credits");

const noop = () => {};

/** The `<svg>` the warning sign draws, by the mark it carries. */
const signs = (markup: string) => markup.match(/<svg[^>]*data-warning-sign[^>]*>/g) ?? [];

/** The class list of the `<button>` whose words are `name`. */
function buttonClass(markup: string, name: string): string | undefined {
  return markup.match(new RegExp(`<button[^>]*class="([^"]*)"[^>]*>${name}</button>`))?.[1];
}

/** Solid `text` with `ground` words, and no coral: what an error's own button wears. */
function expectSolidText(classes: string | undefined): void {
  expect(classes).toMatch(/(?<![\w:-])bg-text text-ground(?![\w-])/);
  expect(classes).not.toMatch(/accent|danger/);
}

/** The treatment every error surface shares: the line, one hidden sign, and no danger text. */
function expectError(markup: string): void {
  expect(markup).toContain("danger-line");
  expect(markup).not.toContain("hair-line");
  expect(signs(markup)).toHaveLength(1);
  expect(signs(markup)[0]).toContain('aria-hidden="true"');
  expect(signs(markup)[0]).toContain("stroke-danger");
  expect(markup).not.toContain("text-danger");
}

const importPhase = (phase: Parameters<typeof ImportPhase>[0]["phase"]) =>
  createElement(ImportPhase, { phase, onChoose: noop, chooseAgain: noop, retry: noop });

const RUN = { totalTitles: 2, titlesAdded: 1, watchesAdded: 1, abandonedAdded: 0 };

describe("an error has a danger line, a sign and text words", () => {
  it.each<[string, ReactElement, string]>([
    ["a failed read", createElement(ReadFailure, { reference: null, retry: noop }), "This did not load"],
    ["a failed sign-in", createElement(SignInFailure, { reference: null }), "That did not sign you in"],
    [
      "a file import could not read",
      importPhase({ kind: "invalid", message: "Not one.", reference: null }),
      "This file could not be read",
    ],
    [
      "a stopped import",
      importPhase({ kind: "halted", reference: null, skipped: [], ...RUN }),
      "The import stopped",
    ],
    [
      "part of a title's page that did not load",
      createElement(SynopsisFactSection, {
        kind: "show",
        tmdbId: 1,
        initial: { ok: false, reference: null },
      }),
      "This did not load",
    ],
  ])("%s", (_, element, words) => {
    const markup = renderToStaticMarkup(element);

    expectError(markup);
    expect(markup).toContain(words);
  });

  it("the lost-write toast", () => {
    const raised = writeFailures.raise({ title: "Severance", reference: null, retry: noop });
    const markup = renderToStaticMarkup(createElement(WriteFailureToasts));
    raised.resolve();

    expectError(markup);
    expect(markup).toContain("That did not save");
  });

  /**
   * The failures that appear only after a press cannot be drawn here, so this holds the
   * source: each panel a file draws in the failure treatment has a sign in it.
   */
  it("every file that draws the failure panel draws a sign in each one", () => {
    const root = join(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (name.endsWith(".tsx")) files.push(path);
      }
    };
    walk(join(root, "app"));
    walk(join(root, "errors"));

    const drawn = files
      .map((path) => {
        const source = readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
        return {
          file: relative(root, path),
          panels: source.match(/(?:className=\{|\$\{)FAILURE_SECTION\}/g)?.length ?? 0,
          signs: source.match(/<WarningSign\b/g)?.length ?? 0,
        };
      })
      .filter((site) => site.panels > 0);

    // Read failure, sign-in, sign-out, welcome, delete account, remove, import, live facts.
    expect(drawn.length).toBeGreaterThanOrEqual(8);
    for (const site of drawn) {
      expect(site.signs, `${site.file} draws ${site.panels} failure panels`).toBeGreaterThanOrEqual(
        site.panels,
      );
    }
  });

  it("the standalone sign-in instruction is not an error: plain panel, no sign", () => {
    const markup = renderToStaticMarkup(createElement(StandaloneSignInInstruction));

    expect(markup).toContain("hair-line");
    expect(markup).not.toContain("danger");
    expect(signs(markup)).toHaveLength(0);
  });

  it("the root failure gets the solid button only: no line and no sign", () => {
    const markup = renderToStaticMarkup(
      createElement(RootFailure, { error: new Error("boom"), retry: noop }),
    );

    expectSolidText(buttonClass(markup, "Try again"));
    expect(markup).not.toContain("danger");
    expect(signs(markup)).toHaveLength(0);
  });
});

describe("an error's own button is solid text, never coral", () => {
  it.each<[string, ReactElement, string]>([
    ["read failure", createElement(ReadFailure, { reference: null, retry: noop }), "Try again"],
    [
      "part of a title's page",
      createElement(SynopsisFactSection, {
        kind: "show",
        tmdbId: 1,
        initial: { ok: false, reference: null },
      }),
      "Try again",
    ],
    [
      "import's stopped run",
      importPhase({ kind: "halted", reference: null, skipped: [], ...RUN }),
      "Try again",
    ],
    [
      "import's unreadable file",
      importPhase({ kind: "invalid", message: "Not one.", reference: null }),
      "Choose a different file",
    ],
  ])("%s", (_, element, name) => {
    const classes = buttonClass(renderToStaticMarkup(element), name);

    expectSolidText(classes);
    expect(classes).toBe(ERROR_RECOVERY);
  });

  it("where to watch, at the compact height that fits its 44px line", () => {
    const markup = renderToStaticMarkup(
      createElement(WhereToWatchLine, { phase: { kind: "failed", reference: null } }),
    );

    const classes = buttonClass(markup, "Try again");
    expectSolidText(classes);
    expect(classes).toContain(ERROR_RECOVERY_COMPACT);
    expect(signs(markup)).toHaveLength(1);
  });

  it("the lost-write toast, at the toast's compact height", () => {
    const raised = writeFailures.raise({ title: "Severance", reference: null, retry: noop });
    const markup = renderToStaticMarkup(createElement(WriteFailureToasts));
    raised.resolve();

    expectSolidText(buttonClass(markup, "Try again"));
    expect(buttonClass(markup, "Try again")).toBe(ERROR_RECOVERY_COMPACT);
  });

  it("is a new export, and the ghost button Back, Cancel and Undo use does not change", () => {
    expect(ERROR_RECOVERY).toBe(ERROR_BUTTON);
    expect(ERROR_RECOVERY).not.toMatch(/accent|danger/);
    expect(GHOST_RECOVERY).toBe(SECONDARY_BUTTON);
  });

  it("leaves a destructive button its line, with text words", () => {
    expect(DESTRUCTIVE_BUTTON).toContain("danger-line text-text");
    expect(DESTRUCTIVE_BUTTON).not.toMatch(/bg-danger|text-danger|accent/);
  });
});

/** A press and *Copied* are held in `tests/e2e/selection-and-focus.spec.ts`. */
describe("the reference id is a plain button with a copy icon — #642", () => {
  const markup = renderToStaticMarkup(createElement(ReferenceLine, { reference: "abc123" }));
  const button = markup.match(/<button[^>]*>.*?<\/button>/)?.[0] ?? "";

  it("says the id, in a button, beside an icon hidden from screen readers", () => {
    expect(button.replace(/<[^>]*>/g, "")).toBe("Reference abc123");
    expect(button).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("says nothing was copied before a press", () => {
    expect(markup).not.toContain("Copied");
  });
});
