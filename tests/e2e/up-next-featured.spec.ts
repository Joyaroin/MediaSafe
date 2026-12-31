import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { TONIGHT_SCRIM } from "@/app/poster-tint";

import { seedFixtureSession } from "./support/fixture-session";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #362 — the show watched most recently is drawn as the featured card, and it keeps
 * every behaviour of a compact card: mark, hold, Undo, advance, and leaving after its last
 * aired episode, when the next show becomes featured.
 *
 * Its own fixture account, for `up-next-restart.spec.ts`'s reason. The tests run in order
 * and share it: the last one marks the featured show off the rail.
 */

let older: SeededTitle;
let latest: SeededTitle;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  // Seeded in this order, so `latest`'s watch is the more recent and it is featured.
  older = await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });
  latest = await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "up-next-featured-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "up-next-featured-session.json") });

/** Tonight's featured block — a section of its own since Charcoal (issue #400), not a row. */
const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });

for (const [device, size] of [
  ["phone", { width: 500, height: 900 }],
  ["desktop", { width: 1280, height: 900 }],
] as const) {
  test(`features the most recently watched show on a ${device}`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto("/up-next");

    await expect(featured(page)).toHaveCount(1);
    await expect(featured(page)).toContainText(latest.titleName);
    await expect(featured(page)).not.toContainText(older.titleName);
  });
}

test("the featured card marks, holds, takes an Undo, and advances like any card", async ({
  page,
}) => {
  await page.goto("/up-next");
  const card = featured(page);

  await card.getByRole("button", { name: /^Mark .*, Season 1, Episode 2 — / }).click();
  await expect(card.getByText("Watched")).toBeVisible();
  await page.locator("[data-undo-bar]").getByRole("button", { name: /^Undo marking/ }).click();
  await expect(card.getByRole("button", { name: /^Mark .*, Season 1, Episode 2 — / })).toBeVisible();
  // Let the Undo's write and its render land first: an immediate re-mark is #390's race,
  // with its own spec (`up-next-undo-remark.spec.ts`).
  await page.waitForLoadState("networkidle");

  await card.getByRole("button", { name: /^Mark .*, Season 1, Episode 2 — / }).click();
  // The hold ends and the next episode slides in, still on the featured card.
  await expect(card.getByRole("button", { name: /^Mark .*, Season 1, Episode 3 — / })).toBeVisible();
  await expect(card).toContainText(latest.titleName);
});

test("when the featured show leaves, the next show is featured", async ({ page }) => {
  await page.goto("/up-next");
  const card = featured(page);

  await card.getByRole("button", { name: /^Mark .*, Season 1, Episode 3 — / }).click();
  await expect(card.getByText("Season 1 done")).toBeVisible();

  await expect(featured(page)).toContainText(older.titleName, { timeout: 10_000 });
  /* In the page: the *Undo* message beside it names the show for as long as it is up. */
  await expect(page.getByRole("main").getByText(latest.titleName)).toHaveCount(0);
});

/**
 * Below `lg:` the scrim is measured from the text — `tests/contrast.test.ts` composites it on
 * that assumption, and only a browser can check the layout keeps it: the words' box's own top
 * padding is the scrim's fade, and the gradient is its background. From `lg:` the shade is
 * the card's and the box has neither (#768). Since #766 the heading and the date are above
 * the card, over no picture. By the time these run the older show is featured, which is all
 * they need.
 */
for (const [layout, size] of [
  ["phone", { width: 390, height: 844 }],
  ["desktop", { width: 1440, height: 900 }],
] as const) {
  test(`on a ${layout} the heading and date are above the card, and the shade is that layout's`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await page.goto("/up-next");
    await expect(featured(page)).toHaveCount(1);
    await expect(featured(page).locator("h1")).toHaveCount(0);

    const measured = await featured(page).evaluate((section) => {
      const text = section.querySelector<HTMLElement>("[data-tonight-text]")!;
      const date = document.querySelector("main h1 + p")!;
      return {
        fade: parseFloat(getComputedStyle(text).paddingTop),
        scrim: getComputedStyle(text).backgroundImage,
        shade: getComputedStyle(section.querySelector("[data-pick-shade]")!).display,
        date: date.textContent,
        dateBottom: date.getBoundingClientRect().bottom,
        cardTop: section.getBoundingClientRect().top,
      };
    });

    if (layout === "phone") {
      expect(measured.fade).toBe(TONIGHT_SCRIM.below.fadeAbove);
      expect(measured.scrim).toContain("linear-gradient");
      expect(measured.shade).toBe("none");
    } else {
      expect(measured.scrim).toBe("none");
      expect(measured.shade).toBe("block");
    }
    expect(measured.date).toMatch(/^[A-Z][a-z]+day \d{1,2} [A-Z][a-z]+$/);
    expect(measured.cardTop).toBeGreaterThan(measured.dateBottom);
  });
}

test("one h1 on the screen, and it is Tonight", async ({ page }) => {
  await page.goto("/up-next");
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tonight");
});

