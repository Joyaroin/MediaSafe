import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * An error looks like an error, not a button (spec #638, section 3; #641), as a browser
 * paints it: a failure that appears after a press has a `danger` line, a warning sign and
 * `text` words; its *Try again* is solid `text`; a destructive control keeps `text` words.
 * `tests/error-treatment.test.ts` holds the surfaces that can be drawn without a browser.
 *
 * Its own fixture account, and serial: the tests share one list and one show.
 */

let show: SeededTitle;
const LIST = "Comfort shows";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  show = await seedShowWithSeason(session.userId, { episodes: 2, watched: [1] });

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "error-treatment-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "error-treatment-session.json") });

/** A colour token as this element resolves it, in the form computed styles come back in. */
const token = (element: Locator, name: string) =>
  element.evaluate((node, token) => {
    const probe = document.createElement("span");
    probe.style.color = `var(--color-${token})`;
    node.appendChild(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, name);

/** Every server action from here on fails on the wire, until the returned function is run. */
async function dropActions(page: Page): Promise<() => Promise<void>> {
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"]
      ? route.abort("failed")
      : route.fallback(),
  );
  return () => page.unroute("**/*");
}

/** The three cues: the line round `panel`, its one sign, and words that are `text`. */
async function expectError(panel: Locator, words: Locator) {
  await expect(words).toHaveCSS("color", await token(panel, "text"));
  const line = await panel.evaluate((node) => getComputedStyle(node).boxShadow);
  expect(line).toContain(await token(panel, "danger"));
  expect(line).toContain("inset");

  const sign = panel.locator("[data-warning-sign]");
  await expect(sign).toHaveCount(1);
  await expect(sign).toBeVisible();
  await expect(sign).toHaveAttribute("aria-hidden", "true");
  await expect(sign).toHaveCSS("stroke", await token(panel, "danger"));
}

/** A solid `text` button: `ground` words on `text`, and a change under a pointer. */
async function expectSolid(page: Page, button: Locator) {
  const text = await token(button, "text");
  await page.mouse.move(0, 0);
  await expect(button).toHaveCSS("background-color", text);
  await expect(button).toHaveCSS("color", await token(button, "ground"));

  await button.hover();
  await expect(button).not.toHaveCSS("background-color", text);
  await expect(button).toHaveCSS("color", await token(button, "ground"));
}

for (const scheme of ["light", "dark"] as const) {
  test(`a failed read in the list picker has all three cues, and Try again reads again (${scheme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`/titles/${show.libraryEntryId}`);

    const restore = await dropActions(page);
    await page.getByRole("button", { name: /^List: add / }).click();

    const dialog = page.getByRole("dialog");
    const panel = dialog.locator("section", { hasText: "This did not load" });
    await expect(panel).toBeVisible();
    await expectError(panel, panel.getByRole("heading", { name: "This did not load" }));
    const again = panel.getByRole("button", { name: "Try again" });
    await expectSolid(page, again);

    await restore();
    await again.click();
    await expect(panel).toBeHidden();
  });
}

test("a lost write raises one toast with all three cues and a solid Try again", async ({ page }) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await dropActions(page);

  await page.getByLabel("More actions").filter({ visible: true }).click();
  await page.getByRole("button", { name: "Give up on this show" }).click();

  const toast = page.getByRole("alert").filter({ hasText: "That did not save" });
  await expect(toast).toBeVisible();
  await expectError(toast, toast.getByRole("heading", { name: "That did not save" }));
  const again = toast.getByRole("button", { name: "Try again" });
  await expectSolid(page, again);

  // A retry that fails again raises no second toast.
  const retried = page.waitForEvent("requestfailed");
  await again.click();
  await retried;
  await expect(toast).toHaveCount(1);
});

test("a failed sign-in has all three cues", async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const page = await context.newPage();
  await page.goto("/sign-in?error=access_denied");

  const panel = page.locator("section", { hasText: "That did not sign you in" });
  await expectError(panel, panel.getByRole("heading", { name: "That did not sign you in" }));
  await context.close();
});

test("a duplicate list name is text with the sign, and the field keeps its danger line", async ({
  page,
}) => {
  await page.goto("/lists");
  const field = page.getByRole("textbox", { name: "List name" });
  await field.fill(LIST);
  await page.getByRole("button", { name: "New list" }).click();
  await expect(page.getByRole("link", { name: new RegExp(LIST) })).toBeVisible();

  await field.fill(LIST);
  await page.getByRole("button", { name: "New list" }).click();

  const error = page.getByRole("alert").filter({ hasText: "You already have a list called" });
  await expect(error).toBeVisible();
  await expect(error).toHaveCSS("color", await token(error, "text"));
  await expect(error.locator("[data-warning-sign]")).toHaveCSS("stroke", await token(error, "danger"));
  const well = field.locator("..");
  await expect
    .poll(() => well.evaluate((node) => getComputedStyle(node).boxShadow))
    .toContain(await token(well, "danger"));
});

test("a list name as long as the field takes, with no space in it, wraps inside the error", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/lists");
  const field = page.getByRole("textbox", { name: "List name" });
  const long = "W".repeat(60);
  await field.fill(long);
  await page.getByRole("button", { name: "New list" }).click();
  await expect(page.getByRole("link", { name: new RegExp(long) })).toBeVisible();
  await field.fill(long);
  await page.getByRole("button", { name: "New list" }).click();

  const error = page.getByRole("alert").filter({ hasText: "You already have a list called" });
  await expect(error).toContainText(long);
  await expect(error.locator("[data-warning-sign]")).toBeVisible();
  const box = await error.evaluate((node) => ({
    over: node.scrollWidth - node.clientWidth,
    right: node.getBoundingClientRect().right,
    lines: node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight),
  }));
  // The name really was too wide for one line.
  expect(box.lines).toBeGreaterThan(2);
  expect(box.over).toBeLessThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(390);
});

const openList = async (page: Page, name: string) => {
  await page.goto("/library?view=lists");
  await page.getByRole("link", { name: new RegExp(name) }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
};

test("a destructive menu item has a danger icon and text words", async ({ page }) => {
  await openList(page, LIST);
  await page.getByLabel(`More for ${LIST}`).filter({ visible: true }).click();

  const item = page.getByRole("button", { name: "Delete list" });
  await expect(item).toHaveCSS("color", await token(item, "text"));
  await expect(item.locator("svg")).toHaveCSS("fill", await token(item, "danger"));

  // The dialog's own button: the line at rest, text words, and `sunk` under a pointer.
  await item.click();
  const confirm = page.getByRole("dialog").getByRole("button", { name: "Delete list" });
  await expectDestructive(page, confirm);
});

test("renaming a list to a name already taken says so in text, with the sign", async ({ page }) => {
  await page.goto("/lists");
  await page.getByRole("textbox", { name: "List name" }).fill("Rainy days");
  await page.getByRole("button", { name: "New list" }).click();
  await expect(page.getByRole("link", { name: /Rainy days/ })).toBeVisible();
  await openList(page, "Rainy days");

  await page.getByLabel("More for Rainy days").filter({ visible: true }).click();
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("textbox", { name: "List name" }).fill(LIST);
  await page.getByRole("button", { name: "Save" }).click();

  const error = page.getByRole("alert").filter({ hasText: "You already have a list with that name." });
  await expect(error).toBeVisible();
  await expect(error).toHaveCSS("color", await token(error, "text"));
  await expect(error.locator("[data-warning-sign]")).toHaveCSS("stroke", await token(error, "danger"));
});

test("the take-off cross turns danger under a pointer, in both list views", async ({ page }) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await page.getByRole("button", { name: /^List: add / }).click();
  const added = page.waitForResponse((response) => response.request().method() === "POST");
  await page.getByRole("dialog").getByRole("button", { name: `Add to ${LIST}` }).click();
  await added;

  await openList(page, LIST);
  const takeOff = page.getByRole("button", { name: `Take ${show.titleName} off this list` });
  const cross = takeOff.locator("svg");
  for (const view of ["Icons", "List"]) {
    await page.getByRole("button", { name: view, exact: true }).click();
    await page.mouse.move(0, 0);
    await expect(cross).toHaveCSS("stroke", await token(takeOff, "dim"));
    await takeOff.hover();
    await expect(cross).toHaveCSS("stroke", await token(takeOff, "danger"));
  }
});

async function expectDestructive(page: Page, button: Locator) {
  const text = await token(button, "text");
  await page.mouse.move(0, 0);
  await expect(button).toHaveCSS("color", text);
  await expect(button).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect(await button.evaluate((node) => getComputedStyle(node).boxShadow)).toContain(
    await token(button, "danger"),
  );

  await button.hover();
  await expect(button).toHaveCSS("background-color", await token(button, "sunk"));
  await expect(button).toHaveCSS("color", text);
}

test("the title menu's Remove has a danger icon, and its page's button keeps text words", async ({
  page,
}) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await page.getByLabel("More actions").filter({ visible: true }).click();

  const item = page.getByRole("link", { name: /Remove .* from your library/ });
  await expect(item).toHaveCSS("color", await token(item, "text"));
  await expect(item.locator("svg")).toHaveCSS("fill", await token(item, "danger"));

  await item.click();
  const remove = page.getByRole("button", { name: `Remove ${show.titleName}` });
  await expectDestructive(page, remove);

  // Its failure: all three cues, above the same button, which does not change.
  await dropActions(page);
  await remove.click();
  const panel = page.locator('section[role="alert"]', { hasText: "does not know whether" });
  await expectError(panel, panel.getByRole("heading"));
  await expect(panel.getByRole("button", { name: "Try again" })).toHaveCount(0);
});

test("the watch menu's Unwatch has a danger icon and text words", async ({ page }) => {
  await page.goto(`/titles/${show.libraryEntryId}`);
  await page
    .getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: /watched\. Change this watch$/ })
    .first()
    .click();

  const item = page.getByRole("dialog").getByRole("button", { name: /^Unwatch/ });
  const label = item.locator("span").first();
  await expect(label).toHaveCSS("color", await token(item, "text"));
  await expect(label.locator("svg")).toHaveCSS("fill", await token(item, "danger"));
});

test("delete account: the armed button keeps text words, and a failed delete has all three cues", async ({
  page,
}) => {
  await page.goto("/settings/delete-account");
  await page.getByRole("textbox").fill("delete");
  const button = page.getByRole("button", { name: "Delete my account" });
  await expect(button).toBeEnabled();
  await expectDestructive(page, button);

  await dropActions(page);
  await button.click();
  const panel = page.locator('section[role="alert"]', { hasText: "does not know whether your account" });
  await expectError(panel, panel.getByRole("heading"));
});

test("a failed sign-out has all three cues, above a button that does not change", async ({ page }) => {
  await page.goto("/settings");
  const button = page.getByRole("button", { name: "Sign out", exact: true });
  const rest = await button.getAttribute("class");
  await page.route("**/api/auth/sign-out", (route) => route.fulfill({ status: 500, body: "{}" }));
  await button.click();

  const panel = page.locator('section[role="alert"]', { hasText: "You are still signed in" });
  await expectError(panel, panel.getByRole("heading"));
  await expect(button).toHaveAttribute("class", rest!);
});
