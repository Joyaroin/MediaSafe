import { expect as baseExpect, test, type Locator, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";

const expect = baseExpect.configure({ timeout: 15_000 });
test.setTimeout(90_000);

const listName = "Weekend";
const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true });
const messages = (page: Page) =>
  page.getByRole("region", { name: "Failed saves" }).locator('[role="alert"]:not([data-leaving])');
const row = (page: Page) => page.getByRole("link", { name: /Weekend/ }).filter({ visible: true });
const menu = (page: Page) => page.getByLabel(`More for ${listName}`).filter({ visible: true });

async function openList(page: Page) {
  const userId = await signIn(page);
  const [list] = await withDb((db) =>
    db.insert(schema.list).values({ userId, name: listName }).returning(),
  );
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
