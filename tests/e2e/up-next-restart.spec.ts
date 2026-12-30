import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Page } from "@playwright/test";

import { seedFixtureSession } from "./support/fixture-session";
import { seedWatchingShow } from "./support/fixture-library";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #323's browser property: **pressing Tonight while already on Tonight** returns the
 * scroll position to the top.
 *
 * ── Its own fixture account, not the shared one ───────────────────────────────────────
 *
 * This needs a library with content on Tonight, which the shared account
 * `pending-hold.spec.ts` depends on staying empty is not.
 *
 * ── Why the viewport is short ─────────────────────────────────────────────────────────
 *
 * This spec needs the *document*
 * to be taller than the *viewport* — the property the scroll-to-top assertion depends on
 * existing at all — and a shorter viewport gets there with a handful of seeded shows
 * rather than a library wide enough to overflow a tall one on its own.
 */

let userId: string;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  userId = session.userId;

  // Six shows, each queuing one unwatched episode, is enough cards on Continue watching to
  // push Tonight past a 400px viewport.
  for (let i = 0; i < 6; i += 1) {
    await seedWatchingShow(userId);
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "up-next-restart-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "up-next-restart-session.json") });

test.beforeEach(async ({ page }) => {
  // Narrow enough for the phone tab bar. Shorter than `poster-morph.spec.ts`'s own `721px`
  // for the reason in the file docblock above.
  await page.setViewportSize({ width: 500, height: 400 });
});

const tonightTabBarLink = (page: Page) =>
  page.locator('nav.phone-tab-bar a[href="/up-next"]');

test("pressing Tonight while already on Tonight returns to the top", async ({ page }) => {
  await page.goto("/up-next");
  await expect(tonightTabBarLink(page)).toHaveAttribute("aria-current", "page");
  await page.evaluate(() => window.scrollTo(0, 200));

  // Proven scrolled before proving reset, so a document too short to scroll cannot pass by
  // accident.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);

  await tonightTabBarLink(page).click();

  await expect(page).toHaveURL(/\/up-next$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
});
