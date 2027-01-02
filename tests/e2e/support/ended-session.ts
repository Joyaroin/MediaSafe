import { expect, type Cookie, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFixtureSession, type FixtureSession } from "./fixture-session";
import { toStorageState } from "./storage-state";

/**
 * What the specs about a session that ends under a reader share: signing in as a fresh
 * account, ending its session on the server, and watching what the page does about it.
 */

/** What sign-in says after a write was lost to an ended session (issue #697). */
export const LOST_CHANGE =
  "You were signed out, so your last change was not saved. Sign in and make it again.";

export async function signIn(page: Page, options?: Parameters<typeof seedFixtureSession>[0]) {
  const session = await seedFixtureSession(options);
  await takeSession(page, session);
  return session.userId;
}

/** The browser's cookie becomes this session's, for every page of the context. */
export async function takeSession(page: Page, session: FixtureSession) {
  await page.context().clearCookies();
  await page.context().addCookies(toStorageState(session).cookies as Cookie[]);
}

export async function withDb<T>(run: (db: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>) {
  const pool = createPool(requireDatabaseUrl());
  try {
    return await run(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

/** The session row goes and the browser keeps its cookie: what an expired session is. The
 *  first action it refuses takes the cookie too. */
export const endSessions = (userId: string) =>
  withDb(async (db) => {
    const gone = await db.delete(schema.session).where(eq(schema.session.userId, userId)).returning();
    expect(gone).toHaveLength(1);
    return gone;
  });

/**
 * For a reader who signs in again in another tab. Called while signed in, it keeps the
 * browser's cookies; the call it returns puts them and the ended session back.
 */
export async function signInElsewhere(page: Page) {
  const cookies = await page.context().cookies();
  return async (sessions: Awaited<ReturnType<typeof endSessions>>) => {
    await withDb((db) => db.insert(schema.session).values(sessions));
    await page.context().addCookies(cookies);
  };
}

/** What each watched page has done, kept here: a lost write loads sign-in as a new document. */
const watched = new WeakMap<Page, { reports: string[]; failure: boolean }>();

/**
 * Records what the page hands to Sentry, and whether any of `failures` came on screen after
 * this call: one the page already showed is not counted again. Whether there is a DSN is set
 * here, not left to `.env`: without one nothing is reported at all.
 */
export async function watchPage(page: Page, failures: string | string[], { dsn = true } = {}) {
  if (!watched.has(page)) {
    await page.exposeFunction("sawReport", (error: string) => watched.get(page)!.reports.push(error));
    await page.exposeFunction("sawFailure", () => void (watched.get(page)!.failure = true));
  }
  watched.set(page, { reports: [], failure: false });
  await page.evaluate(
    ({ failures, dsn }) => {
      const tell = window as unknown as {
        sawReport: (error: string) => void;
        sawFailure: () => void;
      };

      type Client = {
        getDsn: () => object | undefined;
        captureException: (error: unknown) => string;
      };
      type Carrier = { defaultCurrentScope: { getClient: () => Client } };
      const sentry = (window as unknown as { __SENTRY__: Record<string, unknown> }).__SENTRY__;
      const client = (sentry[sentry.version as string] as Carrier).defaultCurrentScope.getClient();
      client.getDsn = () => (dsn ? {} : undefined);
      let reports = 0;
      client.captureException = (error) => {
        tell.sawReport(String(error));
        return String((reports += 1));
      };

      const shown = (failure: string) => (document.body.textContent ?? "").split(failure).length - 1;
      const before = failures.map(shown);
      new MutationObserver(() => {
        if (failures.some((failure, i) => shown(failure) > before[i]!)) tell.sawFailure();
      }).observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    },
    { failures: [failures].flat(), dsn },
  );
}

/** Asks the page first, so whatever it told us before now has arrived. */
export const seen = async (page: Page) => {
  await page.evaluate(() => {});
  return watched.get(page)!;
};

export async function expectSignIn(page: Page) {
  await expect(page).toHaveURL(/\/sign-in$/);
  await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
}
