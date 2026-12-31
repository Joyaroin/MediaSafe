import { expect, type Browser, type Page } from "@playwright/test";

import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { slowReads, test } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";

/**
 * The helper that slows a tab's read (`support/slow-read.ts`, issue #838): what it holds,
 * whom it leaves alone, and that nothing stays held.
 */

/**
 * A reader with one show, on the server under test, in a browser of its own. A test closes it
 * only when it has passed: closing one with a read still held waits for the read, which hides
 * the failure, and a failed test's browser goes with its worker anyway.
 */
async function reader(browser: Browser, baseURL: string | undefined) {
  const session = await seedFixtureSession();
  const show = await seedShowWithSeason(session.userId, { episodes: 2, watched: [1] });
  const context = await browser.newContext({
    baseURL,
    storageState: toStorageState(session) as never,
    reducedMotion: "no-preference",
  });
  return { userId: session.userId, show, context, page: await context.newPage() };
}

const library = (page: Page) =>
  page.locator('a[href="/library"]').filter({ visible: true }).first();
const loading = (page: Page) => page.getByRole("status").filter({ hasText: "Reading" });
const title = (page: Page, name: string) => page.getByRole("main").getByText(name).first();

test("one account's read waits under its loading screen, and no other's, until let go", async ({
  browser,
  baseURL,
  slowRead,
}) => {
  const held = await reader(browser, baseURL);
  const other = await reader(browser, baseURL);
  /* The held reader's library is read once, so its answer is cached: a hold has to get past
     that. The other's is not, so its read goes to the database while the first one waits. */
  await held.page.goto("/library");
  await expect(title(held.page, held.show.titleName)).toBeVisible();
  const read = slowRead(held.userId, "/library");
  await other.page.goto("/up-next");
  await other.page.waitForLoadState("networkidle");
  await held.page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await read.reached();
  await library(held.page).click();
  await expect(loading(held.page)).toBeVisible();

  await library(other.page).click();
  /* The address first: the show's name is on Tonight too. */
  await expect(other.page).toHaveURL(/\/library$/);
  await expect(loading(other.page)).toHaveCount(0);
  await expect(title(other.page, other.show.titleName)).toBeVisible();
  /* The first is still waiting. */
  await expect(loading(held.page)).toBeVisible();
  await expect(title(held.page, held.show.titleName)).toHaveCount(0);

  await read.release();
  await expect(title(held.page, held.show.titleName)).toBeVisible();

  await held.context.close();
  await other.context.close();
});

test("while one tab's read is held, the same account's other tabs still answer", async ({
  browser,
  baseURL,
  slowRead,
}) => {
  const one = await reader(browser, baseURL);
  const read = slowRead(one.userId, "/library");
  await one.page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await read.reached();

  /* A request of its own, beside the held one: a fresh load of another tab. */
  const other = await one.context.newPage();
  await other.goto("/you");
  await expect(other.getByRole("heading", { level: 1, name: "Playwright Fixture" })).toBeVisible();
  await library(one.page).click();
  await expect(loading(one.page)).toBeVisible();

  await read.release();
  await expect(title(one.page, one.show.titleName)).toBeVisible();
  await one.context.close();
});

test("a read told to fail ends on the failure screen, and Try again reads it", async ({
  browser,
  baseURL,
  slowRead,
}) => {
  const one = await reader(browser, baseURL);
  const read = slowRead(one.userId, "/library");
  await one.page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await read.reached();
  await library(one.page).click();
  await expect(loading(one.page)).toBeVisible();
  await read.fail();
  await expect(one.page.getByText("This did not load")).toBeVisible();

  await one.page.getByRole("button", { name: "Try again" }).click();
  await expect(title(one.page, one.show.titleName)).toBeVisible();

  await one.context.close();
});

test("a test that ends, passed or failed, lets go of what it held", async ({
  browser,
  baseURL,
}) => {
  const one = await reader(browser, baseURL);
  /* A test's holds, made and ended by hand, as the fixture does. */
  const holds = slowReads();
  const read = holds.hold(one.userId, "/library");
  await one.page.goto("/library", { waitUntil: "commit" });
  await read.reached();
  await expect(loading(one.page)).toBeVisible();

  holds.end({ passed: false });
  await expect(title(one.page, one.show.titleName)).toBeVisible();

  await one.context.close();
});

test("a test that passed and never held its read is failed", () => {
  const passed = slowReads();
  passed.hold("nobody", "/you");
  expect(() => passed.end({ passed: true })).toThrow(/never was/);

  /* A failed test has its own failure to show. */
  const failed = slowReads();
  failed.hold("nobody", "/you");
  failed.end({ passed: false });
});
