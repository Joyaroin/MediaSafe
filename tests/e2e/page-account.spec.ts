/**
 * Issue #863: a page belongs to the account it was opened for. Once a page of another account has
 * opened, a page left open loads itself afresh the next time it is looked at or pressed.
 *
 * Every test has its own two accounts, in two pages of one context. A test of a press the page
 * has not noticed yet keeps the page from hearing the other one (`swallowStorage`).
 */
import { randomInt } from "node:crypto";
import { existsSync } from "node:fs";

import {
  devices,
  expect,
  test,
  webkit,
  type Browser,
  type BrowserContext,
  type Page,
  type Route,
} from "@playwright/test";
import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { seen, signIn, watchPage, withDb } from "./support/ended-session";
import { TABS, changeOver, tab, type Tab } from "./support/tabs";
import {
  countLoads,
  countSent,
  focused,
  newPage,
  opened,
  said,
  signInReader,
  swallowStorage,
  type Reader,
} from "./support/two-accounts";

const FAILED = "That did not save";

const toast = (page: Page) => page.getByRole("alert").filter({ hasText: FAILED });
const undo = (page: Page) => page.getByRole("button", { name: /^Undo/ });
const mark = (page: Page) =>
  page.getByRole("main").getByRole("button", { name: /^Mark .* watched$/ }).first();

const isAction = (route: Route) => route.request().headers()["next-action"] !== undefined;
const loseSaves = (route: Route) => (isAction(route) ? route.abort() : route.fallback());

const watches = (who: Reader) =>
  withDb(async (db) =>
    (await db.select().from(schema.watch).where(eq(schema.watch.userId, who.userId))).length,
  );

const entries = (who: Reader) =>
  withDb(async (db) =>
    (await db.select().from(schema.libraryEntry).where(eq(schema.libraryEntry.userId, who.userId)))
      .length,
  );

/** An import of three parts, of films `fake-tmdb.mjs` makes up. */
function threeParts() {
  const from = randomInt(1_900_000_000, 2_100_000_000);
  const titles = Array.from({ length: 51 }, (_, i) => ({
    tmdb_id: from + i,
    kind: "film",
    abandoned: false,
  }));
  return {
    name: "library.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ source: "e2e", titles, watches: [] })),
  };
}

/** What on a tab's screen is the account's own. */
const OWN: Readonly<Record<Tab, (who: Reader) => string>> = {
  "/up-next": (who) => who.show.titleName,
  "/coming-up": (who) => who.film,
  "/search": (who) => who.show.titleName,
  "/library": (who) => who.show.titleName,
  "/you": (who) => who.name,
};

function onScreen(page: Page, text: string) {
  const main = page.getByRole("main");
  return main
    .getByText(text)
    .or(main.getByRole("link", { name: text }))
    .or(main.getByRole("img", { name: text }))
    .filter({ visible: true })
    .first();
}

async function goTo(page: Page, href: Tab, who: Reader) {
  await tab(page, href).click();
  await expect(page).toHaveURL(new RegExp(`${href}$`));
  await expect(onScreen(page, OWN[href](who))).toBeVisible();
  await changeOver(page);
}

/** How often the page has asked the server for this tab since the call. */
function countAsked(page: Page, href: Tab): () => number {
  let asked = 0;
  page.on("request", (request) => {
    if (request.headers().rsc === "1" && new URL(request.url()).pathname === href) asked += 1;
  });
  return () => asked;
}

/** The page shows the account signed in now, and nothing of the one before. */
async function showsOnly(page: Page, now: Reader, before: Reader) {
  await expect(page.locator("aside")).toContainText(now.name);
  await expect(page.getByText(before.name)).toHaveCount(0);
  await expect(page.getByText(before.show.titleName)).toHaveCount(0);
}

