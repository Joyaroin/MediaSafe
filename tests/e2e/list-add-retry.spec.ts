import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test";

import * as schema from "@/db/schema";
import { signIn, withDb } from "./support/ended-session";
import { seedShowWithSeason } from "./support/fixture-library";
import { changeOver, tab } from "./support/tabs";

const expect = baseExpect.configure({ timeout: 15_000 });
test.setTimeout(90_000);

const shelf = "Weekend";
const dialog = (page: Page) => page.getByRole("dialog");
const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: typeof name === "string" }).filter({ visible: true });
const messages = (page: Page) =>
  page.getByRole("region", { name: "Failed saves" }).locator('[role="alert"]:not([data-leaving])');
const retry = (page: Page) => button(messages(page), "Try again");
const row = (page: Page, name = shelf) =>
  page.getByRole("link", { name: new RegExp(name) }).filter({ visible: true });
const takeOff = (page: Page, name: string) => button(page, `Take ${name} off this list`);
const selected = (page: Page) => page.getByRole("navigation", { name: "Selected titles" });

async function setup(page: Page, count = 1, name = shelf) {
  const userId = await signIn(page);
  const [list] = await withDb((db) =>
    db.insert(schema.list).values({ userId, name }).returning(),
  );
  const shows = [];
  for (let index = 0; index < count; index += 1) {
    shows.push(await seedShowWithSeason(userId, {
      episodes: 1, watched: [], name: ["River House", "Field Notes", "Night Garden"][index],
    }));
  }
  return { listId: list!.id, shows };
}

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

/** The next save that `matches` gets no answer. `saved`: the server did it all the same. */
async function dropNext(page: Page, matches: (args: unknown[]) => boolean, { saved = false } = {}) {
  let dropped = false;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (dropped || !request.headers()["next-action"] || !matches(request.postDataJSON())) {
      return route.fallback();
    }
    dropped = true;
    if (saved) expect((await route.fetch()).ok()).toBe(true);
    await route.abort("failed");
  });
}

async function lists(page: Page) {
  await tab(page, "/library").click();
  await button(page, "Lists").click();
  await expect(page.getByRole("textbox", { name: "List name" }).filter({ visible: true })).toBeVisible();
}

async function openPicker(page: Page) {
  await button(page, /^List: add /).click();
  await expect(dialog(page)).toBeVisible();
}

async function openList(page: Page, name = shelf) {
  await row(page, name).click();
  await expect(page.getByRole("heading", { name, level: 1 }).filter({ visible: true })).toBeVisible();
  await changeOver(page);
}

async function checkTitles(page: Page, present: string[], absent: string[]) {
  for (const afterReload of [false, true]) {
    if (afterReload) await page.reload();
    for (const name of present) await expect(takeOff(page, name)).toBeVisible();
    for (const name of absent) await expect(takeOff(page, name)).toHaveCount(0);
  }
}

async function removeList(page: Page, name: string) {
  await page.getByLabel(`More for ${name}`).filter({ visible: true }).click();
  await button(page, "Delete list").click();
  await button(dialog(page), "Delete list").click();
  await expect(page.getByRole("textbox", { name: "List name" }).filter({ visible: true })).toBeVisible();
  await expect(row(page, name)).toHaveCount(0);
}

test("a title added on a later visit and taken off has no old retry", async ({ page }) => {
  const { listId, shows: [show] } = await setup(page);
  await page.goto(`/titles/${show!.libraryEntryId}`);
  await openPicker(page);
  const add = button(dialog(page), `Add to ${shelf}`);
  await lose(page, ([id, title]) => id === listId && typeof title === "string", () => add.click());
  await page.keyboard.press("Escape");
  await lists(page);
  await button(page, "Shows").click();
  await button(page, new RegExp(show!.titleName)).click();
  await expect(page).toHaveURL(new RegExp(`/titles/${show!.libraryEntryId}$`));
  await openPicker(page);
  await add.click();
  await expect(button(dialog(page), `${shelf}, added`)).toBeEnabled();
  await page.keyboard.press("Escape");
  await lists(page);
  await openList(page);
  const removed = takeOff(page, show!.titleName);
  await removed.click();
  await expect(button(page, "Undo")).toBeVisible();
  await expect.soft(retry(page)).toHaveCount(0);
  if (await retry(page).count()) {
    await retry(page).click();
    await expect(messages(page)).toHaveCount(0);
  }
  await checkTitles(page, [], [show!.titleName]);
});

