import { expect as baseExpect, test, type Page } from "@playwright/test";

import { signIn } from "./support/ended-session";

/** Issue #862: a message that has been taken away leaves the page, whether or not its way out
 *  was seen. */

/** A wide limit, to stop a hang: nothing here is timed. */
const expect = baseExpect.configure({ timeout: 20_000 });
test.setTimeout(120_000);

const region = (page: Page) => page.getByRole("region", { name: "Failed saves" });
const messages = (page: Page) =>
  region(page).getByRole("alert").and(page.locator(":not([data-leaving])"));

/** A press before React has taken an element over is lost. */
const ready = (page: Page, selector: string) =>
  expect
    .poll(() =>
      page.locator(selector).filter({ visible: true }).first().evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);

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
  const fading = await messages(page).evaluate(async (alert) => {
    alert.querySelectorAll("button")[1]!.click();
    return alert.isConnected ? alert.getAnimations().length : 0;
  });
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
