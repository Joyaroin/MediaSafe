import { expect, test, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFixtureSession, type FixtureSession } from "./support/fixture-session";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";

/**
 * A Tonight row's season, issues #538 and #769: one bar with "N of M" beside it, both from
 * one number, and the line's length, the episode's own. They are asked here through every
 * way a mark from the row can end, which is what only a browser shows: saving, saved, lost,
 * taken back, the take-back lost, and on into the next season.
 *
 * An account of its own per test. The page's clock is stopped before the press, so the hold
 * lasts until the test ends it.
 */

const HOLD_MS = 1_200;

test.use({ storageState: { cookies: [], origins: [] } });

/** The fixture's session cookie, on the server under test. */
const forHost = (cookie: FixtureSession["cookie"]) => ({ ...cookie, domain: "localhost" });

/** A show watched in the future, so it stays Tonight's pick and the other stays a row. */
async function seedRow(
  page: Page,
  show: Omit<Parameters<typeof seedShowWithSeason>[1], "watchedAt">,
): Promise<SeededTitle> {
  const session = await seedFixtureSession();
  const row = await seedShowWithSeason(session.userId, {
    ...show,
    watchedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
  });
  await seedShowWithSeason(session.userId, {
    episodes: 3,
    watched: [1],
    watchedAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
  });
  await lengthsOf(row, (season, episode) => season * 10 + 20 + episode);
  await page.context().addCookies([session.cookie].map(forHost));
  return row;
}

/** Each episode its own length, so the line says whose it is: S1 E3 is 33 minutes. */
async function lengthsOf(
  show: SeededTitle,
  minutes: (season: number, episode: number) => number,
): Promise<void> {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });
  try {
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, show.libraryEntryId));
    const episodes = await db
      .select()
      .from(schema.episode)
      .where(eq(schema.episode.titleId, entry.titleId));
    for (const one of episodes) {
      await db
        .update(schema.episode)
        .set({ runtimeMins: minutes(one.seasonNo, one.episodeNo) })
        .where(eq(schema.episode.id, one.id));
    }
  } finally {
    await pool.end();
  }
}

const rowOf = (page: Page, show: SeededTitle) =>
  page.locator("li", { has: page.getByRole("link", { name: new RegExp(show.titleName) }) });

/** The row says `watched of released`, and its bar is filled that far. */
async function expectSeason(page: Page, show: SeededTitle, watched: number, released: number) {
  const row = rowOf(page, show);
  await expect(row.locator("[data-row-count]")).toHaveText(`${watched} of ${released}`);
  await expect
    .poll(() =>
      row.locator("[data-row-bar]").evaluate((bar) => {
        const box = bar.getBoundingClientRect();
        return (bar.firstElementChild!.getBoundingClientRect().right - box.left) / box.width;
      }),
    )
    .toBeCloseTo(watched / released, 1);
}

async function openStopped(page: Page) {
  /* Counts the writes the page has had answered in full. */
  await page.addInitScript(() => {
    const seen = window as unknown as { answered: number };
    seen.answered = 0;
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      if (new Headers(init?.headers).has("next-action")) {
        void response
          .clone()
          .text()
          .then(() => (seen.answered += 1));
      }
      return response;
    };
  });
  await page.clock.install();
  await page.goto("/up-next");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

const isWrite = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/** Every write waits here until the test says how it ends. */
async function holdWrites(page: Page) {
  const held: Route[] = [];
  await page.route("**/*", (route) => (isWrite(route) ? void held.push(route) : route.fallback()));
  const next = async () => {
    await expect.poll(() => held.length).toBeGreaterThan(0);
    return held.shift()!;
  };
  const answered = () =>
    page.evaluate(() => (window as unknown as { answered: number }).answered);
  return {
    async land() {
      const route = await next();
      const before = await answered();
      await route.continue();
      await expect.poll(answered).toBeGreaterThan(before);
    },
    async lose() {
      await (await next()).abort();
    },
    async refuse() {
      await (await next()).fulfill({ status: 500, body: "no" });
    },
    release: () => page.unroute("**/*"),
  };
}

const mark = (page: Page, show: SeededTitle) =>
  rowOf(page, show).getByRole("button", { name: /^Mark .* watched$/ });
