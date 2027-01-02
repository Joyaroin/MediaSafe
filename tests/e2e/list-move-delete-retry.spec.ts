import { expect as baseExpect, test, type Locator, type Page, type Route } from "@playwright/test";
import { and, eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";
import { seedShowWithSeason } from "./support/fixture-library";

const expect = baseExpect.configure({ timeout: 15_000 });
test.setTimeout(90_000);

const listName = "Weekend";
const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true });
const messages = (page: Page) =>
  page.getByRole("region", { name: "Failed saves" }).locator('[role="alert"]:not([data-leaving])');
const row = (page: Page) => page.getByRole("link", { name: /Weekend/ }).filter({ visible: true });
const menu = (page: Page) => page.getByLabel(`More for ${listName}`).filter({ visible: true });

async function openList(page: Page, names: string[] = []) {
  const userId = await signIn(page);
  const [list] = await withDb((db) =>
    db.insert(schema.list).values({ userId, name: listName }).returning(),
  );
  for (const [index, name] of names.entries()) {
    const show = await seedShowWithSeason(userId, { name, episodes: 1, watched: [] });
    await withDb(async (db) => {
      const [entry] = await db.select().from(schema.libraryEntry)
        .where(eq(schema.libraryEntry.id, show.libraryEntryId));
      await db.insert(schema.listMembership).values({
        userId, listId: list!.id, titleId: entry!.titleId, position: index + 1,
      });
    });
  }
  await page.goto(`/lists/${list!.id}`);
  await expect.poll(() => menu(page).evaluate((node) =>
    Object.keys(node).some((key) => key.startsWith("__reactProps")),
  )).toBe(true);
  return list!.id;
}

async function hold(page: Page, args: (values: unknown[]) => boolean) {
  let held: Route | undefined;
  await page.route("**/*", (route) => {
    const request = route.request();
    if (!held && request.headers()["next-action"] && args(request.postDataJSON())) {
      held = route;
      return;
    }
    return route.fallback();
  });
  return async () => {
    await expect.poll(() => held !== undefined).toBe(true);
    return held!;
  };
}

async function deleteList(page: Page) {
  await menu(page).click();
  await button(page, "Delete list").click();
  const dialog = page.getByRole("dialog");
  await button(dialog, "Delete list").click();
  return dialog;
}

test("a delete saved without an answer can be retried", async ({ page }) => {
  const id = await openList(page);
  const held = await hold(page, (args) => args.length === 1 && args[0] === id);
  const dialog = await deleteList(page);
  const request = await held();
  await expect(button(dialog, "Deleting")).toBeDisabled();
  expect((await request.fetch()).ok()).toBe(true);
  expect(await withDb((db) =>
    db.select().from(schema.list).where(eq(schema.list.id, id)),
  )).toHaveLength(0);
  await request.abort("failed");
  await expect(button(dialog, "Delete list")).toBeEnabled();
  await button(dialog, "Cancel").click();
  await button(messages(page), "Try again").click();
  await expect(messages(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/library\?view=lists$/);
  const listsPane = page.getByRole("textbox", { name: "List name" }).filter({ visible: true });
  await expect(listsPane).toBeVisible();
  await expect(row(page)).toHaveCount(0);
  await page.reload();
  await expect(listsPane).toBeVisible();
  await expect(row(page)).toHaveCount(0);
});

test("a move saved on a later visit takes away the older retry", async ({ page }) => {
  const id = await openList(page, ["River House", "Field Notes", "Night Garden"]);
  await button(page, "List").click();
  const middle = button(page, /Reorder Field Notes, position 2 of 3/);
  const held = await hold(page, ([list, , position]) => list === id && position === 3);
  await middle.press("ArrowDown");
  const request = await held();
  await expect(button(page, /Reorder Field Notes, position 3 of 3/)).toBeVisible();
  await request.abort("failed");
  await expect(messages(page)).toHaveCount(1);
  await expect(middle).toBeVisible();

  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  await page.getByRole("link", { name: "Back to Lists" }).click();
  await row(page).click();
  await expect(middle).toBeVisible();
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
  const newer = await hold(page, ([list, , position]) => list === id && position === 1);
  await middle.press("ArrowUp");
  await (await newer()).continue();
  const first = button(page, /Reorder Field Notes, position 1 of 3/);
  await expect(first).toBeVisible();
  await expect(messages(page)).toHaveCount(0);
  await page.reload();
  await expect(first).toBeVisible();
  await page.getByRole("link", { name: "Back to Lists" }).click();
  await expect(row(page)).toContainText("3 titles");
  await page.reload();
  await expect(row(page)).toContainText("3 titles");
});

test("a rename takes away the old delete retry", async ({ page }) => {
  const id = await openList(page);
  const held = await hold(page, (args) => args.length === 1 && args[0] === id);
  const dialog = await deleteList(page);
  await (await held()).abort("failed");
  await button(dialog, "Cancel").click();
  await expect(messages(page)).toHaveCount(1);
  await menu(page).click();
  await button(page, "Rename").click();
  await page.getByLabel("List name").filter({ visible: true }).fill("Weeknights");
  const rename = await hold(page, ([list, name]) => list === id && name === "Weeknights");
  await button(page, "Save").click();
  const request = await rename();
  const retry = button(messages(page), "Try again");
  await retry.focus();
  await expect(retry).toBeFocused();
  await request.continue();
  const heading = page.getByRole("heading", { name: "Weeknights", level: 1 });
  await expect(heading).toBeVisible();
  await expect(messages(page)).toHaveCount(0);
  await expect(page.getByRole("main").filter({ visible: true })).toBeFocused();
  await page.getByRole("link", { name: "Back to Lists" }).click();
  const renamed = page.getByRole("link", { name: /Weeknights/ }).filter({ visible: true });
  await expect(renamed).toBeVisible();
  await page.reload();
  await expect(renamed).toBeVisible();
  await renamed.click();
  await expect(heading).toBeVisible();
});

test("moving a title taken off elsewhere takes it off the page, with no message", async ({ page }) => {
  const id = await openList(page, ["River House", "Field Notes", "Night Garden"]);
  await button(page, "List").click();
  const last = button(page, /Reorder Night Garden, position 3 of 3/);
  await expect(last).toBeVisible();
  await withDb((db) => db.delete(schema.listMembership)
    .where(and(eq(schema.listMembership.listId, id), eq(schema.listMembership.position, 3))));
  await last.press("ArrowUp");
  await expect(button(page, /Reorder Night Garden/)).toHaveCount(0);
  await expect(button(page, /Reorder Field Notes, position 2 of 2/)).toBeVisible();
  await expect(messages(page)).toHaveCount(0);
});
