import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { drizzle } from "drizzle-orm/neon-serverless";

import { readerDay } from "@/app/(signed-in)/up-next/upcoming-grouping";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Coming up as one dated list of episodes and films (spec #722, section 11; issue #774):
 * the order, where a row goes, a long name at every width, and the loading screen's shape.
 * The words and the headings are `tests/upcoming-grouping.test.ts`'s.
 */

/** One word too long for any column, so it must be split. */
const LONG = `Fixture ${"Unbrokenword".repeat(8)} and the rest of a long name`;

/** A limit that only stops a hang. */
const PATIENCE = { timeout: 30_000 };

/** `entry` ids in the order the list must draw them, a show once for each of its days. */
let expected: { id: string; name: string }[];

/** The fixture account reads in UTC. */
function dayAhead(ahead: number): string {
  return readerDay("UTC", new Date(Date.now() + ahead * 86_400_000));
}

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  const userId = session.userId;
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });
  const tag = randomUUID().slice(0, 8);

  async function seed(
    kind: "show" | "film",
    name: string,
    values: { releaseDate?: string; posterPath?: string | null },
  ) {
    const [title] = await db
      .insert(schema.title)
      .values({
        kind,
        tmdbId: Math.floor(Math.random() * 200_000_000),
        name,
        releaseYear: 2024,
        inProduction: kind === "show" ? true : undefined,
        posterPath: values.posterPath === undefined ? `/${randomUUID()}.jpg` : values.posterPath,
        releaseDate: values.releaseDate,
      })
      .returning({ id: schema.title.id });
    const [entry] = await db
      .insert(schema.libraryEntry)
      .values({ userId, titleId: title.id })
      .returning({ id: schema.libraryEntry.id });
    return { titleId: title.id, id: entry.id, name };
  }

  /** A show with its first episode watched, and one more on each of `days`. */
  async function show(name: string, days: readonly number[], posterPath?: null) {
    const one = await seed("show", name, { posterPath });
    const episodes = await db
      .insert(schema.episode)
      .values(
        [-30, ...days].map((ahead, index) => ({
          titleId: one.titleId,
          tmdbEpisodeId: Math.floor(Math.random() * 2_000_000_000),
          seasonNo: 1,
          episodeNo: index + 1,
          name: `Episode ${index + 1}`,
          airDate: dayAhead(ahead),
        })),
      )
      .returning({ id: schema.episode.id, episodeNo: schema.episode.episodeNo });
    await db.insert(schema.watch).values({
      userId,
      libraryEntryId: one.id,
      titleId: one.titleId,
      episodeId: episodes.find((episode) => episode.episodeNo === 1)!.id,
      watchedAt: new Date(),
      source: "e2e-fixture",
      sourceKey: randomUUID(),
    });
    return one;
  }

  const film = (name: string, ahead: number) =>
    seed("film", name, { releaseDate: dayAhead(ahead) });

  try {
    const mango = await show(`Mango show ${tag}`, [2, 5]);
    const apple = await film(`Apple film ${tag}`, 2);
    const zebra = await film(`Zebra film ${tag}`, 2);
    const early = await film(`Zulu film ${tag}`, 1);
    const long = await show(LONG, [6], null);
    const far = await show(`Faraway show ${tag}`, [40, 47]);

    // By date, then by name: a film between two shows' dates and a show between two films.
    expected = [early, apple, mango, zebra, mango, long, far];
  } finally {
    await pool.end();
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "coming-up-list-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "coming-up-list-session.json") });

const rows = (page: Page) => page.locator("main section li a");

async function open(page: Page): Promise<void> {
  await page.goto("/coming-up");
  await expect(rows(page).first()).toBeVisible(PATIENCE);
}

test("episodes and films are one list by date, then by name, and each row opens its title", async ({
  page,
}) => {
  await open(page);

  await expect(rows(page)).toHaveCount(expected.length);
  for (const [index, one] of expected.entries()) {
    await expect(rows(page).nth(index)).toHaveAttribute("href", `/titles/${one.id}`);
    await expect(rows(page).nth(index)).toContainText(one.name);
  }
  await expect(page.getByRole("heading", { name: "Upcoming films" })).toHaveCount(0);

  // Each title once: the show's two rows lead to one place.
  for (const one of new Map(expected.map((each) => [each.id, each])).values()) {
    await open(page);
    await page.locator(`main a[href="/titles/${one.id}"]`).first().click();
    await expect(page).toHaveURL(new RegExp(`/titles/${one.id}$`), PATIENCE);
    await expect(page.getByRole("heading", { level: 1, name: one.name })).toBeVisible(PATIENCE);
  }
});

test("a row opens from the keyboard", async ({ page }) => {
  await open(page);
  const first = rows(page).first();

  // Tab until the first row has the focus, and no further than a screen's controls.
  for (let press = 0; press < 30; press += 1) {
    if (await first.evaluate((el) => el === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(first).toBeFocused();
  expect(await first.evaluate((el) => el.matches(":focus-visible"))).toBe(true);

  await page.keyboard.press("Enter");

  await expect(page).toHaveURL(new RegExp(`/titles/${expected[0].id}$`), PATIENCE);
});

/** Every line of a row's words that is wider than its box, and every part past the screen. */
function spills(row: Locator): Promise<string[]> {
  return row.evaluate((el) =>
    [el, ...el.querySelectorAll("time, p, span")].flatMap((part) => {
      const box = part.getBoundingClientRect();
      const past = box.left < 0 || box.right > document.documentElement.clientWidth;
      const wider = part.scrollWidth > part.clientWidth && part.clientWidth > 0;
      return past || wider ? [`${part.tagName}: ${part.textContent}`] : [];
    }),
  );
}

for (const width of [320, 390, 1024, 1280]) {
  test(`a long name's words fit, and the page never scrolls sideways, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await open(page);

    const long = rows(page).filter({ hasText: LONG });
    await expect(long).toHaveCount(1);
    const name = long.locator("p").first();
    // The long name is on screen over two lines, so it was wrapped and its word split.
    const lines = await name.evaluate(
      (el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight),
    );
    expect(Math.round(lines)).toBe(2);
    // With no artwork, its initials stand in the poster's place.
    await expect(long.locator("[data-initials]")).toBeVisible();

    for (const row of await rows(page).all()) expect(await spills(row)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width,
    );
  });
}

/** Where a poster starts across the screen, and how wide it is. */
const across = (poster: Locator) =>
  poster.evaluate((el) => {
    const box = el.getBoundingClientRect();
    return { left: Math.round(box.left), width: Math.round(box.width) };
  });

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1280, height: 900 },
]) {
  test(`a slow read shows a loading screen in the list's shape, at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    let held = 0;
    await page.route("**/coming-up**", async (route) => {
      const headers = route.request().headers();
      if (headers["rsc"] === "1" && !headers["next-router-prefetch"]) {
        held += 1;
        await answered;
      }
      await route.continue();
    });

    await page.goto("/up-next");
    await page.locator('a[href="/coming-up"]').filter({ visible: true }).first().click();

    const waiting = page.getByRole("status").filter({ hasText: "Reading" });
    await expect(waiting).toBeVisible(PATIENCE);
    expect(held).toBeGreaterThan(0);
    await expect(rows(page)).toHaveCount(0);
    const skeleton = await across(waiting.locator("li span.aspect-\\[2\\/3\\]").first());

    answer();
    await expect(rows(page).first()).toBeVisible(PATIENCE);
    await expect(waiting).toHaveCount(0);
    // The row's own entrance may still be moving it down; across, it is where it stays.
    expect(await across(rows(page).first().locator(".poster"))).toEqual(skeleton);
  });
}
