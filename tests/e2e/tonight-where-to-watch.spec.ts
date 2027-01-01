import { randomInt, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { TABS, atRest, forget, holdTabs } from "./support/tabs";
import {
  BROKEN_LOGO,
  NETFLIX,
  NO_LOGO,
  NOWHERE,
  RENT_ONLY,
  standInForPictures,
  standInForWhereToWatch,
  type Fate,
} from "./support/where-to-watch";

/**
 * Where to watch on Tonight — issue #773, spec #722 §9. The browser asks the app's route, and
 * every test here answers, holds back or fails that request at the browser.
 *
 * With `WHERE_SHEET` set to an external directory, the last test saves pictures there.
 */

interface Title {
  readonly name: string;
  readonly libraryEntryId: string;
  /** `show/123`, as the route's path names it. */
  readonly key: string;
}

interface Account {
  readonly userId: string;
  readonly cookies: Parameters<ReturnType<Page["context"]>["addCookies"]>[0];
}

async function database<T>(run: (db: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>) {
  const pool = createPool(requireDatabaseUrl());
  try {
    return await run(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

async function account(): Promise<Account> {
  const session = await seedFixtureSession();
  return { userId: session.userId, cookies: toStorageState(session).cookies as Account["cookies"] };
}

const freshTmdbId = () => randomInt(300_000_000, 1_800_000_000);
const unique = (name: string) => `${name} ${randomUUID().slice(0, 4)}`;

/** A show three episodes into ten. The higher `ago`, the longer since it was watched. */
async function show(who: Account, ago: number, name = `Show ${ago}`): Promise<Title> {
  const tmdbId = freshTmdbId();
  const seeded = await seedShowWithSeason(who.userId, {
    name: unique(name),
    episodes: 10,
    watched: [1, 2, 3],
    tmdbId,
    watchedAt: new Date(Date.now() - ago * 60_000),
  });
  return { name: seeded.titleName, libraryEntryId: seeded.libraryEntryId, key: `show/${tmdbId}` };
}

/** `count` shows, the first the most recently watched and so the pick. */
async function shows(who: Account, count: number): Promise<Title[]> {
  const seeded: Title[] = [];
  for (let ago = 0; ago < count; ago += 1) seeded.push(await show(who, ago));
  return seeded;
}

async function film(who: Account): Promise<Title> {
  const tmdbId = freshTmdbId();
  const seeded = await seedFilm(who.userId, { tmdbId });
  return { name: seeded.titleName, libraryEntryId: seeded.libraryEntryId, key: `film/${tmdbId}` };
}

/** A show whose episodes have not arrived. */
async function arriving(who: Account): Promise<Title> {
  const title = await show(who, 0, "Arriving");
  await database(async (db) => {
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, title.libraryEntryId));
    await db
      .update(schema.title)
      .set({ episodesMirroredAt: null })
      .where(eq(schema.title.id, entry!.titleId));
  });
  return title;
}

async function signIn(page: Page, who: Account): Promise<void> {
  await page.context().clearCookies();
  await page.context().addCookies(who.cookies);
}

const card = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const pickWords = (page: Page) => card(page).locator("[data-pick-service-words]");
const pickLogo = (page: Page) => card(page).locator("[data-pick-service] img");
const rowOf = (page: Page, title: Title) =>
  page.locator("li").filter({ hasText: title.name }).filter({ visible: true });
const logoOf = (page: Page, title: Title) => rowOf(page, title).locator("[data-row-service] img");
const credit = (page: Page) =>
  page.getByText("Where to watch is for Canada, from JustWatch.").filter({ visible: true });
const main = (page: Page) => page.getByRole("main");

test.beforeEach(async ({ page }) => {
  await standInForPictures(page);
});

test("the pick says its service, rent or buy, not streaming, or that services did not load", async ({
  page,
}) => {
  const who = await account();
  const only = await film(who);
  await signIn(page, who);
  let fate: Fate = NETFLIX;
  const route = await standInForWhereToWatch(page, () => fate);
  /* What the browser asked for because a request here redirected it. */
  const followed: string[] = [];
  page.on("request", (request) => {
    const from = request.redirectedFrom()?.url();
    if (from?.includes("/api/where-to-watch/")) followed.push(request.url());
  });

  const cases: [string, Fate, string][] = [
    ["a service", NETFLIX, "Netflix"],
    ["rent or buy alone", RENT_ONLY, "Rent or buy only"],
    ["nothing", NOWHERE, "Not streaming in Canada"],
    ["an error", 500, "Services did not load"],
    ["an ended session", 401, "Services did not load"],
    ["a title not found", 404, "Services did not load"],
    ["no response", "lost", "Services did not load"],
    ["a 200 that is a page", "a page", "Services did not load"],
  ];
  for (const [what, becomes, words] of cases) {
    fate = becomes;
    await page.goto("/up-next");
    await expect(pickWords(page), what).toHaveText(words);
    await expect(pickLogo(page), what).toHaveCount(becomes === NETFLIX ? 1 : 0);
    await expect(credit(page), what).toHaveCount(1);
  }
  /* Every request was made, and for this title. */
  expect(route.asked).toEqual(cases.map(() => only.key));

  /* A service with no logo, or one that doesn't load, has its name all the same. */
  for (const becomes of [NO_LOGO, BROKEN_LOGO]) {
    fate = becomes;
    const broken =
      becomes === BROKEN_LOGO
        ? page.waitForResponse((response) => response.url().includes("e2e-404-netflix"))
        : null;
    await page.goto("/up-next");
    await expect(pickWords(page)).toHaveText("Netflix");
    await broken;
    await expect(pickLogo(page)).toHaveCount(0);
  }

  /* With no session cookie at all the app redirects to sign-in. The page is handed the app's
     own answer to such a request, and doesn't follow it. The reader is not signed out. */
  fate = "held";
  await page.goto("/up-next");
  await expect.poll(() => route.held()).toEqual([only.key]);
  const held = route.take(only.key);
  const headers = await held.request().allHeaders();
  delete headers.cookie;
  await page.context().clearCookies();
  const redirect = await held.fetch({ headers, maxRedirects: 0 });
  expect(redirect.status()).toBe(307);
  expect(redirect.headers().location).toContain("/sign-in");
  await held.fulfill({ response: redirect });
  await expect(pickWords(page)).toHaveText("Services did not load");
  await expect(main(page)).not.toContainText("streaming");
  await expect(page.getByRole("alert").filter({ hasText: /\S/ })).toHaveCount(0);
  expect(new URL(page.url()).pathname).toBe("/up-next");
  expect(followed).toEqual([]);
});

/** Whether this request is a Server Action's: a mark's save. */
const isSave = (response: import("@playwright/test").Response) =>
  response.request().method() === "POST" &&
  response.request().headers()["next-action"] !== undefined;

test("with every answer held back a mark lands, no more than four are open, and a new pick is asked next", async ({
  page,
}) => {
  const who = await account();
  const titles = await shows(who, 7);
  const [pick, , , , , , last] = titles as [Title, Title, Title, Title, Title, Title, Title];
  await signIn(page, who);
  const route = await standInForWhereToWatch(page, () => "held");

  /* The clock is stopped, so no ten seconds passes while the test looks. */
  await page.clock.install();
  await page.goto("/up-next");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
  await expect.poll(() => route.asked.length).toBe(4);
  expect(route.asked[0]).toBe(pick.key);
  expect(route.asked).toEqual(titles.slice(0, 4).map((title) => title.key));
  await expect(pickWords(page)).toHaveCount(0);

  /* A mark on the card. Its save is kept back while the hold runs, so that the hold's own
     time is all that can end it: a server render would take the tick off too. */
  let save: Route | undefined;
  await page.route("**/up-next", (held) => {
    if (held.request().headers()["next-action"] === undefined) return held.fallback();
    save = held;
  });
  await card(page).getByRole("button", { name: /^Mark / }).click();
  await expect(card(page).locator("[data-held-tick]")).toHaveCount(1);
  await expect.poll(() => save !== undefined).toBe(true);
  await page.clock.runFor(2_000);
  await expect(card(page).locator("[data-held-tick]")).toHaveCount(0);
  await expect(card(page)).toContainText("S1 E5");
  await expect(card(page)).toContainText("4 of 10");
  await page.unroute("**/up-next");
  const saved = page.waitForResponse(isSave);
  await save!.continue();
  expect((await saved).ok()).toBe(true);

  /* A mark on the last row, which has not been asked about: it becomes the pick. */
  const again = page.waitForResponse(isSave);
  await rowOf(page, last).getByRole("button", { name: /^Mark / }).click();
  expect((await again).ok()).toBe(true);
  await page.clock.runFor(2_000);
  await expect(card(page)).toContainText(last.name);
  expect(route.asked).toHaveLength(4);
  expect(route.asked).not.toContain(last.key);

  /* One request ends, and the new pick takes its place, ahead of the rows waiting. */
  await route.end(titles[1]!.key, NETFLIX);
  await expect.poll(() => route.asked.length).toBe(5);
  expect(route.asked[4]).toBe(last.key);
  expect(route.open()).toBe(4);
  expect(route.most()).toBe(4);
  await route.end(last.key, NETFLIX);
  await expect(pickWords(page)).toHaveText("Netflix");
});

/** Every part of the screen but what is inside the services' places, once it is still. */
async function boxes(page: Page) {
  return page.evaluate(async () => {
    await Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    );
    const parts = document.querySelectorAll(
      "main *:not([data-pick-service] *):not([data-row-service] *)",
    );
    return {
      height: document.documentElement.scrollHeight,
      boxes: [...parts].map((part) => {
        const { x, y, width, height } = part.getBoundingClientRect();
        return `${part.tagName} ${[x, y + window.scrollY, width, height].map(Math.round)}`;
      }),
    };
  });
}

for (const [what, fates] of [
  ["answered", [NETFLIX, RENT_ONLY, NETFLIX, NOWHERE, NETFLIX]],
  ["failed", [500, 401, "lost", 404, "a page"]],
] as [string, Exclude<Fate, "held">[]][]) {
  test(`nothing moves when every request is ${what}, on a phone and a computer`, async ({ page }) => {
    const who = await account();
    const titles = await shows(who, 5);
    await signIn(page, who);
    const route = await standInForWhereToWatch(page, () => "held");

    for (const [width, height] of [
      [390, 844],
      [1024, 800],
      [1360, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto("/up-next");
      await expect.poll(() => route.open()).toBe(4);
      await expect(credit(page)).toHaveCount(1);
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      const before = await boxes(page);
      expect(before.boxes.length).toBeGreaterThan(50);

      for (const [index, title] of titles.entries()) {
        await expect.poll(() => route.held()).toContain(title.key);
        await route.end(title.key, fates[index]!);
      }
      if (what === "answered") {
        await expect(pickWords(page)).toHaveText("Netflix");
        await expect(logoOf(page, titles[2]!)).toHaveCount(1);
        await expect(logoOf(page, titles[1]!)).toHaveCount(0);
        await expect(logoOf(page, titles[3]!)).toHaveCount(0);
        await expect(logoOf(page, titles[4]!)).toHaveCount(1);
      } else {
        await expect(pickWords(page)).toHaveText("Services did not load");
        await expect(main(page).locator("[data-row-service] img")).toHaveCount(0);
        await expect(main(page)).not.toContainText("streaming");
        for (const title of titles.slice(1)) {
          await expect(rowOf(page, title).getByRole("link")).not.toHaveAccessibleName(/, on |streaming/);
        }
      }
      expect(await boxes(page), `${width}`).toEqual(before);
    }
  });
}

/** Records every logo and service's words taken off the screen from now on. */
async function watchForBlinks(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const gone: string[] = [];
    (window as unknown as { gone: string[] }).gone = gone;
    const places = "[data-pick-service], [data-row-service]";
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (!(node instanceof Element)) continue;
          const inPlace = (record.target as Element).closest(places) !== null;
          if (inPlace || node.querySelector("[data-pick-service-words], [data-row-service] img")) {
            gone.push(node.outerHTML.slice(0, 80));
          }
        }
      }
    }).observe(document.querySelector("main")!, { childList: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { gone: string[] }).gone);
}

