import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Cookie, type Page } from "@playwright/test";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { test } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #304 — the first of the three browser-only properties named, and the only one this ticket builds: that a navigation resolving
 * faster than `--dur-pending-hold` paints no pending bars, and that the delay is not
 * proven by simply deleting the pending stage — a navigation slower than the hold still
 * has to show it.
 *
 * ── What "paints no pending bars" means, and how it is caught ────────────────────────
 *
 * `app/globals.css`'s `route-pending-hold` utility (issue #301) never toggles
 * `display`: the held `<div role="status" class="pending route-pending-hold">` is opacity
 * `0` from the instant it mounts, and only becomes visible when its `route-pending-reveal`
 * keyframe actually starts — which, per the CSS spec, a browser fires an `animationstart`
 * event for at the moment the animation begins, i.e. once `--dur-pending-hold` has
 * elapsed. A navigation that resolves and unmounts that node first cancels the animation
 * before it ever starts, so `animationstart` never fires at all — nothing here polls
 * opacity or races a timer against the network; it listens for the one DOM event the
 * browser itself only raises when the bars would have become visible.
 *
 * ── The two navigations, and why they are real rather than mocked ──────────────────────
 *
 * The hold is for a navigation with no slide (#649): a slide draws its loading screen from
 * the first frame, which `navigation-motion.spec.ts` shows. The fast case opens a title from
 * Tonight, which fades in a window of any width; its name paints only once the read has
 * completed. It makes the hold longer in the page, so a busy machine's late answer is still
 * inside it (#790), and lets the answer go only once the loading screen is up.
 *
 * The slow case goes from Tonight to the Library with the server's read held
 * (`support/slow-read.ts`) until the bars have shown. Its account carries no library
 * entries, so `/library` resolves to `EmptyLibrary` ("Your library is empty").
 */

declare global {
  interface Window {
    __pendingRevealed?: boolean;
  }
}

/** Sets a flag the moment the held pending line's hold actually elapses — see the file
 *  docblock. Installed before the navigation that is meant to trigger, or not trigger,
 *  it. */
async function watchForRevealedPending(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__pendingRevealed = false;
    document.addEventListener(
      "animationstart",
      (event) => {
        if (event.animationName === "route-pending-reveal") {
          window.__pendingRevealed = true;
        }
      },
      true,
    );
  });
}

// `sidebar-nav.tsx` and `tab-bar.tsx` both label their own destinations nav
// `aria-label="Primary"` — one for desktop, one for phone, both present in the DOM at
// every viewport and told apart only by CSS. `aside` is `sidebar.tsx`'s own wrapper and
// the phone tab bar has no ancestor by that name, so it is what disambiguates the two
// without reaching for visibility, which a headless run cannot be relied on to compute
// the same way twice.
const libraryLink = (page: Page) =>
  page.locator('aside nav[aria-label="Primary"] a[href="/library"]');
const emptyLibraryMarker = (page: Page) => page.getByText("Your library is empty");

test.describe("a navigation with no slide", () => {
  const session = path.join(__dirname, ".auth", "pending-hold-session.json");
  let show: SeededTitle;

  test.beforeAll(async () => {
    const reader = await seedFixtureSession();
    show = await seedShowWithSeason(reader.userId, { episodes: 2, watched: [1] });
    mkdirSync(path.dirname(session), { recursive: true });
    writeFileSync(session, JSON.stringify(toStorageState(reader), null, 2));
  });

  test.use({ storageState: session });

  test("faster than the delay paints no pending bars", async ({ page }) => {
    await page.goto("/up-next");
    await page.waitForLoadState("networkidle");
    await watchForRevealedPending(page);
    /* Longer than any machine takes to answer, so the machine's speed is not in it. */
    await page.addStyleTag({ content: ":root { --dur-pending-hold: 600s }" });
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    await page.route("**/titles/**", async (route) => {
      await answered;
      await route.continue();
    });

    await page.locator('main a[href^="/titles/"]').first().click();
    /* The loading screen is up and has had two frames, so bars that aren't held have shown. */
    await expect(page.locator("main .route-pending-hold").first()).toBeAttached();
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
    answer();
    await expect(page.getByRole("heading", { level: 1, name: show.titleName })).toBeVisible();

    expect(await page.evaluate(() => window.__pendingRevealed)).toBe(false);
  });
});

test("a navigation slower than the delay does show the pending state", async ({
  page,
  context,
  slowRead,
}) => {
  /* Its own account, with nothing in its library. */
  const reader = await seedFixtureSession();
  await context.clearCookies();
  await context.addCookies(toStorageState(reader).cookies as Cookie[]);

  const read = slowRead(reader.userId, "/library");
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await read.reached();
  await watchForRevealedPending(page);
  await libraryLink(page).click();
  /* Held until the bars have shown, so no machine's speed is in it. */
  await expect.poll(() => page.evaluate(() => window.__pendingRevealed)).toBe(true);
  await read.release();
  await expect(emptyLibraryMarker(page)).toBeVisible({ timeout: 10_000 });
});
