import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, type BrowserContext, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { PUT_AWAY_COOKIE, readPutAway, writePutAway } from "@/app/(signed-in)/up-next/put-away-cookie";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { test } from "./support/fake-title";
import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

test.use({ storageState: { cookies: [], origins: [] }, timezoneId: "UTC" });

const DAY = 86_400_000;
/** `--dur-travel`: how long *Not tonight* ignores a press after the last one. */
const RISE_MS = 420;
const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const mark = (page: Page) => featured(page).getByRole("button", { name: /^Mark / });
const notTonight = (page: Page) => featured(page).getByRole("button", { name: "Not tonight", exact: true });
const bringBack = (page: Page) => page.getByRole("button", { name: "Bring back", exact: true });
const message = (page: Page) => page.locator("[data-undo-bar]");
const tonight = (page: Page) => page.getByRole("heading", { level: 1, name: "Tonight" });
const countLine = (page: Page, count: number) =>
  page.getByRole("main").getByText(`${count} put away until tomorrow`, { exact: true });
const choice = (page: Page, name: string) => page
  .getByRole("group", { name: "How long have you got?" })
  .getByRole("button", { name, exact: true });

async function signIn(context: BrowserContext) {
  const session = await seedFixtureSession();
  await context.addCookies(toStorageState(session).cookies as never);
  return session.userId;
}

async function open(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/up-next");
  await expect(tonight(page)).toBeVisible();
  await page.waitForLoadState("networkidle");
}

async function openStopped(page: Page) {
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

async function show(userId: string, name: string, daysAgo: number, runtimeMins?: number) {
  const title = await seedShowWithSeason(userId, {
    name,
    episodes: 4,
    watched: [1],
    watchedAt: new Date(Date.now() - daysAgo * DAY),
  });
  if (runtimeMins !== undefined) {
    await editTitle(title.libraryEntryId, async (db, id) => {
      await db.update(schema.episode).set({ runtimeMins }).where(eq(schema.episode.titleId, id));
    });
  }
  return title;
}

async function editTitle(
  libraryEntryId: string,
  edit: (db: ReturnType<typeof drizzle<typeof schema>>, id: string) => Promise<void>,
) {
  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    const entry = await db.query.libraryEntry.findFirst({ where: (row, { eq }) => eq(row.id, libraryEntryId) });
    await edit(db, entry!.titleId);
  } finally {
    await pool.end();
  }
}

async function namedFilm(userId: string, name: string, tmdbId?: number) {
  const film = await seedFilm(userId, { tmdbId });
  await editTitle(film.libraryEntryId, async (db, id) => {
    await db.update(schema.title).set({
      name,
      releaseDate: new Date().toISOString().slice(0, 10),
    }).where(eq(schema.title.id, id));
  });
  return { ...film, titleName: name };
}

/** The ids the cookie holds, read as at `now`: a page with a clock of its own hands it in. */
async function saved(context: BrowserContext, now = new Date()): Promise<string[]> {
  const stored = (await context.cookies()).find(({ name }) => name === PUT_AWAY_COOKIE);
  const header = stored === undefined ? null : `${stored.name}=${stored.value}`;
  return readPutAway(header, now).map(({ id }) => id);
}