test("nothing is asked twice and no logo blinks, and a failure is asked again when Tonight is opened", async ({
  page,
}) => {
  const who = await account();
  const titles = await shows(who, 4);
  const [pick, row, failing, other] = titles as [Title, Title, Title, Title];
  await signIn(page, who);
  const route = await standInForWhereToWatch(page, (key) => (key === failing.key ? 500 : NETFLIX));
  const sortedKeys = titles.map((title) => title.key).sort();

  await page.goto("/up-next");
  await expect(pickWords(page)).toHaveText("Netflix");
  await expect(logoOf(page, row)).toHaveCount(1);
  await expect(logoOf(page, other)).toHaveCount(1);
  await expect(logoOf(page, failing)).toHaveCount(0);
  await expect.poll(() => [...route.asked].sort()).toEqual(sortedKeys);

  /* A mark and the server's render after it. */
  const gone = await watchForBlinks(page);
  const saved = page.waitForResponse(isSave);
  await card(page).getByRole("button", { name: /^Mark / }).click();
  await saved;
  await expect(card(page).locator("[data-held-tick]")).toHaveCount(0);
  await expect(card(page)).toContainText("4 of 10");
  await expect(card(page).getByRole("button", { name: /^Mark / })).toBeEnabled();
  expect(await gone()).toEqual([]);
  expect(route.asked).toHaveLength(4);
  const bar = page.locator("[data-undo-bar]");
  await expect(bar).toContainText(pick.name);

  /* Tonight's own tab: the failed one once more, the others kept. */
  const tab = page.getByRole("link", { name: "Tonight" }).filter({ visible: true });
  await tab.click();
  await expect.poll(() => route.asked.length).toBe(5);
  expect(route.asked[4]).toBe(failing.key);
  expect(await gone()).toEqual([]);

  /* A title and Back. The answers held are on screen at once: any new request would be
     counted, and none is for them. */
  await rowOf(page, row).getByRole("link").click();
  await expect(page).toHaveURL(new RegExp(`/titles/${row.libraryEntryId}`));
  await expect(page.locator("[data-featured]").filter({ visible: true })).toHaveCount(0);
  await page.goBack();
  await expect(pickWords(page)).toHaveText("Netflix");
  await expect(logoOf(page, row)).toHaveCount(1);
  await expect.poll(() => route.asked.length).toBe(6);
  expect(route.asked[5]).toBe(failing.key);
  await expect(logoOf(page, failing)).toHaveCount(0);
});

