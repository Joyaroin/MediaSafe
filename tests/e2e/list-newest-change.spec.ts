import {
  expect as baseExpect,
  test,
  type Page,
  type Route,
} from "@playwright/test";
import { and, asc, eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";
import { seedWatchingShow } from "./support/fixture-library";

/**
 * Issue #850: a list's message belongs to what it changes, the list's name or one title on
 * it, so *Try again* works and an old one never undoes a newer change. The rule itself, over
 * random orders, is `tests/newest-change.test.ts`; this is a list's page doing it.
 *
 * Every save is held at the browser until the test lets it go or loses it.
 */

/** A wide limit, to stop a hang: nothing here is timed. */
const expect = baseExpect.configure({ timeout: 20_000 });
test.setTimeout(120_000);

interface List {
  readonly id: string;
  readonly userId: string;
  readonly titles: readonly string[];
}

async function seedList(userId: string, name: string, titles = 0): Promise<List> {
  const shows: string[] = [];
  for (let index = 0; index < titles; index += 1) {
    shows.push((await seedWatchingShow(userId)).titleName);
  }
  const id = await withDb(async (db) => {
    const [list] = await db.insert(schema.list).values({ userId, name }).returning();
    for (const [index, show] of shows.entries()) {
      const [title] = await db.select().from(schema.title).where(eq(schema.title.name, show));
      await db
        .insert(schema.listMembership)
        .values({ listId: list!.id, titleId: title!.id, userId, position: index + 1 });
    }
    return list!.id;
  });
  return { id, userId, titles: shows };
}

const storedName = (list: List) =>
  withDb(async (db) => {
    const [row] = await db.select().from(schema.list).where(eq(schema.list.id, list.id));
    return row!.name;
  });

const storedTitles = (list: List) =>
  withDb(async (db) => {
    const rows = await db
      .select({ name: schema.title.name })
      .from(schema.listMembership)
      .innerJoin(schema.title, eq(schema.title.id, schema.listMembership.titleId))
      .where(
        and(eq(schema.listMembership.listId, list.id), eq(schema.listMembership.userId, list.userId)),
      )
      .orderBy(asc(schema.listMembership.position));
    return rows.map((row) => row.name);
  });

/** The messages for lost saves. */
const messages = (page: Page) =>
  page.getByRole("region", { name: "Failed saves" }).getByRole("alert");
const tryAgain = (page: Page) => messages(page).getByRole("button", { name: "Try again" });

/* Visible only, here and below: while the page streams, React can hold a hidden second copy. */
const heading = (page: Page) => page.getByRole("heading", { level: 1 }).filter({ visible: true });
const menu = (page: Page) => page.locator('summary[aria-label^="More for"]').filter({ visible: true });
const nameField = (page: Page) => page.getByLabel("List name").filter({ visible: true });
const saveName = (page: Page) =>
  page.locator("form").getByRole("button", { name: "Save", exact: true }).filter({ visible: true });
const cancel = (page: Page) =>
  page.locator("form").getByRole("button", { name: "Cancel" }).filter({ visible: true });
const taken = (page: Page) =>
  page.getByRole("alert").filter({ hasText: "You already have a list with that name." });
const takeOff = (page: Page, title: string) =>
  page.getByRole("button", { name: `Take ${title} off this list` }).filter({ visible: true });
const undo = (page: Page) => page.getByRole("button", { name: "Undo" }).filter({ visible: true });
const row = (page: Page, list: List) =>
  page.locator(`a[href="/lists/${list.id}"]`).filter({ visible: true });

/** A press before React has taken an element over is lost. */
const ready = (page: Page) =>
  expect
    .poll(() =>
      menu(page).evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);

/**
 * Every Server Action about one of these lists from here on, held. `next` waits for the one
 * after the last it gave.
 */
async function holdSaves(page: Page, ...lists: readonly List[]) {
  const held: Route[] = [];
  let given = 0;
  await page.route("**/*", (route) => {
    const request = route.request();
    const body = request.method() === "POST" ? (request.postData() ?? "") : "";
    if (!request.headers()["next-action"] || !lists.some((list) => body.includes(list.id))) {
      return route.fallback();
    }
    held.push(route);
  });
  return {
    sent: () => held.length,
    async next(): Promise<Route> {
      await expect.poll(() => held.length).toBeGreaterThan(given);
      return held[given++]!;
    },
  };
}

type Saves = Awaited<ReturnType<typeof holdSaves>>;

/** What a save was asked to do: its Server Action's arguments. */
const asked = (route: Route) => JSON.parse(route.request().postData()!) as unknown[];

/** Lets a held save through, and waits until the server has answered it. */
async function land(route: Route) {
  const response = await route.fetch();
  expect(response.ok()).toBe(true);
  await route.fulfill({ response });
}

const lose = (route: Route) => route.abort("failed");

/** Loses the press's save and waits for its message. */
async function lost(page: Page, saves: Saves, press: () => Promise<unknown>) {
  const before = await messages(page).count();
  await press();
  await lose(await saves.next());
  await expect(messages(page)).toHaveCount(before + 1);
}

async function open(page: Page, list: List) {
  await page.goto(`/lists/${list.id}`);
  await ready(page);
  // The app's own document from here on: the module lives no longer than it does.
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
}

const stillThisDocument = async (page: Page) =>
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);

