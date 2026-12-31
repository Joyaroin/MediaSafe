/**
 * How a browser test makes the server slow, or fail, for one account's read of one tab,
 * after the tab's loading screen has been sent:
 *
 *     test("…", async ({ page, slowRead }) => {
 *       const library = slowRead(userId, "/library");
 *       await libraryLink(page).click();               // or goto(url, { waitUntil: "commit" })
 *       await expect(loading).toBeVisible();
 *       await library.release();                       // or library.fail()
 *     });
 *
 * `slow-read.mjs` does the holding, inside the server, and says what it holds. Holding the
 * request in the browser with `page.route` is not the same: the server then sends nothing,
 * a loading screen included.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { test as base } from "@playwright/test";

import type { DestinationHref } from "@/app/destinations";

/** `slow-read.mjs` has the same one; it runs in the server and shares no module with this. */
const DIRECTORY = path.join(__dirname, "..", ".holds");

/** Only stops a hang. Under a test's own limit, so that the failure says what hung. */
const HANG_MS = 20_000;

export interface SlowRead {
  /** Until the server is holding a query of this read. */
  reached(): Promise<void>;
  /** Waits for `reached`, then lets the read go. The hold is then over. */
  release(): Promise<void>;
  /** Waits for `reached`, then drops the held query's connection, so the read fails. */
  fail(): Promise<void>;
}

/** One test's holds. `end` is what the `slowRead` fixture does when the test is over. */
export function slowReads() {
  const made: { name: string; userId: string; tab: DestinationHref }[] = [];
  let over = false;

  const file = (name: string, ending: "json" | "reached") =>
    path.join(DIRECTORY, `${name}.${ending}`);

  function hold(userId: string, tab: DestinationHref): SlowRead {
    mkdirSync(DIRECTORY, { recursive: true });
    const name = randomUUID();
    made.push({ name, userId, tab });
    let ended = false;

    /** Whole or not at all: the server may be reading it. */
    const write = (state: "held" | "failed") => {
      const next = `${file(name, "json")}.next`;
      writeFileSync(next, JSON.stringify({ userId, tab, state }));
      renameSync(next, file(name, "json"));
    };
    write("held");

    async function reached(): Promise<void> {
      const giveUp = Date.now() + HANG_MS;
      while (!existsSync(file(name, "reached"))) {
        // The test ended while this waited.
        if (over) return;
        if (Date.now() > giveUp) {
          throw new Error(`The server never held the read of ${tab} for ${userId}.`);
        }
        await new Promise((done) => setTimeout(done, 20));
      }
    }

    async function finish(how: () => void): Promise<void> {
      if (ended) throw new Error(`The hold of ${tab} for ${userId} is over already.`);
      await reached();
      ended = true;
      how();
    }

    return {
      reached,
      release: () => finish(() => rmSync(file(name, "json"), { force: true })),
      fail: () => finish(() => write("failed")),
    };
  }

  /**
   * Forgets the test's holds, which lets go of anything still held, and then throws if, in a
   * test that passed, one of them never held anything.
   */
  function end({ passed }: { readonly passed: boolean }): void {
    over = true;
    const wrong: string[] = [];
    for (const { name, userId, tab } of made.splice(0)) {
      if (passed && !existsSync(file(name, "reached"))) {
        wrong.push(
          `The read of ${tab} for ${userId} was to be held and never was: the tab wasn't asked for, or it read nothing of that account's.`,
        );
      }
      rmSync(file(name, "json"), { force: true });
      rmSync(file(name, "reached"), { force: true });
    }
    if (wrong.length > 0) throw new Error(wrong.join("\n"));
  }

  return { hold, end };
}

/** Playwright's `test`, with `slowRead` to hold a tab's read with. */
export const test = base.extend<{ slowRead: (userId: string, tab: DestinationHref) => SlowRead }>({
  slowRead: async ({}, provide, testInfo) => {
    const { hold, end } = slowReads();
    await provide(hold);
    end({ passed: testInfo.status === "passed" });
  },
});
