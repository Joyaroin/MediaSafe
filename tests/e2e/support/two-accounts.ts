/**
 * Two accounts in two pages of one browser context (issue #863). A context has one cookie, so
 * signing the second account in signs it in for both pages.
 */
import { eq } from "drizzle-orm";

import { expect, type BrowserContext, type Page } from "@playwright/test";

import * as schema from "@/db/schema";

import { takeSession, withDb } from "./ended-session";
import { seedShowWithSeason, seedWatchlistFilms, type SeededTitle } from "./fixture-library";
import { seedFixtureSession } from "./fixture-session";
import { NOWHERE, standInForPictures, standInForWhereToWatch } from "./where-to-watch";

/** Where a signed-in page says which account it is for (`app/page-account.ts`). */
export const SAID = "mediasafe:page-account";

export const said = (page: Page) => page.evaluate((key) => localStorage.getItem(key), SAID);

/** An account with something on each tab, under names no other account has. */
export interface Reader {
  readonly userId: string;
  readonly name: string;
  readonly show: SeededTitle;
  readonly film: string;
}

/**
 * Seeds a fresh account, then signs it in on the page's context. In that order: a page of the
 * context that is open already fetches its tabs as soon as the cookie is there, and the server
 * keeps what it read, so an account seeded after it would stay empty.
 */
export async function signInReader(page: Page, name: string): Promise<Reader> {
  const session = await seedFixtureSession();
  const { userId } = session;
  await withDb((db) => db.update(schema.user).set({ name }).where(eq(schema.user.id, userId)));
  const show = await seedShowWithSeason(userId, {
    episodes: 3,
    watched: [1],
    name: `${name}'s show ${userId.slice(-8)}`,
  });
  const [film] = await seedWatchlistFilms(userId, 1);
  await takeSession(page, session);
  return { userId, name, show, film: film! };
}

/** A real second page, with what the app asks of elsewhere stood in for. */
export async function newPage(context: BrowserContext): Promise<Page> {
  const page = await context.newPage();
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);
  return page;
}

/** How often the page has loaded since this was called. */
export function countLoads(page: Page): () => number {
  let loads = 0;
  page.on("load", () => (loads += 1));
  return () => loads;
}

/** Everything the page asks the server to do from here: server actions and sign-in's calls. */
export function countSent(page: Page): () => string[] {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "POST") return;
    const path = new URL(request.url()).pathname;
    if (request.headers()["next-action"] !== undefined || path.startsWith("/api/")) sent.push(path);
  });
  return () => sent;
}

/**
 * Keeps the page from hearing what other pages store, so that it has not noticed until it is
 * pressed. To be called before the app opens. `heardNothing` then says the event did come.
 */
export async function swallowStorage(page: Page) {
  await page.addInitScript(() => {
    window.addEventListener(
      "storage",
      (event) => {
        (window as unknown as { swallowed?: boolean }).swallowed = true;
        event.stopImmediatePropagation();
      },
      true,
    );
  });
  return {
    heardNothing: () =>
      expect
        .poll(() => page.evaluate(() => (window as unknown as { swallowed?: boolean }).swallowed))
        .toBe(true),
  };
}

/** A signed-in screen's heading is up, and an account has been said. */
export async function opened(page: Page) {
  await expect.poll(() => said(page)).not.toBeNull();
  await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true })).toBeVisible();
}

/** Where focus is, as a tag name: `BODY` on a freshly opened page. */
export const focused = (page: Page) => page.evaluate(() => document.activeElement?.tagName);