test("a row's service is heard once, and Been a while and a title still arriving ask nothing", async ({
  page,
}) => {
  const who = await account();
  const titles = await shows(who, 14);
  const coming = await arriving(who);
  await signIn(page, who);
  /* Two rows have a service with nothing to draw: no logo, and one that doesn't load. */
  const [bare, broken] = [titles[2]!, titles[3]!];
  const route = await standInForWhereToWatch(page, (key) =>
    key === bare.key ? NO_LOGO : key === broken.key ? BROKEN_LOGO : NETFLIX,
  );
  /* The pick and the eleven other rows of the twelve. */
  const onScreen = titles.slice(0, 12);

  const missing = page.waitForResponse((response) => response.url().includes("e2e-404-netflix"));
  await page.goto("/up-next");
  await expect.poll(() => route.asked.length).toBe(12);
  await missing;
  for (const title of onScreen.slice(1)) {
    const drawn = title === bare || title === broken ? 0 : 1;
    await expect(logoOf(page, title)).toHaveCount(drawn);
    await expect(rowOf(page, title).getByRole("link")).toHaveAccessibleName(/, on Netflix$/);
  }
  expect([...route.asked].sort()).toEqual(onScreen.map((title) => title.key).sort());
  expect(route.asked[0]).toBe(titles[0]!.key);

  const link = rowOf(page, titles[1]!).getByRole("link");
  await expect(link).toHaveAccessibleName(/3 of 10 this season, on Netflix$/);
  const heard = await rowOf(page, titles[1]!).ariaSnapshot();
  expect(heard.match(/Netflix/g)).toHaveLength(1);

  await expect(rowOf(page, coming)).toContainText(coming.name);
  await expect(rowOf(page, coming).locator("[data-row-service]")).toHaveCount(0);

  await page.getByRole("button", { name: /Been a while/ }).click();
  await expect(rowOf(page, titles[13]!)).toBeVisible();
  await expect(rowOf(page, titles[13]!).locator("[data-row-service]")).toHaveCount(0);
  await expect(rowOf(page, titles[13]!).getByRole("link")).not.toHaveAccessibleName(/Netflix/);
  expect(route.asked).toHaveLength(12);
});