async function selectShows(page: Page, names: string[]) {
  const [first, ...rest] = names.map((name) => button(page, new RegExp(name)));
  await changeOver(page);
  await first!.hover();
  await page.mouse.down();
  await expect(selected(page)).toBeVisible();
  await page.mouse.up();
  for (const cell of rest) await cell.click();
  await expect(selected(page).getByRole("status")).toHaveText(`${names.length} selected`);
  await button(selected(page), "Add to list").click();
}

test("a selection retry adds only the two titles with no newer saved change", async ({ page }) => {
  const { listId, shows } = await setup(page, 3);
  const [first, ...rest] = shows.map((show) => show.titleName);
  await page.goto("/library?view=show&section=not-started");
  await selectShows(page, shows.map((show) => show.titleName));
  await lose(page, ([id, titles]) => id === listId && titles instanceof Array && titles.length === 3,
    () => button(dialog(page), `Add to ${shelf}`).click());
  await page.keyboard.press("Escape");
  await button(selected(page), "Done").click();

  await button(page, new RegExp(first!)).click();
  await expect(page).toHaveURL(new RegExp(`/titles/${shows[0]!.libraryEntryId}$`));
  await openPicker(page);
  await button(dialog(page), `Add to ${shelf}`).click();
  await expect(button(dialog(page), `${shelf}, added`)).toBeEnabled();
  await page.keyboard.press("Escape");
  await lists(page);
  await openList(page);
  await takeOff(page, first!).click();
  await expect(button(page, "Undo")).toBeVisible();
  const sent = page.waitForRequest((request) => {
    if (!request.headers()["next-action"]) return false;
    const [id, titles] = request.postDataJSON();
    return id === listId && titles instanceof Array;
  });
  await retry(page).click();
  expect.soft((await sent).postDataJSON()[1]).toHaveLength(2);
  await expect(messages(page)).toHaveCount(0);
  await checkTitles(page, rest, [first!]);
});

const other = "Evenings";

async function lostCreation(page: Page, existing = shelf) {
  const { shows: [show] } = await setup(page, 1, existing);
  await page.goto(`/titles/${show!.libraryEntryId}`);
  await openPicker(page);
  await dialog(page).getByRole("textbox", { name: "List name" }).fill(` ${other} `);
  await lose(page, ([name, id]) => name === other && typeof id === "string",
    () => button(dialog(page), "New list").click());
  await expect(messages(page)).toContainText(show!.titleName);
  await page.keyboard.press("Escape");
}

async function makeList(page: Page, name: string) {
  await page.getByRole("textbox", { name: "List name" }).filter({ visible: true }).fill(name);
  await button(page, "New list").click();
  await expect(row(page, name)).toBeVisible();
}

test("a list made on a later visit and deleted has no old creation retry", async ({ page }) => {
  await lostCreation(page);
  await lists(page);
  await makeList(page, other);
  await expect.soft(retry(page)).toHaveCount(0);
  await openList(page, other);
  await removeList(page, other);
  if (await retry(page).count()) await retry(page).click();
  await expect(retry(page)).toHaveCount(0);
  await expect(row(page, other)).toHaveCount(0);
  await page.reload();
  await expect(row(page, other)).toHaveCount(0);
});

test("a creation retry refused as a duplicate clears its message", async ({ page }) => {
  await lostCreation(page, other);
  await lists(page);
  await expect(row(page, other)).toContainText("0 titles");
  let duplicate = false;
  await page.route("**/*", async (route) => {
    const request = route.request();
    if (!request.headers()["next-action"] || request.postDataJSON()?.[0] !== other) {
      return route.fallback();
    }
    const response = await route.fetch();
    duplicate = (await response.text()).includes('"reason":"duplicate"');
    await route.fulfill({ response });
  });
  await retry(page).focus();
  await retry(page).press("Enter");
  await expect.poll(() => duplicate).toBe(true);
  await expect.soft(messages(page)).toHaveCount(0);
  await expect.soft(page.getByRole("main").filter({ visible: true })).toBeFocused();
  await page.reload();
  await expect(row(page, other)).toContainText("0 titles");
});