for (const engine of ["Chromium", "WebKit"] as const) {
  test.describe(engine, () => {
    let own: Browser | undefined;
    let context: BrowserContext;

    test.skip(
      engine === "WebKit" && !existsSync(webkit.executablePath()),
      "Playwright's WebKit is not installed here",
    );
    test.beforeAll(async () => {
      if (engine === "WebKit") own = await webkit.launch();
    });
    test.afterAll(async () => {
      await own?.close();
    });
    test.beforeEach(async ({ browser, baseURL }) => {
      context = await (own ?? browser).newContext({
        ...(engine === "WebKit" ? devices["Desktop Safari"] : {}),
        baseURL,
        storageState: { cookies: [], origins: [] },
      });
    });
    test.afterEach(async () => {
      await context.close();
    });

    /** The first account's page, open. `notices: false` keeps it from hearing other pages. */
    async function firstPage({ notices = true, path = "/up-next" } = {}) {
      const first = await newPage(context);
      const deaf = notices ? null : await swallowStorage(first);
      const a = await signInReader(first, "Ada Arlen");
      await first.goto(path);
      await opened(first);
      return { first, a, deaf, loads: countLoads(first) };
    }

    /**
     * The second account signs in, in a second page that opens the app. Ends once the first
     * page has loaded afresh, or once it has been kept from hearing.
     */
    async function signInSecond({ first, deaf, loads }: Awaited<ReturnType<typeof firstPage>>) {
      const before = await said(first);
      const second = await newPage(context);
      const b = await signInReader(second, "Ben Brook");
      await second.goto("/up-next");
      await expect.poll(() => said(second)).not.toBe(before);
      await opened(second);
      if (deaf === null) {
        await expect.poll(loads).toBe(1);
        await opened(first);
      } else {
        await deaf.heardNothing();
        expect(loads()).toBe(0);
      }
      return { second, b };
    }

    for (const notices of [true, false]) {
      const when = notices ? "once the page has noticed" : "before the page has noticed";

      test(`a failed save's Try again, ${when}`, async () => {
        const page = await firstPage({ notices });
        const { first, a, loads } = page;
        await first.route("**/*", loseSaves);
        await mark(first).click();
        await expect(toast(first)).toBeVisible();
        await first.unroute("**/*", loseSaves);

        const sent = countSent(first);
        const { b } = await signInSecond(page);
        if (!notices) await toast(first).getByRole("button", { name: "Try again" }).click();

        await expect.poll(loads).toBe(1);
        await showsOnly(first, b, a);
        await expect(toast(first)).toHaveCount(0);
        expect(await focused(first)).toBe("BODY");
        expect(sent()).toEqual([]);
        expect([await watches(a), await watches(b)]).toEqual([1, 1]);
      });

      test(`Undo, ${when}`, async () => {
        const page = await firstPage({ notices });
        const { first, a, loads } = page;
        await mark(first).click();
        await expect(undo(first)).toBeVisible();
        await expect.poll(() => watches(a)).toBe(2);

        const sent = countSent(first);
        const { b } = await signInSecond(page);
        if (!notices) await undo(first).press("Enter");

        await expect.poll(loads).toBe(1);
        await showsOnly(first, b, a);
        await expect(undo(first)).toHaveCount(0);
        expect(sent()).toEqual([]);
        expect([await watches(a), await watches(b)]).toEqual([2, 1]);
      });

      test(`a mark, ${when}`, async () => {
        const page = await firstPage({ notices });
        const { first, a, loads } = page;
        const sent = countSent(first);
        const { b } = await signInSecond(page);
        if (!notices) await mark(first).click();

        await expect.poll(loads).toBe(1);
        await showsOnly(first, b, a);
        expect(sent()).toEqual([]);
        expect([await watches(a), await watches(b)]).toEqual([1, 1]);
      });

      for (const href of TABS) {
        test(`the copy of ${href}, ${when}`, async () => {
          const start: Tab = href === "/up-next" ? "/library" : "/up-next";
          const page = await firstPage({ notices, path: start });
          const { first, a, loads } = page;
          await first.waitForLoadState("networkidle");
          await goTo(first, href, a);
          await goTo(first, start, a);
          // The setup: the tab has a copy, so it opens without asking the server.
          const asked = countAsked(first, href);
          await goTo(first, href, a);
          expect(asked()).toBe(0);
          await goTo(first, start, a);

          const { b } = await signInSecond(page);
          if (!notices) {
            await tab(first, href).click();
            await expect.poll(loads).toBe(1);
            await showsOnly(first, b, a);
          }

          await goTo(first, href, b);
          await showsOnly(first, b, a);
          await expect(first.getByText(OWN[href](a))).toHaveCount(0);
          expect(loads()).toBe(1);
        });
      }
    }

    test("with no connection, the old page takes no press, and loads once it is back", async () => {
      const page = await firstPage({ notices: false });
      const { first, a, loads } = page;
      await first.route("**/*", loseSaves);
      await mark(first).click();
      await expect(toast(first)).toBeVisible();
      await first.unroute("**/*", loseSaves);
      const sent = countSent(first);
      const { b } = await signInSecond(page);

      await context.setOffline(true);
      await toast(first).getByRole("button", { name: "Try again" }).click();
      expect(loads()).toBe(0);
      await context.setOffline(false);
      await expect.poll(loads).toBe(1);
      await showsOnly(first, b, a);
      expect(sent()).toEqual([]);
      expect([await watches(a), await watches(b)]).toEqual([1, 1]);
    });

    test("a title page of the first account's loads once, as an address the second has not", async () => {
      const page = await firstPage();
      const { first, a, loads } = page;
      await first.goto(`/titles/${a.show.libraryEntryId}`);
      await expect(first.getByRole("main")).toContainText(a.show.titleName);
      const before = loads();
      const atTitle = countLoads(first);

      const second = await newPage(context);
      const b = await signInReader(second, "Ben Brook");
      await second.goto("/up-next");
      await expect.poll(atTitle).toBe(1);
      await expect(first.getByRole("main")).toContainText("This did not load");
      await showsOnly(first, b, a);
      await goTo(first, "/library", b);
      expect(loads() - before).toBe(1);
    });

    test("a page not yet told looks again as it comes back into view", async () => {
      const page = await firstPage({ notices: false });
      const { first, a, loads } = page;
      const { b } = await signInSecond(page);
      await first.bringToFront();
      await first.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect.poll(loads).toBe(1);
      await showsOnly(first, b, a);
      expect(await focused(first)).toBe("BODY");
    });

    test("a save still on its way, then lost, raises nothing on the new page", async () => {
      const page = await firstPage();
      const { first, a } = page;
      const held: Route[] = [];
      await first.route("**/*", (route) => (isAction(route) ? held.push(route) : route.fallback()));
      await mark(first).click();
      await expect.poll(() => held.length).toBe(1);

      const { b } = await signInSecond(page);
      await expect(toast(first)).toHaveCount(0);
      // The old page's request is gone with it, where the browser says so.
      await held[0]!.abort().catch(() => {});
      await goTo(first, "/library", b);
      await showsOnly(first, b, a);
      await expect(toast(first)).toHaveCount(0);
    });

    // WebKit sends nothing more from a page whose load has been asked for.
    if (engine === "Chromium") {
      for (const answer of ["saved", "lost"] as const) {
        test(`an import stops once the page is another account's, its part ${answer}`, async () => {
          test.setTimeout(90_000);
          const page = await firstPage({ path: "/import" });
          const { first, a, loads } = page;
          await watchPage(first, "The import stopped");
          const sent = countSent(first);

          // The first part is saved, and its answer held until the page has asked for its load,
          // which is slow to come.
          let answerIt: (() => Promise<void>) | undefined;
          await first.route("**/*", async (route) => {
            if (isAction(route) && sent().length === 1) {
              const response = await route.fetch({ timeout: 60_000 });
              expect(await response.text()).toContain('"ok":true');
              answerIt = () => (answer === "saved" ? route.fulfill({ response }) : route.abort());
              return;
            }
            if (route.request().isNavigationRequest()) {
              await answerIt!();
              await new Promise((resolve) => setTimeout(resolve, 2_500));
            }
            await route.fallback();
          });
          await first.locator('input[type="file"]').setInputFiles(threeParts());
          await expect.poll(() => answerIt, { timeout: 60_000 }).toBeDefined();

          const { b } = await signInSecond(page);
          await showsOnly(first, b, a);
          expect(sent()).toEqual(["/import"]);
          expect([await entries(a), await entries(b)]).toEqual([27, 2]);
          expect((await seen(first)).failure).toBe(false);
          expect(loads()).toBe(1);
        });
      }
    }

    /* Signed in, and no page of the app's has said so: the page cannot know, and the server
       decides who is asking. Its answer draws the page for the second account, so the page loads
       afresh, and what it said of the mark goes with it: *That did not save* is up for a moment
       at most, and is not waited for. */
    test("a mark from before any page said so is saved for neither account", async () => {
      const { first, a, loads } = await firstPage();
      const second = await newPage(context);
      const b = await signInReader(second, "Ben Brook");

      const answered = first.waitForResponse(
        (response) => response.request().headers()["next-action"] !== undefined,
      );
      await mark(first).click();
      expect((await answered).status()).toBe(200);
      await expect.poll(loads).toBe(1);
      await showsOnly(first, b, a);
      await expect(toast(first)).toHaveCount(0);
      expect([await watches(a), await watches(b)]).toEqual([1, 1]);

      // A page of the second account's has nothing new to say to it.
      await second.goto("/up-next");
      await opened(second);
      await goTo(first, "/library", b);
      expect(loads()).toBe(1);
    });

    test("a page drawn again for another account loads afresh", async () => {
      const { first, a, loads } = await firstPage();
      const second = await newPage(context);
      const b = await signInReader(second, "Ben Brook");

      // Tonight pressed on Tonight has the server draw the screen again, shell and all.
      await tab(first, "/up-next").click();
      await expect.poll(loads).toBe(1);
      await showsOnly(first, b, a);
    });

    test("two accounts' pages side by side load once for each change of account", async () => {
      const page = await firstPage();
      const { first, a, loads } = page;
      const { second, b } = await signInSecond(page);
      const secondLoads = countLoads(second);

      async function lookAtEach() {
        for (const each of [first, second, first, second]) {
          await each.bringToFront();
          await each.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
          await each.getByRole("heading", { level: 1 }).filter({ visible: true }).click();
        }
      }
      await lookAtEach();
      // A screen from the server on each, so a load asked for above would have been made.
      await goTo(first, "/library", b);
      await goTo(second, "/library", b);
      expect([loads(), secondLoads()]).toEqual([1, 0]);

      await signIn(second, { as: a.userId });
      await second.reload();
      await expect.poll(loads).toBe(2);
      await opened(first);
      await lookAtEach();
      await goTo(first, "/you", a);
      await goTo(second, "/you", a);
      expect([loads(), secondLoads()]).toEqual([2, 1]);
    });

    test("one account in two tabs, and signing in again as it, loads nothing", async () => {
      const { first, a, loads } = await firstPage();
      await first.waitForLoadState("networkidle");
      await first.route("**/*", loseSaves);
      await mark(first).click();
      await expect(toast(first)).toBeVisible();
      await first.unroute("**/*", loseSaves);
      // The tab has a copy from here.
      await goTo(first, "/library", a);
      await tab(first, "/search").click();
      const field = first.getByRole("searchbox");
      await field.fill("half a wor");

      const second = await newPage(context);
      await second.goto("/up-next");
      await opened(second);
      await signIn(second, { as: a.userId });
      await second.reload();
      await opened(second);

      await first.bringToFront();
      await first.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(field).toHaveValue("half a wor");
      const asked = countAsked(first, "/library");
      await goTo(first, "/library", a);
      expect(asked()).toBe(0);
      await toast(first).getByRole("button", { name: "Try again" }).click();
      await expect.poll(() => watches(a)).toBe(2);
      await expect(toast(first)).toHaveCount(0);
      expect(loads()).toBe(0);
    });

    test("with localStorage throwing, the page works as before", async () => {
      await context.addInitScript(() => {
        Object.defineProperty(window, "localStorage", {
          get() {
            throw new DOMException("Blocked", "SecurityError");
          },
        });
      });
      const first = await newPage(context);
      const errors: string[] = [];
      first.on("pageerror", (error) => errors.push(error.message));
      const a = await signInReader(first, "Ada Arlen");
      await first.goto("/up-next");
      await expect(onScreen(first, a.show.titleName)).toBeVisible();
      const loads = countLoads(first);
      await first.route("**/*", loseSaves);
      await mark(first).click();
      await expect(toast(first)).toBeVisible();
      await first.unroute("**/*", loseSaves);

      const second = await newPage(context);
      const b = await signInReader(second, "Ben Brook");
      await second.goto("/up-next");
      await expect(onScreen(second, b.show.titleName)).toBeVisible();

      await first.bringToFront();
      await first.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await expect(toast(first)).toBeVisible();
      await toast(first).getByRole("button", { name: "Dismiss" }).click();
      await expect(toast(first)).toHaveCount(0);
      expect(loads()).toBe(0);
      expect(errors).toEqual([]);
    });
  });
}
