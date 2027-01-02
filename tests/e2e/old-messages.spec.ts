import { expect as baseExpect, test, type Page, type Route } from "@playwright/test";
import { and, count, eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";
import { seedShowWithSeason } from "./support/fixture-library";
import { holdTabs } from "./support/tabs";

/**
 * Issue #862: an old message about a show being stopped, or about *Watched up to here*, is
 * taken away by a newer change, so its *Try again* can't undo that change. And a message that
 * has been taken away leaves the page, whether or not its way out was seen.
 */

/** A wide limit, to stop a hang: nothing here is timed. */
const expect = baseExpect.configure({ timeout: 20_000 });
test.setTimeout(120_000);

const region = (page: Page) => page.getByRole("region", { name: "Failed saves" });
const messages = (page: Page) =>
  region(page).getByRole("alert").and(page.locator(":not([data-leaving])"));
const stateButton = (page: Page) =>
  page.getByRole("main").locator('button[aria-haspopup="menu"]').filter({ visible: true });

const stoppedAt = (id: string) =>
  withDb(async (db) =>
    (await db.select().from(schema.libraryEntry).where(eq(schema.libraryEntry.id, id)))[0]!
      .abandonedAt,
  );

const watchesOf = (libraryEntryId: string) =>
  withDb(async (db) =>
    (await db.select({ n: count() }).from(schema.watch)
      .where(and(eq(schema.watch.libraryEntryId, libraryEntryId))))[0]!.n,
  );

/** A press before React has taken an element over is lost. */
const ready = (page: Page, selector: string) =>
  expect
    .poll(() =>
      page.locator(selector).filter({ visible: true }).first().evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);

/**
 * Loses the next Server Action and no other: the read the app makes after a lost save is one
 * too. `saved` lets it reach the server first, so that only its answer is lost.
 */
async function loseNext(page: Page, { saved = false } = {}) {
  let taken = false;
  await page.route("**/*", async (route: Route) => {
    const request = route.request();
    if (taken || request.method() !== "POST" || !request.headers()["next-action"]) {
      return route.fallback();
    }
    taken = true;
    if (saved) await route.fetch();
    await route.abort("failed");
  });
}

/** By the app's own link, so that the page, and what it holds, stays. */
async function toYou(page: Page) {
  await page.locator('a[href="/you"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/you$/);
}

async function chooseState(page: Page, item: "Stop watching" | "Pick it up again") {
  await stateButton(page).click();
  await page.getByRole("menuitem", { name: item }).click();
}

test("a lost Start again on You goes once the show's page has picked it up and stopped it", async ({ page }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 2, watched: [1], abandoned: true });
  await page.goto("/you");
  await ready(page, `button[aria-label="Start ${show.titleName} again"]`);

  await loseNext(page);
  await page.getByRole("button", { name: `Start ${show.titleName} again` }).click();
  await expect(messages(page)).toHaveCount(1);

  await page.locator(`main a[href="/titles/${show.libraryEntryId}"]`).filter({ visible: true }).click();
  await expect(stateButton(page)).toHaveText("Dropped");
  await chooseState(page, "Pick it up again");
  await expect(stateButton(page)).toHaveText("Watching");
  expect(await stoppedAt(show.libraryEntryId)).toBeNull();
  await chooseState(page, "Stop watching");
  await expect.poll(() => stoppedAt(show.libraryEntryId)).not.toBeNull();

  await expect(messages(page)).toHaveCount(0);
  await toYou(page);
  const again = page.getByRole("button", { name: `Start ${show.titleName} again` });
  await expect(again).toBeVisible();
  await page.reload();
  await expect(again).toBeVisible();
});

test("a lost Stop watching goes once Start again on You lands", async ({ page }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 2, watched: [1] });
  // No copy of You from before the show was stopped: a lost answer tells the page to drop none.
  const tabs = await holdTabs(page);
  tabs.drop("/you");
  await page.goto(`/titles/${show.libraryEntryId}`);
  await ready(page, 'main button[aria-haspopup="menu"]');

  // Saved, and only its answer lost: You then has the show to start again.
  await loseNext(page, { saved: true });
  await chooseState(page, "Stop watching");
  await expect(messages(page)).toHaveCount(1);
  await expect(stateButton(page)).toHaveText("Dropped");

  tabs.release("/you");
  await toYou(page);
  await page.getByRole("button", { name: `Start ${show.titleName} again` }).click();
  await expect.poll(() => stoppedAt(show.libraryEntryId)).toBeNull();

  await expect(messages(page)).toHaveCount(0);
  await page.goBack();
  await expect(stateButton(page)).toHaveText("Watching");
  await page.reload();
  await expect(stateButton(page)).toHaveText("Watching");
});