/** The shared message's *Undo*, once a save lands. */
const undo = (page: Page) =>
  page.locator("[data-undo-bar]").getByRole("button", { name: /^Undo marking/ });
/** The tick a row holds on. */
const heldTick = (page: Page, show: SeededTitle) =>
  rowOf(page, show).locator('[role="img"][data-row-action]');

test("the bar, the count and the length through a save that is slow and then lands", async ({
  page,
}) => {
  const show = await seedRow(page, { episodes: 6, watched: [1, 2] });
  await openStopped(page);
  const row = rowOf(page, show);
  await expect(row).toContainText("S1 E3 · Fixture Episode 3 · 33 min");
  await expectSeason(page, show, 2, 6);
  await expect(row.getByRole("link")).toHaveAccessibleName(
    `${show.titleName} — S1 E3, Fixture Episode 3, 33 min, 2 of 6 this season`,
  );

  const writes = await holdWrites(page);
  await mark(page, show).click();
  // Held, and not yet saved: the bar has moved, the line is still the episode just marked.
  await expect(heldTick(page, show)).toBeVisible();
  await expectSeason(page, show, 3, 6);
  await expect(row).toContainText("S1 E3 · Fixture Episode 3 · 33 min");

  // The hold over, the save still on its way.
  await page.clock.runFor(HOLD_MS);
  await expect(mark(page, show)).toBeVisible();
  await expect(row).toContainText("S1 E4 · Fixture Episode 4 · 34 min");
  await expectSeason(page, show, 3, 6);

  await writes.land();
  await expectSeason(page, show, 3, 6);
  await writes.release();
  await page.clock.resume();
  await page.reload();
  await expect(row).toContainText("S1 E4 · Fixture Episode 4 · 34 min");
  await expectSeason(page, show, 3, 6);
});

for (const ending of ["lose", "refuse"] as const) {
  test(`the bar and the count rewind when a save is ${ending === "lose" ? "lost" : "refused"}`, async ({
    page,
  }) => {
    const show = await seedRow(page, { episodes: 6, watched: [1, 2] });
    await openStopped(page);
    const writes = await holdWrites(page);
    await mark(page, show).click();
    await expectSeason(page, show, 3, 6);

    await writes[ending]();
    await expect(mark(page, show)).toBeVisible();
    await expect(rowOf(page, show)).toContainText("S1 E3 · Fixture Episode 3 · 33 min");
    await expectSeason(page, show, 2, 6);

    await writes.release();
    await page.clock.resume();
    await page.reload();
    await expectSeason(page, show, 2, 6);
  });
}

for (const ending of ["land", "lose"] as const) {
  const lands = ending === "land";
  test(`the bar and the count after an Undo that ${lands ? "lands" : "is lost"}`, async ({ page }) => {
    const show = await seedRow(page, { episodes: 6, watched: [1, 2] });
    await openStopped(page);
    const writes = await holdWrites(page);
    await mark(page, show).click();
    await expectSeason(page, show, 3, 6);
    await writes.land();

    await undo(page).click();
    await expectSeason(page, show, 2, 6);
    await writes[ending]();
    await expectSeason(page, show, lands ? 2 : 3, 6);

    await writes.release();
    await page.clock.resume();
    await page.reload();
    await expectSeason(page, show, lands ? 2 : 3, 6);
  });
}

test("the bar stays full under a finish line, and starts again with the next season", async ({
  page,
}) => {
  const show = await seedRow(page, { episodes: 2, watched: [1], nextSeason: 3 });
  await openStopped(page);
  const row = rowOf(page, show);
  await expectSeason(page, show, 1, 2);

  const writes = await holdWrites(page);
  await mark(page, show).click();
  await expect(row.locator(".finish-line", { hasText: "Season 1 done" })).toBeVisible();
  await expectSeason(page, show, 2, 2);

  await page.clock.runFor(HOLD_MS);
  await expect(row).toContainText("S2 E1 · Fixture Episode 1 · 41 min");
  await expectSeason(page, show, 0, 3);

  await writes.land();
  await writes.release();
  await page.clock.resume();
  await page.reload();
  await expect(row).toContainText("S2 E1 · Fixture Episode 1 · 41 min");
  await expectSeason(page, show, 0, 3);
});