/** To Lists by the app's own link, so the list's page is made afresh on the way back. */
async function leave(page: Page) {
  await page.getByRole("link", { name: "Back to Lists" }).click();
  await expect(page).toHaveURL(/\/library\?view=lists$/);
  await expect(menu(page)).toHaveCount(0);
}

async function back(page: Page, list: List) {
  await row(page, list).click();
  await expect(page).toHaveURL(new RegExp(`/lists/${list.id}$`));
  await ready(page);
  await stillThisDocument(page);
}

async function openRename(page: Page) {
  await menu(page).click();
  await page.getByRole("button", { name: "Rename" }).filter({ visible: true }).click();
  await expect(nameField(page)).toBeVisible();
}

async function rename(page: Page, to: string) {
  await openRename(page);
  await nameField(page).fill(to);
  await saveName(page).click();
}

/**
 * The heading, the titles and the list's row on Lists say what was expected, on screen now
 * and after a reload, which is what the server holds. Ends on Lists.
 */
async function agrees(page: Page, list: List, name: string, titles: readonly string[] = list.titles) {
  const onThePage = async () => {
    await expect(heading(page)).toHaveText(name);
    for (const title of list.titles) {
      await expect(takeOff(page, title)).toHaveCount(titles.includes(title) ? 1 : 0);
    }
  };
  const onItsRow = async () => {
    await expect(row(page, list)).toContainText(name);
    await expect(row(page, list)).toContainText(
      titles.length === 1 ? "1 title" : `${titles.length} titles`,
    );
  };

  await onThePage();
  await leave(page);
  await onItsRow();
  await page.reload();
  await onItsRow();
  await page.goto(`/lists/${list.id}`);
  await onThePage();
  await leave(page);
  expect(await storedName(list)).toBe(name);
  expect(await storedTitles(list)).toEqual(titles);
}

/* ── The ticket's three cases ──────────────────────────────────────────────────────────── */

test("a lost rename is sent again by Try again", async ({ page }) => {
  const userId = await signIn(page);
  const list = await seedList(userId, "First");
  await open(page, list);
  const saves = await holdSaves(page, list);

  await lost(page, saves, () => rename(page, "Older"));
  await expect(heading(page)).toHaveText("First");

  await tryAgain(page).click();
  const retry = await saves.next();
  expect(asked(retry)).toEqual([list.id, "Older"]);
  await land(retry);

  await expect(messages(page)).toHaveCount(0);
  await agrees(page, list, "Older");
});

test("two lost renames leave one message, and a newer one that lands takes it away", async ({
  page,
}) => {
  const userId = await signIn(page);
  const list = await seedList(userId, "First");
  await open(page, list);
  const saves = await holdSaves(page, list);

  await lost(page, saves, () => rename(page, "Older"));
  await rename(page, "Newer");
  await lose(await saves.next());
  await expect(nameField(page)).toHaveCount(0);
  await expect.soft(messages(page)).toHaveCount(1);
  await expect(heading(page)).toHaveText("First");

  await rename(page, "Newest");
  await land(await saves.next());

  await expect(nameField(page)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(0);
  await agrees(page, list, "Newest");
});

test("taken off again after a return, then Undo: the first message is gone", async ({ page }) => {
  const userId = await signIn(page);
  const list = await seedList(userId, "First", 2);
  const [title] = list.titles;
  await open(page, list);
  const saves = await holdSaves(page, list);

  await lost(page, saves, () => takeOff(page, title!).click());
  await leave(page);
  await back(page, list);
  await expect(messages(page)).toHaveCount(1);
  await takeOff(page, title!).click();
  await land(await saves.next());
  await undo(page).click();
  await land(await saves.next());

  await expect(takeOff(page, title!)).toHaveCount(1);
  await expect(messages(page)).toHaveCount(0);
  await agrees(page, list, "First");
});