test("with only a title still arriving there is no credit and nothing is asked", async ({ page }) => {
  const who = await account();
  const coming = await arriving(who);
  await signIn(page, who);
  const route = await standInForWhereToWatch(page, () => NETFLIX);

  await page.goto("/up-next");
  await expect(rowOf(page, coming)).toContainText(coming.name);
  await expect(page.locator("[data-tonight-credit]")).toHaveCount(1);
  await expect(credit(page)).toHaveCount(0);
  await page.waitForLoadState("networkidle");
  expect(route.asked).toEqual([]);
});

/**
 * Two tabs: the reader signs out and another signs in over there, and this page, never loaded
 * afresh, then draws the second one's Tonight. The press is made 6 minutes on, when the page
 * has no copy of Tonight left: within the 5 minutes one is kept, the kept screen itself is #863's.
 */
test("another reader on the same page is not shown the first one's answers", async ({ page }) => {
  const first = await account();
  const shared = await show(first, 0, "Shared");
  const second = await account();
  await database(async (db) => {
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, shared.libraryEntryId));
    await db.insert(schema.libraryEntry).values({ userId: second.userId, titleId: entry!.titleId });
  });
  await signIn(page, first);
  let fate: Fate = NETFLIX;
  const route = await standInForWhereToWatch(page, () => fate);
  const tabs = await holdTabs(page);
  for (const href of TABS) tabs.release(href);

  await page.clock.install();
  await page.goto("/up-next");
  await expect(pickWords(page)).toHaveText("Netflix");
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));

  await page.getByRole("link", { name: "Library" }).filter({ visible: true }).click();
  await expect(page).toHaveURL(/\/library/);
  await expect(card(page)).toHaveCount(0);
  await atRest(page, "/library");
  fate = "held";
  await signIn(page, second);
  await forget(page, tabs);
  await page.getByRole("link", { name: "Tonight" }).filter({ visible: true }).click();
  /* The setup: Tonight is asked for again, and so is the second reader's. */
  await expect.poll(() => tabs.held("/up-next")).toBeGreaterThan(0);
  tabs.release("/up-next");
  await page.clock.resume();

  await expect(card(page)).toContainText(shared.name);
  await expect.poll(() => route.held()).toEqual([shared.key]);
  await expect(pickWords(page)).toHaveCount(0);
  await expect(pickLogo(page)).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { sameDocument?: boolean }).sameDocument)).toBe(
    true,
  );
  await route.end(shared.key, RENT_ONLY);
  await expect(pickWords(page)).toHaveText("Rent or buy only");
});