test("renaming to a name with a lost creation clears its message", async ({ page }) => {
  await lostCreation(page);
  await lists(page);
  await openList(page);
  await page.getByLabel(`More for ${shelf}`).filter({ visible: true }).click();
  await button(page, "Rename").click();
  await page.getByRole("textbox", { name: "List name" }).filter({ visible: true }).fill(other);
  await button(page, "Save").click();
  const name = page.getByRole("heading", { level: 1, name: other }).filter({ visible: true });
  await expect(name).toBeVisible();
  await expect.soft(messages(page)).toHaveCount(0);
  await page.reload();
  await expect(name).toBeVisible();
});

test("deleting a list clears an older lost add to that list", async ({ page }) => {
  const { listId, shows: [show] } = await setup(page);
  await page.goto(`/titles/${show!.libraryEntryId}`);
  await openPicker(page);
  await lose(page, ([id, title]) => id === listId && typeof title === "string",
    () => button(dialog(page), `Add to ${shelf}`).click());
  await page.keyboard.press("Escape");
  await lists(page);
  await openList(page);
  await removeList(page, shelf);
  await expect.soft(messages(page)).toHaveCount(0);
  await page.reload();
  await expect(row(page)).toHaveCount(0);
});

test("a name is deleted before an old creation for it is retried", async ({ page }) => {
  await lostCreation(page, other);
  await lists(page);
  await openList(page, other);
  await removeList(page, other);
  await expect.soft(messages(page)).toHaveCount(0);
  await page.reload();
  await expect(row(page, other)).toHaveCount(0);
});

test("two titles' lost new list of one name keep a message each", async ({ page }) => {
  const { shows } = await setup(page, 2);
  await page.goto("/library");
  for (const [index, show] of shows.entries()) {
    await button(page, new RegExp(show.titleName)).click();
    await expect(page).toHaveURL(new RegExp(`/titles/${show.libraryEntryId}$`));
    await openPicker(page);
    await dialog(page).getByRole("textbox", { name: "List name" }).fill(other);
    await dropNext(page, ([name, id]) => name === other && typeof id === "string");
    await button(dialog(page), "New list").click();
    await expect(messages(page).filter({ hasText: show.titleName })).toHaveCount(1);
    await expect(messages(page)).toHaveCount(index + 1);
    await page.keyboard.press("Escape");
    await tab(page, "/library").click();
  }
  await button(messages(page).filter({ hasText: shows[0]!.titleName }), "Try again").click();
  await expect(messages(page)).toHaveCount(0);
  await lists(page);
  await expect(row(page, other)).toContainText("1 title");
});

test("a delete found done by Try again clears an older lost creation, not a newer one", async ({ page }) => {
  await lostCreation(page, other);
  const older = messages(page).filter({ hasText: "River House" });
  await lists(page);
  await openList(page, other);
  // Deleted, and the answer lost.
  await dropNext(page, (args) => args.length === 1, { saved: true });
  await page.getByLabel(`More for ${other}`).filter({ visible: true }).click();
  await button(page, "Delete list").click();
  await button(dialog(page), "Delete list").click();
  await expect(messages(page)).toHaveCount(2);
  await button(dialog(page), "Cancel").click();
  const deletion = await messages(page).filter({ hasNotText: "River House" }).elementHandle();

  await page.getByRole("link", { name: "Back to Lists" }).click();
  await dropNext(page, (args) => args.length === 1 && args[0] === other);
  await page.getByRole("textbox", { name: "List name" }).filter({ visible: true }).fill(other);
  await button(page, "New list").click();
  await expect(messages(page)).toHaveCount(3);

  await (await deletion!.$("button:text-is('Try again')"))!.click();
  await expect(older).toHaveCount(0);
  await expect(messages(page)).toHaveCount(1);
  await retry(page).click();
  await expect(messages(page)).toHaveCount(0);
  await expect(row(page, other)).toBeVisible();
});