/** Off Tonight and back again, with no reload: by the tabs, or by opening the pick's title. */
async function leaveAndComeBack(page: Page, by: "the tabs" | "the next pick's title") {
  if (by === "the tabs") {
    const tab = (name: string) =>
      page.getByRole("link", { name, exact: true }).filter({ visible: true });
    await tab("Library").click();
    await expect(page).toHaveURL(/\/library/);
    await tab("Tonight").click();
  } else {
    await featured(page).getByRole("heading").getByRole("link").click();
    await expect(page).toHaveURL(/\/titles\//);
    await page.getByRole("link", { name: "Back to Tonight" }).filter({ visible: true }).click();
  }
  await expect(page).toHaveURL(/\/up-next$/);
  await expect(featured(page)).toBeVisible();
}

test("the first HTML keeps a put-away pick out of Tonight and leaves the dated and library screens alone", async ({
  page, context, tmdb,
}) => {
  const userId = await signIn(context);
  const released = await namedFilm(userId, "Night Train", tmdb().tmdbId);
  const response = await page.request.get("/up-next");
  const pickHTML = `data-featured="${released.libraryEntryId}"`;
  expect(await response.text()).toContain(pickHTML);
  await open(page);
  const dates = page.getByRole("region", { name: "Coming up" });
  await expect(dates.getByText(released.titleName)).toBeVisible();
  await notTonight(page).press("Enter");
  await expect(bringBack(page)).toBeFocused();
  await expect(page.getByRole("heading", { name: "That's everything for tonight" })).toBeVisible();
  await expect(dates.getByText(released.titleName)).toBeVisible();
  await expect.poll(() => saved(context)).toEqual([released.libraryEntryId]);

  const html = await (await page.request.get("/up-next")).text();
  expect(html).not.toContain(pickHTML);
  expect(html).toContain("Everything ready to watch is put away until tomorrow.");
  expect(html).not.toContain("Nothing queued for tonight");
  await page.reload();
  await expect(bringBack(page)).toBeVisible();
  await expect(dates.getByText(released.titleName)).toBeVisible();

  await page.goto("/coming-up");
  await expect(page.getByRole("main").getByText(released.titleName, { exact: true })).toBeVisible();
  await page.goto("/library");
  await page.getByRole("group", { name: "What to show" }).getByRole("button", { name: "Films" }).press("Enter");
  await expect(page.getByRole("main").getByText(released.titleName, { exact: true })).toBeVisible();
  await page.goto(`/titles/${released.libraryEntryId}`);
  await expect(page.getByRole("heading", { name: released.titleName, exact: true })).toBeVisible();
});

test("two tabs that put away different picks keep one another's changes", async ({ page, context }) => {
  const userId = await signIn(context);
  const series = await show(userId, "Lighthouse", 1);
  const film = await namedFilm(userId, "Night Train");
  const other = await context.newPage();
  await Promise.all([openStopped(page), openStopped(other)]);
  await choice(other, "A film").press("Enter");
  await expect(featured(page)).toContainText(series.titleName);
  await expect(featured(other)).toContainText(film.titleName);

  await notTonight(page).press("Enter");
  await expect(message(page)).toContainText(series.titleName);
  await expect.poll(() => page.evaluate(() => document.cookie)).toContain(series.libraryEntryId);
  await expect(featured(other)).toContainText(film.titleName);
  await notTonight(other).press("Enter");
  await expect(message(other)).toContainText(film.titleName);
  await expect.poll(async () => new Set(await saved(context)))
    .toEqual(new Set([series.libraryEntryId, film.libraryEntryId]));

  await bringBack(page).press("Enter");
  await expect(tonight(page)).toBeFocused();
  await expect(message(page)).toHaveCount(0);
  await expect.poll(() => saved(context)).toEqual([film.libraryEntryId]);
  await other.clock.resume();
  await other.reload();
  await expect(featured(other)).toContainText(series.titleName);
  await expect(countLine(other, 1)).toBeVisible();
});

test.describe("on a device in Toronto, with the reader's account in UTC", () => {
  test.use({ timezoneId: "America/Toronto" });

  test("putting away a title after 05:00 brings yesterday's pick back without saving it again", async ({
    page, context,
  }) => {
    const userId = await signIn(context);
    const first = await show(userId, "Lighthouse", 1);
    const next = await show(userId, "Tidal Pool", 2);
    const morning = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 15, 10));
    await page.clock.setFixedTime(new Date(+morning - 60_000));
    await open(page);
    await expect(featured(page)).toContainText(first.titleName);
    await notTonight(page).press("Enter");
    await expect(featured(page)).toContainText(next.titleName);
    await expect(mark(page)).toBeFocused();
    const before = new Date(+morning - 60_000);
    await expect.poll(() => saved(context, before)).toEqual([first.libraryEntryId]);

    await page.clock.setFixedTime(morning);
    await expect(notTonight(page)).toBeEnabled();
    await notTonight(page).press("Enter");
    await expect(featured(page)).toContainText(first.titleName);
    await expect(countLine(page, 1)).toBeVisible();
    /* As at a minute before 05:00: yesterday's entry, were it written again, would be read. */
    await expect.poll(() => saved(context, before)).toEqual([next.libraryEntryId]);
    await page.reload();
    await expect(featured(page)).toContainText(first.titleName);
  });
});

