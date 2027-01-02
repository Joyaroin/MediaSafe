import {
  expect as baseExpect,
  test,
  type Page,
  type Request,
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

/**
 * The messages for lost saves. One taken away stays in the page while it fades, and is not
 * counted: else *still one message* would hold just after it had been taken.
 */
const messages = (page: Page) =>
  page
    .getByRole("region", { name: "Failed saves" })
    .getByRole("alert")
    .and(page.locator(":not([data-leaving])"));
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

/**
 * With `LIST_SHEET` set to an external directory, the form as *Try again* opens it, on a phone
 * and a desktop, light and dark.
 */
async function picture(page: Page, state: string) {
  const to = process.env.LIST_SHEET;
  if (!to) return;
  const was = page.viewportSize()!;
  for (const width of [390, 1280]) {
    for (const scheme of ["light", "dark"] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({
        path: `${to}/${state}-${width}-${scheme}.png`,
        animations: "disabled",
      });
    }
  }
  await page.setViewportSize(was);
  await page.emulateMedia({ colorScheme: null });
}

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

/* ── A list's name ─────────────────────────────────────────────────────────────────────── */

test("two lost renames: the one message sends the newer name", async ({ page }) => {
  const list = await seedList(await signIn(page), "First");
  await open(page, list);
  const saves = await holdSaves(page, list);

  await lost(page, saves, () => rename(page, "Older"));
  await rename(page, "Newer");
  await lose(await saves.next());
  await expect(nameField(page)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(1);

  await tryAgain(page).click();
  const retry = await saves.next();
  expect(asked(retry)).toEqual([list.id, "Newer"]);
  await land(retry);

  await expect(messages(page)).toHaveCount(0);
  await agrees(page, list, "Newer");
});

test("a name another list has leaves an older message standing, which sends its own name", async ({
  page,
}) => {
  const userId = await signIn(page);
  await seedList(userId, "Taken");
  const list = await seedList(userId, "First");
  await open(page, list);
  const saves = await holdSaves(page, list);

  await lost(page, saves, () => rename(page, "Older"));
  await rename(page, "Taken");
  await land(await saves.next());
  await expect(taken(page)).toBeVisible();
  await expect(messages(page)).toHaveCount(1);
  await cancel(page).click();
  await expect(heading(page)).toHaveText("First");

  await tryAgain(page).click();
  const retry = await saves.next();
  expect(asked(retry)).toEqual([list.id, "Older"]);
  await land(retry);
  await expect(messages(page)).toHaveCount(0);
  await agrees(page, list, "Older");
});

/** The save of "Taken" never arrives, so only *Try again* is told that another list has it. */
for (const form of ["shut", "open on another name"] as const) {
  test(`Try again told the name is another list's opens the form with it, the form ${form}`, async ({
    page,
  }) => {
    const userId = await signIn(page);
    await seedList(userId, "Taken");
    const list = await seedList(userId, "First");
    await open(page, list);
    const saves = await holdSaves(page, list);
    await lost(page, saves, () => rename(page, "Taken"));
    if (form !== "shut") {
      await openRename(page);
      await nameField(page).fill("Half typed");
    }

    await tryAgain(page).click();
    await land(await saves.next());

    await expect(messages(page)).toHaveCount(0);
    await expect(taken(page)).toBeVisible();
    await expect(nameField(page)).toHaveValue("Taken");
    await expect(nameField(page)).toBeFocused();
    await expect(saveName(page)).toBeEnabled();
    await picture(page, `taken-${form === "shut" ? "from-shut" : "from-open"}`);

    // The words go with the form: the next *Rename* starts from the list's name.
    await cancel(page).click();
    await openRename(page);
    await expect(nameField(page)).toHaveValue("First");
    await expect(taken(page)).toHaveCount(0);
    await cancel(page).click();
    await agrees(page, list, "First");
  });
}

test("Try again told that, with the list's page left, keeps the message for the page", async ({
  page,
}) => {
  const userId = await signIn(page);
  await seedList(userId, "Taken");
  const list = await seedList(userId, "First");
  await open(page, list);
  const saves = await holdSaves(page, list);
  await lost(page, saves, () => rename(page, "Taken"));
  await leave(page);

  await tryAgain(page).click();
  const away = await saves.next();
  // `requestfinished` doesn't always come in Chromium.
  const answered = page.waitForResponse((response) => response.request() === away.request());
  await land(away);
  await answered;
  // A whole trip after the answer, so it has been dealt with.
  await back(page, list);
  await expect(messages(page)).toHaveCount(1);
  await expect(nameField(page)).toHaveCount(0);

  await tryAgain(page).click();
  await land(await saves.next());
  await expect(taken(page)).toBeVisible();
  await expect(messages(page)).toHaveCount(0);
});

test("the list's own name saved again sends nothing and takes the message away, a blank one leaves it", async ({
  page,
}) => {
  const list = await seedList(await signIn(page), "First");
  await open(page, list);
  const saves = await holdSaves(page, list);
  await lost(page, saves, () => rename(page, "Older"));

  await rename(page, "   ");
  await expect(nameField(page)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(1);

  await rename(page, "  First ");
  await expect(nameField(page)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(0);
  expect(saves.sent()).toBe(1);
  await agrees(page, list, "First");
});

/** Next sends a tab's Server Actions one at a time: the second goes once the first is back. */
for (const fate of ["landed", "lost"] as const) {
  test(`a cancelled rename, ${fate}, changes nothing while the next one is out`, async ({ page }) => {
    const list = await seedList(await signIn(page), "First");
    await open(page, list);
    const saves = await holdSaves(page, list);

    await rename(page, "One");
    const first = await saves.next();
    await cancel(page).click();
    await rename(page, "Two");
    await expect(saveName(page)).toBeDisabled();
    await (fate === "landed" ? land(first) : lose(first));
    const second = await saves.next();
    expect(asked(second)).toEqual([list.id, "Two"]);

    // The second is out, so the first has been answered and dealt with.
    await expect(saveName(page)).toBeDisabled();
    await expect(nameField(page)).toHaveValue("Two");
    await expect(menu(page)).toHaveAttribute("aria-label", "More for Two");
    await expect(messages(page)).toHaveCount(0);

    await land(second);
    await expect(nameField(page)).toHaveCount(0);
    await expect(messages(page)).toHaveCount(0);
    await agrees(page, list, "Two");
  });
}

test("one list's message is untouched by another list's rename", async ({ page }) => {
  const userId = await signIn(page);
  const list = await seedList(userId, "First");
  const other = await seedList(userId, "Second");
  await open(page, list);
  const saves = await holdSaves(page, list, other);
  await lost(page, saves, () => rename(page, "Older"));

  await leave(page);
  await back(page, other);
  await rename(page, "Renamed");
  await land(await saves.next());
  await expect(heading(page)).toHaveText("Renamed");
  await expect(messages(page)).toHaveCount(1);

  // Sent from Lists: its row says the new name, with nothing reloaded.
  await leave(page);
  await tryAgain(page).click();
  const retry = await saves.next();
  expect(asked(retry)).toEqual([list.id, "Older"]);
  await land(retry);
  await expect(messages(page)).toHaveCount(0);
  await expect(row(page, list)).toContainText("Older");
  await expect(row(page, other)).toContainText("Renamed");
  await back(page, list);
  await agrees(page, list, "Older");
  expect(await storedName(other)).toBe("Renamed");
});

/* #878: sent from Lists itself, so the page that is redrawn is the one on screen. */
test("a take-off sent again from Lists: its row counts and pictures what is left", async ({
  page,
}) => {
  const list = await seedList(await signIn(page), "First", 2);
  const [title] = list.titles;
  const pictures = row(page, list).locator("span[aria-hidden] > span");
  await open(page, list);
  const saves = await holdSaves(page, list);
  await lost(page, saves, () => takeOff(page, title!).click());
  await leave(page);
  await expect(row(page, list)).toContainText("2 titles");
  await expect(pictures).toHaveCount(2);

  await tryAgain(page).click();
  await land(await saves.next());

  await expect(messages(page)).toHaveCount(0);
  await expect(row(page, list)).toContainText("1 title");
  await expect(pictures).toHaveCount(1);
  await stillThisDocument(page);
});

test("Try again sends nothing while a newer rename is on its way", async ({ page }) => {
  const list = await seedList(await signIn(page), "First");
  await open(page, list);
  const saves = await holdSaves(page, list);
  await lost(page, saves, () => rename(page, "Older"));

  await rename(page, "Newer");
  const newer = await saves.next();
  await tryAgain(page).click();
  await land(newer);
  await expect(messages(page)).toHaveCount(0);
  // Next would send a retry only now, so another save shows whether one was waiting.
  await rename(page, "Newest");
  const last = await saves.next();
  expect(asked(last)).toEqual([list.id, "Newest"]);
  await land(last);
  await agrees(page, list, "Newest");
});

/* ── A title on a list ─────────────────────────────────────────────────────────────────── */

test("a take-off lost twice, a return between, leaves one message", async ({ page }) => {
  const list = await seedList(await signIn(page), "First", 2);
  const [title] = list.titles;
  await open(page, list);
  const saves = await holdSaves(page, list);

  await lost(page, saves, () => takeOff(page, title!).click());
  await leave(page);
  await back(page, list);
  await takeOff(page, title!).click();
  await lose(await saves.next());
  await expect(takeOff(page, title!)).toHaveCount(1);
  await expect(messages(page)).toHaveCount(1);
  await agrees(page, list, "First");
});

test("Try again after a return takes the title off the page that is there, and an Undo lost there is sent again from another", async ({
  page,
}) => {
  const list = await seedList(await signIn(page), "First", 2);
  const [title, kept] = list.titles;
  await open(page, list);
  const saves = await holdSaves(page, list);
  await lost(page, saves, () => takeOff(page, title!).click());
  await leave(page);
  await back(page, list);

  await tryAgain(page).click();
  await land(await saves.next());
  await expect(takeOff(page, title!)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(0);

  await lost(page, saves, () => undo(page).click());
  await leave(page);
  await back(page, list);
  await expect(takeOff(page, title!)).toHaveCount(0);
  await tryAgain(page).click();
  await land(await saves.next());

  await expect(takeOff(page, title!)).toHaveCount(1);
  await expect(messages(page)).toHaveCount(0);
  await agrees(page, list, "First", [title!, kept!]);
});

/** Answers come out of order only across a leave and a return: Next sends a page's one at a time. */
for (const fate of ["landed", "lost"] as const) {
  test(`an older take-off's answer, ${fate}, leaves the message of a newer Undo that was lost`, async ({
    page,
  }) => {
    const list = await seedList(await signIn(page), "First", 2);
    const [title, kept] = list.titles;
    await open(page, list);
    const saves = await holdSaves(page, list);

    await takeOff(page, title!).click();
    const older = await saves.next();
    await leave(page);
    await back(page, list);
    await expect(takeOff(page, title!)).toHaveCount(1);
    const response = fate === "landed" ? await older.fetch() : null;

    await takeOff(page, title!).click();
    await land(await saves.next());
    await lost(page, saves, () => undo(page).click());

    const isIt = (request: Request) => request === older.request();
    const over = response
      ? page.waitForEvent("requestfinished", isIt)
      : page.waitForEvent("requestfailed", isIt);
    await (response ? older.fulfill({ response }) : lose(older));
    await over;
    // A whole trip after the answer, so it has been dealt with.
    await leave(page);
    await back(page, list);
    await expect(messages(page)).toHaveCount(1);
    await expect(takeOff(page, title!)).toHaveCount(0);

    await tryAgain(page).click();
    await land(await saves.next());
    await expect(takeOff(page, title!)).toHaveCount(1);
    await expect(messages(page)).toHaveCount(0);
    await agrees(page, list, "First", [title!, kept!]);
  });
}

test("the same title on another list keeps a message of its own", async ({ page }) => {
  const userId = await signIn(page);
  const list = await seedList(userId, "First", 1);
  const [title] = list.titles;
  const other = await seedList(userId, "Second");
  await withDb(async (db) => {
    const [row] = await db.select().from(schema.title).where(eq(schema.title.name, title!));
    await db
      .insert(schema.listMembership)
      .values({ listId: other.id, titleId: row!.id, userId, position: 1 });
  });
  await open(page, list);
  const saves = await holdSaves(page, list, other);
  await lost(page, saves, () => takeOff(page, title!).click());

  await leave(page);
  await back(page, other);
  await takeOff(page, title!).click();
  await land(await saves.next());
  await expect(takeOff(page, title!)).toHaveCount(0);
  await expect(messages(page)).toHaveCount(1);
});
