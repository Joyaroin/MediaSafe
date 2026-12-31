import { expect, type Page, type Route } from "@playwright/test";

import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { test } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";
import { settled } from "./support/view-transition";
import { NOWHERE, standInForPictures, standInForWhereToWatch } from "./support/where-to-watch";

const PHONE = { width: 390, height: 844 };
const HEADINGS = {
  "/up-next": "Tonight",
  "/coming-up": "Coming up",
  "/search": "Search",
  "/library": "Library",
  "/you": "Playwright Fixture",
} as const;
type Tab = keyof typeof HEADINGS;

const bar = (page: Page) => page.getByRole("navigation", { name: "Primary" });
const tab = (page: Page, href: Tab) => bar(page).locator(`a[href="${href}"]`);
const heading = (page: Page, href: Tab) =>
  page.getByRole("heading", { level: 1, name: HEADINGS[href], exact: true });
const reading = (page: Page) => page.getByRole("status").filter({ hasText: /^Reading/ });
const address = (href: Tab) => new RegExp(`${href}$`);

async function selected(page: Page, href: Tab, check = expect) {
  await check(bar(page).locator('[aria-current="page"]')).toHaveCount(1);
  await check(tab(page, href)).toHaveAttribute("aria-current", "page");
  await check(bar(page).locator("a:has(.text-accent)")).toHaveCount(1);
  await check(tab(page, href).locator(".text-accent")).toBeVisible();
}

async function atRest(page: Page, href: Tab) {
  await expect(page).toHaveURL(address(href));
  await expect(heading(page, href)).toBeVisible();
  await expect(reading(page)).toHaveCount(0);
  await settled(page);
  await selected(page, href);
}

function drawFrom(seed: number) {
  return <T>(choices: readonly T[]): T => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return choices[Math.floor((seed / 2 ** 32) * choices.length)];
  };
}

for (const seed of [835, 4202, 59813]) {
  test(`random tab presses, a watch, and late answers (seed ${seed})`, async ({
    baseURL, browser, slowRead,
  }) => {
    test.setTimeout(90_000);
    const draw = drawFrom(seed);
    const session = await seedFixtureSession();
    const show = await seedShowWithSeason(session.userId, { episodes: 4, watched: [1] });
    const context = await browser.newContext({
      baseURL,
      storageState: toStorageState(session),
      viewport: PHONE,
    });

    try {
      const page = await context.newPage();
      await standInForPictures(page);
      await standInForWhereToWatch(page, () => NOWHERE);

      const readTabs = ["/library", "/coming-up", "/you"] as const;
      const lateTab = draw(readTabs);
      const failedTab = draw(readTabs.filter((href) => href !== lateTab));
      const lateRead = slowRead(session.userId, lateTab);
      const failedRead = slowRead(session.userId, failedTab);
      await page.goto("/up-next", { waitUntil: "domcontentloaded" });
      await atRest(page, "/up-next");

      await test.step(`${lateTab} twice, then Search before its answer`, async () => {
        // Withhold the router's answer too, so its loading screen cannot have moved the bar.
        let letRequestThrough!: () => void;
        const wait = new Promise<void>((resolve) => { letRequestThrough = resolve; });
        let asked = 0;
        await page.route((url) => url.pathname === lateTab, async (route) => {
          if (route.request().headers().rsc === "1") {
            asked += 1;
            await wait;
          }
          await route.fallback();
        });
        await tab(page, lateTab).click();
        await expect.poll(() => asked).toBeGreaterThan(0);
        await expect(heading(page, "/up-next")).toBeVisible();
        await selected(page, lateTab, expect.configure({ soft: true, timeout: 1_500 }));
        await tab(page, lateTab).click();
        const response = page.waitForEvent("requestfinished", {
          predicate: (request) =>
            new URL(request.url()).pathname === lateTab && request.headers().rsc === "1",
        });
        letRequestThrough();
        await lateRead.reached();
        await tab(page, "/search").click();
        await atRest(page, "/search");
        await lateRead.release();
        await response;
        await atRest(page, "/search");
      });

      await test.step(`fail ${failedTab}, then retry`, async () => {
        await tab(page, failedTab).click();
        await failedRead.reached();
        await expect(reading(page)).toBeVisible();
        await selected(page, failedTab);
        await failedRead.fail();
        await expect(page.getByRole("heading", { name: "This did not load" })).toBeVisible();
        await expect(page).toHaveURL(address(failedTab));
        await selected(page, failedTab);
        await page.getByRole("button", { name: "Try again" }).click();
        await atRest(page, failedTab);
      });

      await test.step("browser Back keeps the last completed tab", async () => {
        await page.goBack();
        await atRest(page, "/search");
      });

      await test.step("press another tab while a watch is unanswered", async () => {
        await tab(page, "/up-next").click();
        await atRest(page, "/up-next");
        let held: Route | undefined;
        await page.route("**/*", (route) => {
          if (route.request().method() === "POST" &&
              route.request().headers()["next-action"] &&
              route.request().postData()?.includes(show.libraryEntryId)) {
            held = route;
            return;
          }
          return route.fallback();
        });
        const mark = page.getByRole("button", {
          name: `Mark ${show.titleName}, Season 1, Episode 2 — Fixture Episode 2, watched`,
        });
        await mark.click();
        await expect.poll(() => held?.request().method()).toBe("POST");

        const other = draw(["/coming-up", "/search", "/library", "/you"] as const);
        await tab(page, other).click();
        await atRest(page, other);
        const answer = page.waitForResponse((response) => response.request() === held?.request());
        await held!.continue();
        expect((await answer).ok()).toBe(true);
        await atRest(page, other);
        await tab(page, "/up-next").click();
        await atRest(page, "/up-next");
        await expect(page.getByRole("button", {
          name: `Mark ${show.titleName}, Season 1, Episode 3 — Fixture Episode 3, watched`,
        })).toBeVisible();
      });

      let current: Tab = "/up-next";
      const tabs = Object.keys(HEADINGS) as Tab[];
      for (let index = 0; index < 6; index++) {
        const next = draw(tabs);
        await test.step(`settled press ${index + 1}: ${next}`, async () => {
          await tab(page, next).click();
          await atRest(page, next);
          current = next;
        });
      }
      const main = page.getByRole("main");
      const before = await main.innerText();
      await page.reload({ waitUntil: "domcontentloaded" });
      await atRest(page, current);
      await expect(main).toHaveText(before, { useInnerText: true });
    } finally {
      await context.close();
    }
  });
}