for (const by of ["the tabs", "the next pick's title"] as const) {
  test(`Undo brings the title back after leaving Tonight by ${by} and returning`, async ({
    page,
    context,
  }) => {
    const userId = await signIn(context);
    const first = await show(userId, "Lighthouse", 1);
    const next = await show(userId, "Tidal Pool", 2);
    await open(page);
    await expect(featured(page)).toContainText(first.titleName);
    await notTonight(page).click();
    await expect(featured(page)).toContainText(next.titleName);
    await expect(message(page)).toContainText(first.titleName);

    await leaveAndComeBack(page, by);
    await expect(featured(page)).toContainText(next.titleName);
    await expect(countLine(page, 1)).toBeVisible();
    await message(page).getByRole("button", { name: "Undo", exact: true }).click();

    await expect(featured(page)).toContainText(first.titleName);
    await expect(bringBack(page)).toHaveCount(0);
    await expect.poll(() => saved(context)).toEqual([]);
  });
}

test("with everything put away, Show any length hands the keyboard to Bring back", async ({
  page,
  context,
}) => {
  const userId = await signIn(context);
  await show(userId, "Lighthouse", 1, 90);
  await open(page);
  await notTonight(page).press("Enter");
  await choice(page, "Half an hour").press("Enter");
  const showAny = page.getByRole("button", { name: "Show any length", exact: true });
  await showAny.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "That's everything for tonight" })).toBeVisible();
  await expect(bringBack(page)).toBeFocused();
});