/* ── Pictures ────────────────────────────────────────────────────────────────────────── */

const SHEET = process.env.WHERE_SHEET;
const LONGEST = "Paramount Plus Premium with Showtime Amazon Channel";

test("pictures of every state", async ({ page }) => {
  test.skip(SHEET === undefined, "Set WHERE_SHEET to a directory to save the pictures.");
  test.setTimeout(180_000);
  mkdirSync(SHEET!, { recursive: true });
  const who = await account();
  const titles = await shows(who, 4);
  await signIn(page, who);
  let pickFate: Fate = NETFLIX;
  await standInForWhereToWatch(page, (key) => {
    if (key === titles[0]!.key) return pickFate;
    if (key === titles[1]!.key) return NETFLIX;
    if (key === titles[2]!.key) return { services: [{ name: "Crave", logoPath: "/e2e-crave.jpg" }], rentOrBuy: false };
    return NOWHERE;
  });

  const states: [string, Fate, string | null][] = [
    ["service", NETFLIX, "Netflix"],
    ["rent", RENT_ONLY, "Rent or buy only"],
    ["nowhere", NOWHERE, "Not streaming in Canada"],
    ["failed", 500, "Services did not load"],
    ["loading", "held", null],
    [
      "longest",
      { services: [{ name: LONGEST, logoPath: "/e2e-paramount.jpg" }], rentOrBuy: false },
      LONGEST,
    ],
  ];
  for (const scheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [360, 390, 1280]) {
      await page.setViewportSize({ width, height: width === 1280 ? 1000 : 900 });
      for (const [state, fate, words] of states) {
        pickFate = fate;
        await page.goto("/up-next");
        if (words === null) await expect(pickWords(page)).toHaveCount(0);
        else await expect(pickWords(page)).toHaveText(words);
        await expect(logoOf(page, titles[1]!)).toHaveCount(1);
        await expect(logoOf(page, titles[2]!)).toHaveCount(1);
        await boxes(page);
        await page.screenshot({
          path: path.join(SHEET!, `${state}-${width}-${scheme}.png`),
          fullPage: true,
        });
      }
    }
  }
});
