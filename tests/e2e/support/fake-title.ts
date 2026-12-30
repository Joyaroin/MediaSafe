/**
 * How a browser test asks `fake-tmdb.mjs`, the server's stand-in for TMDB, for a title of
 * its own (issue #718):
 *
 *     test("…", async ({ page, tmdb }) => {
 *       const film = tmdb({ genres: 5, synopsis: false, credits: "held" });
 *       await seedFilm(userId, { tmdbId: film.tmdbId });  // or open /catalogue/film/{id}
 *       await page.goto(url, { waitUntil: "commit" });    // a held page never finishes loading
 *       await film.release("credits");
 *     });
 *
 * Each call is a new id, so no answer a test sees was cached for another.
 */
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { test as base } from "@playwright/test";

/** `fake-tmdb.mjs` has the same two; it runs in the server and shares no module with this. */
const FAKE_IDS = 1_900_000_000;
const DIRECTORY = path.join(__dirname, "..", ".tmdb");

/** Only stops a hang. Under a test's own limit, so that `release` says what hung. */
const HANG_MS = 20_000;

/**
 * The three reads of a title: `details` is its synopsis (and, for a title that isn't in
 * the database, its whole page), `credits` its cast, `providers` where to watch.
 */
const READS = ["details", "credits", "providers"] as const;
export type Read = (typeof READS)[number];

/** A read with no fate is answered. */
type Fate = "held" | "held then fails" | "fails once" | "fails" | "never";

/** The fates a test lets go with `release`. */
const isHeld = (fate: Fate | undefined) => fate === "held" || fate === "held then fails";

/** What is left out is the full answer. */
export interface Choices extends Partial<Record<Read, Fate>> {
  readonly genres?: 0 | 1 | 2 | 3 | 4 | 5;
  readonly synopsis?: boolean;
  /** The wide picture. */
  readonly backdrop?: boolean;
  readonly cast?: boolean;
  readonly crew?: boolean;
  /** Services that stream it. */
  readonly services?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;
  /** It can be rented. */
  readonly rent?: boolean;
  /** It can be bought. */
  readonly buy?: boolean;
}

export interface FakeTitle {
  readonly tmdbId: number;
  /** How many times the server has asked for this read. */
  asked(read: Read): number;
  /** Waits until the server is asking for a held read, then lets it go. */
  release(read: Read): Promise<void>;
}

const file = (tmdbId: number, ending: "json" | "asked") =>
  path.join(DIRECTORY, `${tmdbId}.${ending}`);

function asked(tmdbId: number, read: Read): number {
  const log = file(tmdbId, "asked");
  if (!existsSync(log)) return 0;
  return readFileSync(log, "utf8").split("\n").filter((line) => line === read).length;
}

/** One test's titles. `end` is what the `tmdb` fixture does when the test is over. */
export function standIn() {
  const made: { tmdbId: number; choices: Choices; released: Read[] }[] = [];
  let over = false;

  /** Whole or not at all: the server may be reading it. */
  function write({ tmdbId, choices, released }: (typeof made)[number]): void {
    const next = `${file(tmdbId, "json")}.next`;
    writeFileSync(next, JSON.stringify({ ...choices, released }));
    renameSync(next, file(tmdbId, "json"));
  }

  function title(choices: Choices = {}): FakeTitle {
    mkdirSync(DIRECTORY, { recursive: true });
    const one = { tmdbId: randomInt(FAKE_IDS, 2_100_000_000), choices, released: [] as Read[] };
    made.push(one);
    write(one);

    return {
      tmdbId: one.tmdbId,
      asked: (read) => asked(one.tmdbId, read),
      async release(read) {
        if (!isHeld(choices[read])) {
          throw new Error(`The ${read} read of title ${one.tmdbId} is not held back.`);
        }
        const giveUp = Date.now() + HANG_MS;
        while (asked(one.tmdbId, read) === 0) {
          // The test ended while this waited: there is nothing left to let go.
          if (over) return;
          if (Date.now() > giveUp) {
            throw new Error(
              `The server never asked for the ${read} read of title ${one.tmdbId}, so there is nothing to let go.`,
            );
          }
          await new Promise((done) => setTimeout(done, 20));
        }
        one.released.push(read);
        write(one);
      },
    };
  }

  /**
   * Forgets the test's titles, which lets go of anything still held, and then throws if a
   * held read was never let go, or if, in a test that passed, a read it chose to hold, fail
   * or never answer was never asked for. What the answers hold is not checked.
   */
  function end({ passed }: { readonly passed: boolean }): void {
    over = true;
    const wrong: string[] = [];
    for (const { tmdbId, choices, released } of made.splice(0)) {
      for (const read of READS) {
        const fate = choices[read];
        if (fate === undefined) continue;
        const of = `The ${read} read of title ${tmdbId}`;
        const times = asked(tmdbId, read);
        if (isHeld(fate) && !released.includes(read)) {
          wrong.push(
            `${of} was held back and never let go (the server asked for it ${times} times). Call release("${read}").`,
          );
        } else if (passed && times === 0) {
          wrong.push(
            `${of} was chosen as "${fate}" and never asked for: the page was not opened, or something else answered it.`,
          );
        }
      }
      rmSync(file(tmdbId, "json"), { force: true });
      rmSync(file(tmdbId, "asked"), { force: true });
    }
    if (wrong.length > 0) throw new Error(wrong.join("\n"));
  }

  return { title, end };
}

/** Playwright's `test`, with `tmdb` to make titles with. */
export const test = base.extend<{ tmdb: (choices?: Choices) => FakeTitle }>({
  tmdb: async ({}, provide, testInfo) => {
    const { title, end } = standIn();
    await provide(title);
    end({ passed: testInfo.status === "passed" });
  },
});
