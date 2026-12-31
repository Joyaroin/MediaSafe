import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, webkit, type Page } from "@playwright/test";
import { drizzle } from "drizzle-orm/neon-serverless";

import { readerDay } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedWatchingShow } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Opening a title in WebKit, Safari's engine, on a phone (issue #813): it crashed the page
 * inside `document.getAnimations()`, which the app no longer calls (`eslint.config.mjs`).
 * The first press of a browser often passes, so each press gets a fresh one. Nothing here
 * calls `document.getAnimations()` either.
 */

const BROWSERS = 12;

const state = path.join(__dirname, ".auth", "webkit-crash-session.json");

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  await seedWatchingShow(session.userId);
  await seedWatchingShow(session.userId);
  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    for (const [at, ahead] of [0, 1, 2, 3, 4, 5, 8, 12, 20].entries()) {
      const [film] = await db
        .insert(schema.title)
        .values({
          kind: "film",
          tmdbId: Math.floor(Math.random() * 200_000_000),
          name: `Crash film ${at} ${randomUUID().slice(0, 8)}`,
          releaseYear: 2026,
          releaseDate: readerDay("UTC", new Date(Date.now() + ahead * 86_400_000)),
          posterPath: at % 3 === 2 ? null : `/${randomUUID()}.jpg`,
        })
        .returning({ id: schema.title.id });
      await db.insert(schema.libraryEntry).values({ userId: session.userId, titleId: film.id });
    }
  } finally {
    await pool.end();
  }
  mkdirSync(path.dirname(state), { recursive: true });
  writeFileSync(state, JSON.stringify(toStorageState(session)));
});

/** The title's screen or its loading screen is drawn, so the pressed one has left the page. */
const titleDrawn = (page: Page) =>
  expect(page.locator("main [data-title-poster]").filter({ visible: true })).toHaveCount(1, {
    timeout: 20_000,
  });

/** The copy has gone, and the page still answers. */
async function landed(page: Page): Promise<void> {
  await expect(page.locator("body > .poster-grow")).toHaveCount(0, { timeout: 20_000 });
  await page.evaluate(
    () => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
  );
}

const FROM = [
  { name: "Coming up", at: "/coming-up", link: 'main a[href*="/titles/"]' },
  /* A row's: the featured card's title only fades. */
  { name: "Tonight", at: "/up-next", link: 'main li a[href^="/titles/"]:has(.poster)' },
  { name: "Library", at: "/library", link: "main button:has(.poster)" },
] as const;

const CASES = [
  ...FROM.map((from) => ({
    name: `a title opened from ${from.name}`,
    from,
    then: async (page: Page) => {
      await expect(page).toHaveURL(/\/titles\//, { timeout: 20_000 });
    },
  })),
  {
    name: "a tab pressed as soon as a title is drawn",
    from: FROM[0],
    then: async (page: Page) => {
      await titleDrawn(page);
      await page.locator('nav.phone-tab-bar a[href="/library"]').tap();
      await expect(page).toHaveURL(/\/library$/, { timeout: 20_000 });
    },
  },
  {
    name: "back as soon as a title is drawn",
    from: FROM[0],
    then: async (page: Page) => {
      await titleDrawn(page);
      await page.goBack();
      await expect(page).toHaveURL(/\/coming-up$/, { timeout: 20_000 });
    },
  },
];

for (const { name, from, then } of CASES) {
  test(`in WebKit, ${name} doesn't crash the page`, async ({ baseURL }) => {
    test.skip(
      !existsSync(webkit.executablePath()),
      "WebKit isn't installed here: `npx playwright install webkit` installs it.",
    );
    test.setTimeout(600_000);

    const results: string[] = [];
    for (let press = 0; press < BROWSERS; press += 1) {
      const browser = await webkit.launch();
      let crashed = false;
      try {
        const context = await browser.newContext({
          baseURL,
          viewport: { width: 390, height: 844 },
          hasTouch: true,
          isMobile: true,
          reducedMotion: "no-preference",
          storageState: state,
        });
        /* Whether a copy ever flew: without one, nothing was tried. */
        await context.addInitScript(() => {
          new MutationObserver((_, observer) => {
            if (document.querySelector("body > .poster-grow") === null) return;
            document.documentElement.dataset.flew = "";
            observer.disconnect();
          }).observe(document, { childList: true, subtree: true });
        });
        const page = await context.newPage();
        page.on("crash", () => (crashed = true));
        page.setDefaultTimeout(20_000);
        try {
          await page.goto(from.at);
          await page.waitForLoadState("networkidle");
          const rows = page.locator(from.link).filter({ visible: true });
          await rows.first().waitFor();
          await rows.nth(press % (await rows.count())).tap();
          await then(page);
          await landed(page);
          await expect(page.locator("html[data-flew]")).toHaveCount(1);
          results.push(crashed ? "CRASH" : "ok");
        } catch (error) {
          if (!crashed && !String(error).includes("crashed")) throw error;
          results.push("CRASH");
        }
      } finally {
        await browser.close().catch(() => {});
      }
    }

    console.log(`${name}: ${results.join(" ")}`);
    expect(results).toEqual(Array<string>(BROWSERS).fill("ok"));
  });
}