for (const refusal of ["rejects", "silently drops"] as const) {
  test(`when the browser ${refusal} the cookie, Not tonight works until reload`, async ({ page, context }) => {
    const userId = await signIn(context);
    const first = await show(userId, "Lighthouse", 1);
    const next = await show(userId, "Tidal Pool", 2);
    await page.addInitScript(({ name, refusal }) => {
      let attempts = 0;
      Object.defineProperty(document, "putAwayCookieAttempts", { get: () => attempts });
      const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
      Object.defineProperty(document, "cookie", {
        get: () => cookie.get!.call(document),
        set: (value: string) => {
          if (value.startsWith(`${name}=`)) {
            attempts += 1;
            if (refusal === "rejects") throw new DOMException("Refused", "SecurityError");
            return;
          }
          cookie.set!.call(document, value);
        },
      });
    }, { name: PUT_AWAY_COOKIE, refusal });
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    await open(page);
    await expect(featured(page)).toContainText(first.titleName);
    await notTonight(page).press("Enter");
    await expect(featured(page)).toContainText(next.titleName);
    await expect(message(page)).toContainText(first.titleName);
    await expect.poll(() => page.evaluate(() => Reflect.get(document, "putAwayCookieAttempts"))).toBe(1);
    expect(await saved(context)).toEqual([]);
    /* Only a load forgets it: a title opened and closed is not one. */
    await leaveAndComeBack(page, "the next pick's title");
    await expect(featured(page)).toContainText(next.titleName);
    await expect(countLine(page, 1)).toBeVisible();
    await page.reload();
    await expect(featured(page)).toContainText(first.titleName);
    await expect(bringBack(page)).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("Undo takes back just the last title when it is too long for the time choice", async ({ page, context }) => {
  const userId = await signIn(context);
  const first = await show(userId, "Tidal Pool", 1, 20);
  const long = await show(userId, "Lighthouse", 2, 90);
  const short = await show(userId, "The Cove", 3, 25);
  await openStopped(page);
  await expect(featured(page)).toContainText(first.titleName);
  await notTonight(page).press("Enter");
  await expect(featured(page)).toContainText(long.titleName);
  await page.clock.runFor(RISE_MS);
  await notTonight(page).press("Enter");
  await expect(countLine(page, 2)).toBeVisible();
  await choice(page, "Half an hour").press("Enter");
  await expect(featured(page)).toContainText(short.titleName);

  await expect(message(page)).toContainText(long.titleName);
  await message(page).getByRole("button", { name: "Undo", exact: true }).press("Enter");
  await expect(countLine(page, 1)).toBeVisible();
  await expect(featured(page)).toContainText(short.titleName);
  await expect.poll(() => saved(context)).toEqual([first.libraryEntryId]);
  await choice(page, "Any length").press("Enter");
  await expect(featured(page)).toContainText(long.titleName);
});

test("when the last film goes, keyboard focus moves to Show any length", async ({ page, context }) => {
  const userId = await signIn(context);
  await namedFilm(userId, "Night Train");
  await open(page);
  await choice(page, "A film").press("Enter");
  await expect(featured(page)).toContainText("Night Train");
  await notTonight(page).press("Enter");
  await expect(page.getByRole("heading", { name: "No more films tonight" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Show any length", exact: true })).toBeFocused();
});

test("Bring back returns the 13 films that fit the screen and ignores an id from another reader", async ({
  page, context, baseURL,
}) => {
  const userId = await signIn(context);
  const ids: string[] = [];
  for (let index = 0; index < 14; index += 1) ids.push((await seedFilm(userId)).libraryEntryId);
  const outsider = await seedFixtureSession();
  const foreign = (await seedFilm(outsider.userId)).libraryEntryId;
  const now = new Date();
  const until = Math.floor((+now + DAY) / 1000) * 1000;
  const value = writePutAway([...ids, foreign].map((id) => ({ id, until })), now, false)
    .split(";")[0].slice(PUT_AWAY_COOKIE.length + 1);
  await context.addCookies([{ name: PUT_AWAY_COOKIE, value, url: baseURL! }]);
  await open(page);
  await expect(countLine(page, 14)).toBeVisible();
  await choice(page, "A film").press("Enter");
  await expect(page.getByRole("heading", { name: "No more films tonight" })).toBeVisible();
  await bringBack(page).press("Enter");
  await expect(tonight(page)).toBeFocused();
  await expect(featured(page)).toHaveCount(1);
  await expect(page.getByRole("region", { name: "More films" }).getByRole("listitem")).toHaveCount(12);
  await expect(bringBack(page)).toHaveCount(0);
  await expect.poll(() => saved(context)).toEqual([foreign]);
});

test("the put-away action can be reached in landscape and its Undo stays on screen", async ({
  page, context,
}) => {
  const userId = await signIn(context);
  await show(userId, "Lighthouse", 1);
  await show(userId, "Tidal Pool", 2);
  await page.setViewportSize({ width: 844, height: 390 });
  await openStopped(page);
  const y = () => page.evaluate(() => window.scrollY);
  expect(await y()).toBe(0);
  await page.mouse.wheel(0, 360);
  await expect.poll(y).toBeGreaterThan(0);
  await notTonight(page).click();
  await expect(featured(page)).toContainText("Tidal Pool");
  await expect(message(page)).toContainText("Lighthouse");
  const undo = message(page).getByRole("button", { name: "Undo", exact: true });
  await expect(undo).toBeInViewport({ ratio: 1 });
  await undo.click();
  await expect(featured(page)).toContainText("Lighthouse");
});

const SHEET = process.env.PUT_AWAY_SHEET;

test("pictures of the put-away states", async ({ page, context }) => {
  test.skip(!SHEET, "Set PUT_AWAY_SHEET to an external directory for pictures.");
  test.setTimeout(90_000);
  mkdirSync(SHEET!, { recursive: true });

  for (const width of [390, 1280]) {
    for (const colorScheme of ["light", "dark"] as const) {
      await context.clearCookies();
      const userId = await signIn(context);
      const titles = [
        await show(userId, "Lighthouse", 1, 48),
        await show(userId, "Tidal Pool", 2, 31),
        await namedFilm(userId, "Night Train"),
      ];
      const colours = ["#254766", "#126957", "#ac7137"];
      for (const [index, { libraryEntryId }] of titles.entries()) {
        await editTitle(libraryEntryId, async (db, id) => {
          await db.update(schema.title).set({ posterPath: null, posterColour: colours[index] })
            .where(eq(schema.title.id, id));
        });
      }
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme });
      await openStopped(page);
      await page.evaluate(() => document.fonts.ready);
      const capture = (name: string) => page.screenshot({
        path: path.join(SHEET!, `${name}-${width}-${colorScheme}.png`),
        fullPage: true,
        animations: "disabled",
      });

      await expect(mark(page)).toBeVisible();
      await expect(notTonight(page)).toBeVisible();
      await capture("both-buttons");
      await notTonight(page).press("Enter");
      await expect(message(page)).toContainText("Lighthouse");
      await capture("put-away-message");
      await choice(page, "A film").press("Enter");
      await page.clock.runFor(RISE_MS);
      await notTonight(page).press("Enter");
      await expect(page.getByRole("heading", { name: "No more films tonight" })).toBeVisible();
      await capture("no-more-films");

      await choice(page, "Any length").press("Enter");
      await expect(countLine(page, 2)).toBeVisible();
      await capture("two-put-away");
      await page.clock.runFor(RISE_MS);
      await notTonight(page).press("Enter");
      await expect(page.getByRole("heading", { name: "That's everything for tonight" })).toBeVisible();
      await capture("all-put-away");
      await page.clock.resume();
    }
  }
});
