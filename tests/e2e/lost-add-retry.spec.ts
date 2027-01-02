import { expect as baseExpect, type Page } from "@playwright/test";
import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";
import { signIn, withDb } from "./support/ended-session";
import { test } from "./support/fake-title";
import { tab } from "./support/tabs";

/**
 * A lost add's message after the reader has added and removed the same title — issue #861.
 * Every move is the app's own, since a page load would take the message with it.
 */

const expect = baseExpect.configure({ timeout: 20_000 });
test.setTimeout(120_000);

const messages = (page: Page) =>
  page.getByRole("region", { name: "Failed saves" }).locator('[role="alert"]:not([data-leaving])');
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name }).filter({ visible: true }).first();

/** Drops the one save whose arguments `matches`, and waits for its message. */
async function lose(page: Page, matches: (args: unknown[]) => boolean, press: () => Promise<void>) {
  let dropped = false;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (!dropped && request.headers()["next-action"] && matches(request.postDataJSON())) {
      dropped = true;
      await route.abort("failed");
    } else {
      await route.fallback();
    }
  });
  await press();
  await expect(messages(page)).toHaveCount(1);
  expect(dropped).toBe(true);
}

const entries = (userId: string) =>
  withDb((db) =>
    db.select().from(schema.libraryEntry).where(eq(schema.libraryEntry.userId, userId)),
  );

/** From the title's own page. The removal takes the reader to the library. */
async function remove(page: Page, userId: string) {
  await expect(page).toHaveURL(/\/titles\/[0-9a-f-]+/);
  await page.locator('[aria-haspopup="menu"]').filter({ visible: true }).first().click();
  await page.getByRole("menuitem", { name: /^Remove .* from your library$/ }).click();
  await button(page, /^Remove /).click();
  await expect(page).toHaveURL(/\/library$/);
  expect(await entries(userId)).toHaveLength(0);
}

/** The old message is gone, so nothing is left to put the title back, here or after a reload. */
async function staysRemoved(page: Page, userId: string, name: string) {
  await expect.soft(messages(page)).toHaveCount(0);
  if (await messages(page).count()) {
    const answered = page.waitForResponse((response) => !!response.request().headers()["next-action"]);
    await button(page, "Try again").click();
    await answered;
    await expect.soft(messages(page), "after Try again").toHaveCount(0);
  }
  expect(await entries(userId), "the title is back in the library").toHaveLength(0);
  await page.goto("/library");
  await expect(page.getByRole("heading", { name: "Library", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: new RegExp(name) })).toHaveCount(0);
}

for (const [what, first] of [["add", /^Add /], ["add as watched", /^I've seen it/]] as const) {
  test(`a lost ${what} on a title's page is not tried after a later add and removal`, async ({
    page,
    tmdb,
  }) => {
    const film = tmdb();
    const name = `Stand-in film ${film.tmdbId}`;
    const userId = await signIn(page);
    const listId = await withDb(async (db) => {
      const [title] = await db
        .insert(schema.title)
        .values({ kind: "film", tmdbId: film.tmdbId, name, releaseDate: "2024-01-01" })
        .returning();
      const [list] = await db.insert(schema.list).values({ userId, name: "Weekend" }).returning();
      await db
        .insert(schema.listMembership)
        .values({ listId: list!.id, titleId: title!.id, userId, position: 1 });
      return list!.id;
    });
    const open = () => page.getByRole("link", { name: new RegExp(name) }).first().click();

    await page.goto(`/lists/${listId}`);
    await open();
    await lose(page, ([kind, id]) => kind === "film" && id === film.tmdbId, () =>
      button(page, first).click(),
    );
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/lists/${listId}$`));
    await open();
    await button(page, /^Add /).click();
    await remove(page, userId);
    await staysRemoved(page, userId, name);
  });
}

test.describe("on Search", () => {
  test.skip(
    (process.env.TMDB_READ_ACCESS_TOKEN ?? "test-").startsWith("test-"),
    "needs a real TMDB_READ_ACCESS_TOKEN",
  );

  async function search(page: Page, query: string, kind: "show" | "film") {
    await page.getByLabel("Search films and shows").fill(query);
    const row = page.locator(`section[aria-labelledby="search-${kind}-h"] ol > li`).first();
    await expect(row.getByRole("heading", { level: 3, name: new RegExp(query) })).toBeVisible();
    return row;
  }

  async function open(page: Page) {
    const userId = await signIn(page);
    await page.goto("/up-next");
    await tab(page, "/search").click();
    return userId;
  }

  test("a lost add from an earlier search is not tried after a later add and removal", async ({
    page,
  }) => {
    const userId = await open(page);
    const earlier = await search(page, "Arrival", "film");
    await lose(page, ([kind]) => kind === "film", () =>
      earlier.getByRole("button", { name: /^Add / }).click(),
    );
    await search(page, "Fargo", "film");
    const later = await search(page, "Arrival", "film");
    await later.getByRole("button", { name: /^Add / }).click();
    await expect.poll(async () => (await entries(userId)).length).toBe(1);
    await later.getByRole("heading", { level: 3 }).getByRole("link").click();
    await remove(page, userId);
    await staysRemoved(page, userId, "Arrival");
  });

  for (const lost of ["Seen it all", "Not started"] as const) {
    test(`a lost ${lost} goes when its title is removed`, async ({ page }) => {
      const userId = await open(page);
      const row = await search(page, "Dark", "show");
      await row.getByRole("button", { name: /^Add / }).click();
      const chip = (name: string) => row.getByRole("radio", { name: new RegExp(`^${name}`) });
      await expect.poll(async () => (await entries(userId)).length).toBe(1);
      const [entry] = await entries(userId);
      if (lost === "Not started") {
        await chip("Seen it all").click();
        await expect
          .poll(() => withDb((db) => db.$count(schema.watch, eq(schema.watch.userId, userId))))
          .toBeGreaterThan(0);
      }
      await lose(page, ([id]) => id === entry!.id, () => chip(lost).click());
      await row.getByRole("heading", { level: 3 }).getByRole("link").click();
      await remove(page, userId);
      await staysRemoved(page, userId, "Dark");
    });
  }
});
