import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import * as declared from "@/app/accent-meaning";
import {
  HOW_FAR_YOU_ARE,
  HOW_FAR_YOU_ARE_ICON,
  THE_BUTTON_REGISTER,
  THE_BUTTON_REGISTER_ICON,
  WHERE_YOU_ARE,
  WHERE_YOU_ARE_ICON,
} from "@/app/accent-meaning";
import { EPISODE_NUMBER_UP_NEXT } from "@/app/(signed-in)/library/episode-line";
import { stateLabel } from "@/app/(signed-in)/library/library-state";

/**
 * Issue #310 — the accent's meanings, named as constants. Spec #638 (#639) made them three:
 * the one main action, how far you are, and where you are.
 *
 * The older worked examples (`rating-control.tsx`, `up-next-tile.tsx`) are
 * stale — neither file exists in this tree — so this suite is written against the current
 * call sites, read directly out of `library-state.ts` and
 * `episode-line.ts`, rather than transcribed from the issue.
 */

const ROOT = join(__dirname, "..");

/** Source text, so migration is checked by what the call site *does*, not merely by what
 *  it happens to render — a file could coincidentally render `text-accent` without ever
 *  importing the meaning it is supposed to be declaring. */
function source(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

const MEANINGS = {
  THE_BUTTON_REGISTER: { meaning: THE_BUTTON_REGISTER, icon: THE_BUTTON_REGISTER_ICON },
  HOW_FAR_YOU_ARE: { meaning: HOW_FAR_YOU_ARE, icon: HOW_FAR_YOU_ARE_ICON },
  WHERE_YOU_ARE: { meaning: WHERE_YOU_ARE, icon: WHERE_YOU_ARE_ICON },
};

/** Every class a meaning hands out, its `claims` sentence aside. */
function classesOf(meaning: declared.AccentMeaning): string[] {
  return Object.entries(meaning)
    .filter(([key]) => key !== "claims")
    .flatMap(([, value]) => String(value).split(" "));
}

describe("the accent's three meanings", () => {
  it("are these, each with an icon export, and no fourth but the one that is leaving", () => {
    // `RECORDS_A_WATCH` goes with its last call site (#650), so it may be here or not.
    const exported = Object.keys(declared).filter((name) => name !== "RECORDS_A_WATCH");
    expect(exported.sort()).toEqual(
      Object.keys(MEANINGS)
        .flatMap((name) => [name, `${name}_ICON`])
        .sort(),
    );
  });

  it("claim three different things, each in a full sentence", () => {
    const claims = Object.values(MEANINGS).map(({ meaning }) => meaning.claims);
    expect(new Set(claims).size).toBe(3);
    for (const sentence of claims) expect(sentence.length).toBeGreaterThan(20);
  });

  it.each(Object.entries(MEANINGS))("%s colours nothing but the accent", (_, { meaning, icon }) => {
    expect(icon).toBe("text-accent");
    for (const name of classesOf(meaning)) {
      // `inset-ring` is the line's width; every other class carries a colour.
      expect(name).toMatch(/^inset-ring$|-accent(-ink)?$/);
    }
  });

  it.each(Object.entries(MEANINGS))("%s offers no way to set text in the accent", (_, { meaning }) => {
    expect(classesOf(meaning)).not.toContain("text-accent");
  });
});

describe("the live edge is retired — Charcoal's sweep, issue #409", () => {
  it("is no longer declared", () => {
    expect(Object.keys(declared)).not.toContain("LIVE_EDGE_OF_THE_RECORD");
  });

  it("leaves the Watching label as words alone, painted by the surface that prints it", () => {
    expect(stateLabel("show", "watching")).toBe("Watching");
    expect(source("app/(signed-in)/library/library-state.ts")).not.toContain("accent-meaning");
  });
});

describe("the library's controls carry no live edge — Charcoal, issue #397", () => {
  // The Watching chip used to keep `LIVE_EDGE_OF_THE_RECORD.ink` even unselected. The chips
  // went with the sections (#552); what is left of the library's controls, the sort, must not
  // bring the retired meaning back.
  it("no longer imports the live edge at all", () => {
    expect(source("app/(signed-in)/library/library-sort-select.tsx")).not.toMatch(
      /import[^;]*LIVE_EDGE_OF_THE_RECORD/,
    );
  });
});

describe("the up-next episode is marked by its row, not a colour — Charcoal, issue #403", () => {
  // `EPISODE_NUMBER_UP_NEXT` used to be the live edge's solid chip. With the accent equal
  // to `text` that chip is only a pale square, and handoff §5.2 marks the Up next episode
  // by its label and a raised row instead (`EPISODE_ROW_UP_NEXT`). The number is the same
  // serif numeral as every other, in `text` rather than `dim`. No meaning is added.
  it("draws the up-next number as the plain numeral, in text, with no accent", () => {
    expect(EPISODE_NUMBER_UP_NEXT).toContain("text-text");
    expect(EPISODE_NUMBER_UP_NEXT).not.toMatch(/\b(?:bg|text)-accent/);
  });

  it("no longer imports the live edge at all", () => {
    expect(source("app/(signed-in)/library/episode-line.ts")).not.toMatch(
      /import[^;]*LIVE_EDGE_OF_THE_RECORD/,
    );
  });
});