test("a lost Watched up to here goes once one of its episodes is unwatched", async ({ page }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 3, watched: [] });
  await page.goto(`/titles/${show.libraryEntryId}`);
  const markSeason = page.getByRole("button", { name: "Mark season", exact: true });
  await expect(markSeason).toBeVisible();
  await ready(page, 'main button[aria-haspopup="menu"]');

  await loseNext(page);
  await markSeason.click();
  await page.getByRole("dialog").getByRole("button", { name: /^Record / }).click();
  await expect(messages(page)).toHaveCount(1);

  await page.getByRole("region", { name: "Episodes" }).getByRole("button", { name: /Fixture Episode 1 watched$/ }).press("Enter");
  await expect.poll(() => watchesOf(show.libraryEntryId)).toBe(1);
  await page.getByRole("button", { name: /Fixture Episode 1, watched\. Change this watch$/ }).press("Enter");
  await page.getByRole("dialog").getByRole("button", { name: /^Unwatch/ }).click();
  await expect.poll(() => watchesOf(show.libraryEntryId)).toBe(0);

  await expect(messages(page)).toHaveCount(0);
  const unticked = page.getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: /Fixture Episode \d watched$/ });
  await expect(unticked).toHaveCount(3);
  await page.reload();
  await expect(unticked).toHaveCount(3);
});

/** Settings with its name's save lost at every press. */
async function losingName(page: Page) {
  await signIn(page);
  await page.goto("/settings");
  await ready(page, "input[name], input");
  await page.route("**/api/auth/update-user", (route) => route.abort("failed"));
  const field = page.getByLabel("Display name").filter({ visible: true });
  return async (name: string) => {
    await field.fill(name);
    await page.getByRole("button", { name: /^(Save|Saving)$/ }).click();
  };
}

/** Presses *Dismiss* as the message goes into the page, before it has been drawn. */
const dismissOnArrival = (page: Page) =>
  page.evaluate(() => {
    Object.assign(window, { dismissed: false });
    new MutationObserver((_, observer) => {
      const button = [...document.querySelectorAll<HTMLButtonElement>('[role="alert"] button')]
        .find((one) => one.textContent === "Dismiss");
      if (!button) return;
      observer.disconnect();
      Object.assign(window, { dismissed: true });
      button.click();
    }).observe(document.body, { subtree: true, childList: true });
  });

test("a message taken away leaves the page, seen or not", async ({ page }) => {
  const lose = await losingName(page);

  for (const reducedMotion of ["no-preference", "reduce"] as const) {
    await page.emulateMedia({ reducedMotion });
    await dismissOnArrival(page);
    await lose(`Unseen ${reducedMotion}`);
    await page.waitForFunction(() => "dismissed" in window && window.dismissed === true);
    await expect(region(page)).toHaveCount(0);
  }

  // Seen, it still fades out before it goes.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await lose("Seen");
  await expect(messages(page)).toHaveCSS("opacity", "1");
  // Asked as it is marked as leaving, before a frame of the way out is drawn.
  const fading = await messages(page).evaluate(
    (alert) =>
      new Promise<number>((resolve) => {
        new MutationObserver((_, observer) => {
          observer.disconnect();
          resolve(alert.getAnimations().length);
        }).observe(alert, { attributeFilter: ["data-leaving"] });
        alert.querySelectorAll("button")[1]!.click();
      }),
  );
  expect(fading).toBeGreaterThan(0);
  await expect(region(page)).toHaveCount(0);
});

test("the keyboard goes to main as the Failed saves region goes from under it", async ({ page }) => {
  const lose = await losingName(page);
  await lose("Focused");
  await expect(messages(page)).toHaveCSS("opacity", "1");

  await region(page).focus();
  await expect(region(page)).toBeFocused();
  // A press that moves no focus: the message goes as one the app takes away does.
  await messages(page).getByRole("button", { name: "Dismiss" }).evaluate((button: HTMLElement) => button.click());

  await expect(region(page)).toHaveCount(0);
  await expect(page.getByRole("main")).toBeFocused();
});
