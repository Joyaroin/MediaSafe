import { existsSync } from "node:fs";

import {
  expect,
  test,
  webkit,
  type Browser,
  type BrowserContextOptions,
  type Page,
} from "@playwright/test";

import { endSessions, expectSignIn } from "./support/ended-session";
import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { test as withSlowRead } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";
import {
  TABS,
  atRest,
  changeOver,
  expectNothingLeft,
  expectOwnLoading,
  forget,
  heading,
  holdTabs,
  ownLoading,
  reading,
  selected,
  stopClock,
  tab,
  type Tab,
} from "./support/tabs";
import { NOWHERE, standInForPictures, standInForWhereToWatch } from "./support/where-to-watch";

/**
 * The loading screen the app draws itself for a tab the router has nothing to draw for (#836):
 * `app/(signed-in)/tab-screen.tsx`, on `app/loading-wait.ts`'s wait, which
 * `tests/loading-wait.test.ts` sweeps. Here each move is made with every request for the tab
 * held, and the page's clock stopped, so the wait is the test's to run.
 * `tab-moves.spec.ts` presses the same at random.
 */

const PHONE = { width: 390, height: 844 };

/** A signed-in page with a show on Tonight and every tab's requests held. */
async function signedIn(
  browser: Browser,
  baseURL: string | undefined,
  { size = PHONE, shows = 1, touch = false } = {},
) {
  const session = await seedFixtureSession();
  const seeded = [];
  for (let at = 0; at < shows; at++) {
    seeded.push(await seedShowWithSeason(session.userId, {
      episodes: 3, watched: [1], name: `River House ${at + 1}`,
    }));
  }
  const context = await browser.newContext({
    baseURL,
    viewport: size,
    hasTouch: touch,
    reducedMotion: "no-preference",
    storageState: toStorageState(session) as BrowserContextOptions["storageState"],
  });
  const page = await context.newPage();
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);
  const requests = await holdTabs(page);
  return { page, context, requests, userId: session.userId, show: seeded[0]! };
}

/** Opens `at` and waits for the bars to have asked for the other tabs, so a press is heard. */
async function open(
  page: Page,
  requests: Awaited<ReturnType<typeof holdTabs>>,
  at: string,
  asked: Tab = "/library",
) {
  await page.goto(at, { waitUntil: "domcontentloaded" });
  await expect.poll(() => requests.held(asked)).toBeGreaterThan(0);
  await changeOver(page);
  await page.clock.install();
  await stopClock(page);
}

/** Presses the tab and runs the page's clock to where the app draws its loading screen. */
async function pressAndWait(page: Page, href: Tab) {
  await tab(page, href).click();
  await selected(page, href);
  await page.clock.runFor(399);
  await expect(ownLoading(page)).toHaveCount(0);
  await page.clock.runFor(1);
  await expectOwnLoading(page, href);
}

async function arrives(page: Page, href: Tab) {
  await page.clock.resume();
  await atRest(page, href);
  await expectNothingLeft(page);
}

/** Where the loading screen's window-high box is drawn. */
const cover = (page: Page) => ownLoading(page).locator("> div").boundingBox();

for (const engine of ["Chromium", "WebKit"] as const) {
  test(`${engine} at 390: a tab with no copy draws its loading screen once, until the page`, async ({
    baseURL, browser,
  }) => {
    test.skip(engine === "WebKit" && !existsSync(webkit.executablePath()), "WebKit is not installed");
    const own = engine === "WebKit" ? await webkit.launch() : browser;
    const { page, context, requests } = await signedIn(own, baseURL);
    /** Counts the loading screens put on screen from here on, whoever draws them. */
    const count = () =>
      page.evaluate(() => {
        window.screensDrawn = 0;
        window.screenCounter?.disconnect();
        window.screenCounter = new MutationObserver((records) => {
          for (const node of records.flatMap((record) => [...record.addedNodes])) {
            if (!(node instanceof Element)) continue;
            for (const marker of [node, ...node.querySelectorAll("[data-tab-loading]")]) {
              if (marker.matches("[data-tab-loading]") && !marker.parentElement!.closest("[hidden]")) {
                window.screensDrawn! += 1;
              }
            }
          }
        });
        window.screenCounter.observe(document.body, { childList: true, subtree: true });
      });

    async function drawnOnce(href: Tab) {
      await count();
      await pressAndWait(page, href);
      await expect(reading(page).locator(".pending-bar").first()).toBeVisible();
      // No timer takes it away.
      await page.clock.runFor(60_000);
      await expectOwnLoading(page, href);
      requests.release(href);
      await arrives(page, href);
      expect(await page.evaluate(() => window.screensDrawn)).toBe(1);
    }

    try {
      await test.step("pressed as the app opens", async () => {
        await open(page, requests, "/up-next");
        await drawnOnce("/library");
      });

      await test.step("pressed six minutes on, the copy thrown away", async () => {
        for (const href of TABS) requests.release(href);
        await tab(page, "/coming-up").click();
        await atRest(page, "/coming-up");
        await page.waitForLoadState("networkidle");
        await forget(page, requests);
        await drawnOnce("/library");
      });
    } finally {
      await context.close();
      if (own !== browser) await own.close();
    }
  });
}

test("from a screen scrolled down, it fills the window from the top, and Back returns there", async ({
  baseURL, browser,
}) => {
  const { page, context, requests } = await signedIn(browser, baseURL, { shows: 20 });
  requests.release("/library");
  await page.goto("/library?view=show&section=watching", { waitUntil: "domcontentloaded" });
  const watching = page.getByRole("heading", { name: "Watching", level: 1, exact: true });
  await expect(watching).toBeVisible();
  await expect.poll(() => requests.held("/up-next")).toBeGreaterThan(0);
  await changeOver(page);
  await page.clock.install();
  await stopClock(page);
  const scroll = () => page.evaluate(() => window.scrollY);
  await page.evaluate(() => window.scrollTo(0, 260));
  await expect.poll(scroll).toBe(260);

  await pressAndWait(page, "/up-next");
  await changeOver(page);
  expect(await cover(page)).toEqual({ x: 0, y: 0, ...PHONE });
  expect(await scroll()).toBe(260);
  await expect(watching).toBeHidden();

  // A wheel over it moves nothing: the screen underneath is out of sight.
  await page.evaluate(() =>
    window.addEventListener("wheel", () => (window.wheeled = true), { once: true, passive: true }),
  );
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, 500);
  await page.waitForFunction(() => window.wheeled);
  expect(await scroll()).toBe(260);

  requests.release("/up-next");
  await arrives(page, "/up-next");
  await expect.poll(scroll).toBe(0);
  await page.goBack();
  await expect(watching).toBeVisible();
  await expect.poll(scroll).toBe(260);
  await context.close();
});

test("called off by the tab the reader is on, or by Back, it goes at once", async ({
  baseURL, browser,
}) => {
  const { page, context, requests, show } = await signedIn(browser, baseURL);
  await open(page, requests, "/up-next");

  await test.step("the present tab, and the screen underneath takes presses", async () => {
    await pressAndWait(page, "/library");
    await tab(page, "/up-next").click();
    await expect(ownLoading(page)).toHaveCount(0);
    await selected(page, "/up-next");
    await expectNothingLeft(page);
    await page.clock.resume();
    await page.getByRole("button", { name: new RegExp(`^Mark ${show.titleName}, Season 1, Episode 2`) }).click();
    await expect(
      page.getByRole("button", { name: new RegExp(`^Mark ${show.titleName}, Season 1, Episode 3`) }),
    ).toBeVisible();
    requests.release("/library");
    requests.release("/up-next");
    await atRest(page, "/up-next");
  });

  await test.step("the browser's Back, to the screen before the one left", async () => {
    requests.release("/coming-up");
    await tab(page, "/coming-up").click();
    await atRest(page, "/coming-up");
    await forget(page, requests);
    await pressAndWait(page, "/you");
    await page.goBack();
    await expect(ownLoading(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/up-next$/);
    requests.release("/you");
    requests.release("/up-next");
    await page.clock.resume();
    await atRest(page, "/up-next");
    await expectNothingLeft(page);
  });
  await context.close();
});

for (const [ending, how] of [
  ["a request with no answer", "dropped"],
  ["a server that answers 500", 500],
] as const) {
  test(`${ending} ends on a freshly loaded page, with no loading screen left`, async ({
    baseURL, browser,
  }) => {
    const { page, context, requests } = await signedIn(browser, baseURL);
    await open(page, requests, "/up-next");
    await page.evaluate(() => Object.assign(window, { before: true }));
    await pressAndWait(page, "/library");

    // The router gives up and loads the address as a page of its own.
    requests.drop("/library", how);
    await page.clock.resume();
    await page.waitForFunction(() => !("before" in window));
    await expect(heading(page, "/library")).toBeVisible();
    await selected(page, "/library");
    await expectNothingLeft(page);
    await context.close();
  });
}

test("an ended session ends on sign-in, with no loading screen left", async ({
  baseURL, browser,
}) => {
  const { page, context, requests, userId } = await signedIn(browser, baseURL);
  await open(page, requests, "/up-next");
  await pressAndWait(page, "/library");

  await endSessions(userId);
  requests.release("/library");
  await page.clock.resume();
  await expectSignIn(page);
  await expect(ownLoading(page)).toHaveCount(0);
  await expect(page.locator("[inert]")).toHaveCount(0);
  await context.close();
});

withSlowRead("the keyboard and a screen reader get the loading screen and the bars, and focus stays", async ({
  baseURL, browser, slowRead,
}) => {
  const { page, context, requests, userId } = await signedIn(browser, baseURL);
  const focused = tab(page, "/library");

  await test.step("focus in the covered screen goes to the pressed tab, and stays for the page", async () => {
    requests.release("/search");
    await open(page, requests, "/search");
    const field = page.getByRole("searchbox");
    await field.focus();
    // A tap on an iPhone presses a link without moving focus to it.
    await focused.evaluate((link: HTMLElement) => link.click());
    await selected(page, "/library");
    await expect(field).toBeFocused();
    await page.clock.runFor(400);
    await expectOwnLoading(page, "/library");
    await expect(focused).toBeFocused();
    await changeOver(page);

    // Nothing of Search is left to a screen reader, and one thing says it is reading.
    await expect(page.getByRole("searchbox")).toHaveCount(0);
    await expect(heading(page, "/search")).toHaveCount(0);
    await expect(heading(page, "/library")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: /^Reading/ })).toHaveCount(1);

    // Nor to the keyboard, round twice the bar's five links.
    let onTabs = 0;
    for (let press = 0; press < 10; press++) {
      await page.keyboard.press("Tab");
      const at = await page.evaluate(() => {
        const element = document.activeElement!;
        if (element === document.body) return "nothing";
        if (element.closest('nav[aria-label="Primary"]')) return "a bar";
        return element.closest("[data-own-loading]") ? "the loading screen" : element.outerHTML;
      });
      expect(["nothing", "a bar", "the loading screen"]).toContain(at);
      if (at === "a bar") onTabs += 1;
    }
    expect(onTabs).toBeGreaterThan(0);

    await focused.focus();
    requests.release("/library");
    await arrives(page, "/library");
    await expect(focused).toBeFocused();
  });

  await test.step("a call-off leaves it on the tab that called it off, or on the pressed one", async () => {
    requests.release("/up-next");
    await tab(page, "/up-next").click();
    await atRest(page, "/up-next");
    await forget(page, requests);
    await focused.press("Enter");
    await page.clock.runFor(400);
    await expectOwnLoading(page, "/library");
    await expect(focused).toBeFocused();
    await tab(page, "/up-next").press("Enter");
    await expect(ownLoading(page)).toHaveCount(0);
    await expect(tab(page, "/up-next")).toBeFocused();
    requests.release("/library");
    requests.release("/up-next");
  });

  await test.step("a failed read leaves it on the pressed tab", async () => {
    await page.clock.resume();
    await atRest(page, "/up-next");
    await forget(page, requests);
    await focused.press("Enter");
    await page.clock.runFor(400);
    await expectOwnLoading(page, "/library");
    const read = slowRead(userId, "/library");
    await requests.releaseOwn("/library");
    await read.fail();
    await expect(page.getByRole("heading", { name: "This did not load" })).toBeVisible();
    await expect(ownLoading(page)).toHaveCount(0);
    await expect(page.locator("[inert]")).toHaveCount(0);
    await expect(focused).toBeFocused();
  });
  await context.close();
});

test("a failed save's alert dismissed over it hands focus to the loading screen", async ({
  baseURL, browser,
}) => {
  const { page, context, requests, show } = await signedIn(browser, baseURL);
  await open(page, requests, "/up-next");
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"]
      ? route.abort()
      : route.fallback(),
  );
  await page.getByRole("button", { name: new RegExp(`^Mark ${show.titleName}`) }).click();
  const alert = page.getByRole("button", { name: "Dismiss", exact: true });
  await expect(alert).toBeVisible();

  await pressAndWait(page, "/library");
  await alert.press("Enter");
  await expect(alert).toHaveCount(0);
  // The screen underneath can't take it: it is `inert`.
  await expect(ownLoading(page).getByRole("main")).toBeFocused();
  await context.close();
});

test("it shows on Settings while the refresh after a saved name is unanswered", async ({
  baseURL, browser,
}) => {
  const { page, context, requests } = await signedIn(browser, baseURL);
  let refreshes = 0;
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/settings**", async (route) => {
    const headers = route.request().headers();
    if (route.request().method() !== "GET" || headers.rsc !== "1") return route.fallback();
    if (headers["next-router-prefetch"]) return route.fallback();
    refreshes += 1;
    await answered;
    await route.fallback().catch(() => {});
  });
  await open(page, requests, "/settings");

  await page.getByLabel("Display name").fill("Renamed Reader");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(() => refreshes).toBeGreaterThan(0);
  await pressAndWait(page, "/library");

  answer();
  requests.release("/library");
  await arrives(page, "/library");
  await context.close();
});

for (const engine of ["Chromium", "WebKit"] as const) {
  test(`${engine}: a tap on the bar while it is still sliding in goes there`, async ({ baseURL, browser }) => {
    test.skip(engine === "WebKit" && !existsSync(webkit.executablePath()), "WebKit is not installed");
    const own = engine === "WebKit" ? await webkit.launch() : browser;
    const { page, context, requests } = await signedIn(own, baseURL, { touch: true });
    await open(page, requests, "/up-next");
    const box = (await tab(page, "/coming-up").boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await tab(page, "/library").click();
    await selected(page, "/library");
    // The next change of screen is the loading screen's: its animations are paused as they start.
    await page.evaluate(() => {
      const start = document.startViewTransition;
      document.startViewTransition = function (this: Document, ...args: Parameters<typeof start>) {
        document.startViewTransition = start;
        const change = start.apply(this, args);
        void change.ready.then(() => {
          for (const one of document.getAnimations()) {
            if ((one.effect as KeyframeEffect).pseudoElement?.startsWith("::view-transition")) {
              one.pause();
            }
          }
          window.sliding = true;
        });
        return change;
      } as typeof start;
    });
    await page.clock.runFor(400);
    await page.waitForFunction(() => window.sliding);
    // Mid-slide the named bar can't be hit: the press falls through it.
    expect(
      await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest("nav") === null, at),
    ).toBe(true);

    await page.touchscreen.tap(at.x, at.y);
    await selected(page, "/coming-up");
    await expect(ownLoading(page)).toHaveCount(0);
    await page.clock.runFor(400);
    await expectOwnLoading(page, "/coming-up");
    requests.release("/coming-up");
    await arrives(page, "/coming-up");
    await context.close();
    if (own !== browser) await own.close();
  });
}

for (const size of [{ width: 390, height: 844 }, { width: 1280, height: 800 }, { width: 2000, height: 900 }]) {
  test(`at ${size.width} with reduced motion it covers the screen's own column, and the page lands in place`, async ({
    baseURL, browser,
  }) => {
    const { page, context, requests } = await signedIn(browser, baseURL, { size });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, requests, "/up-next");
    const column = () => heading(page, "/library").boundingBox();

    await pressAndWait(page, "/library");
    await changeOver(page);
    const drawn = await column();
    const covered = (await cover(page))!;
    const side = await page.locator("aside").boundingBox();
    expect(covered.x).toBeGreaterThanOrEqual(side ? side.x + side.width - 1 : 0);
    expect(covered.y).toBe(0);
    expect(covered.height).toBe(size.height);

    requests.release("/library");
    await arrives(page, "/library");
    expect(await column()).toEqual(drawn);
    await context.close();
  });
}

test.describe("a tab whose request and page load are both lost, in WebKit", () => {
  test.skip(!existsSync(webkit.executablePath()), "WebKit is not installed");

  /** Library pressed with no copy and nothing answering. The router gives up and loads the
   *  address as a page of its own, that fails too, and WebKit stays on the page. */
  async function pressedInVain(baseURL: string | undefined, { offline }: { offline: boolean }) {
    const own = await webkit.launch();
    const { page, context, requests } = await signedIn(own, baseURL);
    let lose = !offline;
    await page.route((url) => url.pathname === "/library", (route) =>
      lose && route.request().isNavigationRequest() ? route.abort() : route.fallback(),
    );
    await open(page, requests, "/up-next");
    const givenUp = failedLoad(page);
    if (offline) await context.setOffline(true);
    await pressAndWait(page, "/library");
    await page.clock.resume();
    if (!offline) requests.drop("/library");
    await givenUp;
    requests.release("/library");
    await expectOwnLoading(page, "/library");
    return { own, page, context, requests, loseLoads: (on: boolean) => (lose = on) };
  }
  const failedLoad = (page: Page) =>
    page.waitForEvent("requestfailed", (request) => request.isNavigationRequest());

  test("it opens by itself once the connection is back", async ({ baseURL }) => {
    const { own, page, context } = await pressedInVain(baseURL, { offline: true });
    await context.setOffline(false);
    await atRest(page, "/library");
    await expectNothingLeft(page);
    await own.close();
  });

  test("pressed again after the connection was away, it opens", async ({ baseURL }) => {
    const { own, page, context, loseLoads } = await pressedInVain(baseURL, { offline: true });
    // The load made as the connection comes back is lost too.
    loseLoads(true);
    const lostToo = failedLoad(page);
    await context.setOffline(false);
    await lostToo;
    await expectOwnLoading(page, "/library");
    loseLoads(false);
    await page.clock.fastForward(5_000);
    await tab(page, "/library").click();
    await atRest(page, "/library");
    await expectNothingLeft(page);
    await own.close();
  });

  test("pressed again where the browser never said it was offline, it opens", async ({ baseURL }) => {
    const { own, page, loseLoads } = await pressedInVain(baseURL, { offline: false });
    loseLoads(false);
    await page.clock.fastForward(5_000);
    await tab(page, "/library").click();
    await atRest(page, "/library");
    await expectNothingLeft(page);
    await own.close();
  });

  test("lost a second time on the same page, where the router loads nothing, it opens", async ({ baseURL }) => {
    const { own, page, requests, loseLoads } = await pressedInVain(baseURL, { offline: false });
    loseLoads(false);
    await page.evaluate(() => Object.assign(window, { before: true }));
    requests.release("/you");
    await tab(page, "/you").click();
    await atRest(page, "/you");
    await forget(page, requests);

    const loads: string[] = [];
    page.on("request", (request) => {
      if (request.isNavigationRequest()) loads.push(new URL(request.url()).pathname);
    });
    requests.drop("/library");
    const unanswered = page.waitForEvent("requestfailed", (request) =>
      new URL(request.url()).pathname === "/library",
    );
    await pressAndWait(page, "/library");
    await unanswered;
    // A press inside the 5 seconds does nothing, nor does the router load the page.
    await page.clock.runFor(4_000);
    await tab(page, "/library").click();
    await expectOwnLoading(page, "/library");
    expect(await page.evaluate(() => "before" in window)).toBe(true);
    expect(loads).toEqual([]);

    for (const href of TABS) requests.release(href);
    await page.clock.runFor(1_000);
    await tab(page, "/library").click();
    await page.clock.resume();
    await atRest(page, "/library");
    await expectNothingLeft(page);
    expect(loads).toEqual(["/library"]);
    await own.close();
  });
});

test("pressed late with no connection, a tab stays in the app, and opens once it is back", async ({
  baseURL, browser,
}) => {
  // In Chromium, which puts its own error page where the app was when a load fails.
  const { page, context, requests } = await signedIn(browser, baseURL);
  await open(page, requests, "/up-next");
  await page.evaluate(() => Object.assign(window, { before: true }));
  await pressAndWait(page, "/library");
  await context.setOffline(true);
  await page.clock.runFor(5_000);
  const loads: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) loads.push(request.url());
  });
  await tab(page, "/library").click();
  await expectOwnLoading(page, "/library");
  expect(await page.evaluate(() => "before" in window)).toBe(true);
  expect(loads).toEqual([]);

  await context.setOffline(false);
  await page.waitForFunction(() => !("before" in window));
  requests.release("/library");
  await arrives(page, "/library");
  await context.close();
});

test("pressed again while it is only slow, a tab is asked for once", async ({
  baseURL, browser,
}) => {
  const { page, context, requests } = await signedIn(browser, baseURL);
  await open(page, requests, "/up-next");
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.isNavigationRequest()) documents.push(request.url());
  });
  await tab(page, "/library").click();
  await selected(page, "/library");
  const asked = requests.held("/library");
  await tab(page, "/library").click();
  await page.clock.runFor(400);
  await expectOwnLoading(page, "/library");
  // Up to 4,900 ms after the first press: from 5 seconds a press loads the tab.
  await page.clock.runFor(4_500);
  await tab(page, "/library").click();
  await page.clock.runFor(60_000);
  await expectOwnLoading(page, "/library");
  expect(requests.held("/library")).toBe(asked);
  expect(documents).toEqual([]);
  requests.release("/library");
  await arrives(page, "/library");
  expect(documents).toEqual([]);
  await context.close();
});

/* Something open on the screen being left (#866): the loading screen waits for it to go. */

/** Notes, in `window.coveredOpen`, whether it is ever drawn while something is open. */
const watchForCovered = (page: Page) =>
  page.evaluate(() => {
    new MutationObserver(() => {
      if (
        document.querySelector("[data-own-loading]") &&
        document.querySelector("dialog[open], :popover-open, nav[data-open]")
      ) window.coveredOpen = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
const coveredOpen = (page: Page) => page.evaluate(() => window.coveredOpen ?? false);

/**
 * Keeps the browser's own `requestAnimationFrame`, which the page's clock takes over, so that
 * `painted` can wait for what the page has asked to draw.
 */
const keepFrames = (page: Page) =>
  page.addInitScript(() => {
    window.ownFrame = window.requestAnimationFrame.bind(window);
  });
async function painted(page: Page) {
  await page.evaluate(
    () => new Promise<void>((done) => window.ownFrame!(() => window.ownFrame!(() => done()))),
  );
  await changeOver(page);
}

/** A title page in WebKit, where `/coming-up` has been pressed and has not answered. */
async function leavingATitle(baseURL: string | undefined) {
  const own = await webkit.launch();
  const app = await signedIn(own, baseURL);
  await keepFrames(app.page);
  await open(app.page, app.requests, `/titles/${app.show.libraryEntryId}`);
  await watchForCovered(app.page);
  await tab(app.page, "/coming-up").click();
  await selected(app.page, "/coming-up");
  return { ...app, own };
}

const listButton = (page: Page) => page.getByRole("button", { name: /^List: add / });

for (const [what, opener, role] of [
  ["a dialog", listButton, "dialog"],
  ["the state menu", (page: Page) => page.locator('button[aria-haspopup="menu"]'), "menu"],
] as const) {
  test(`WebKit at 390: with ${what} open it waits, and is drawn once that is closed`, async ({ baseURL }) => {
    test.skip(!existsSync(webkit.executablePath()), "WebKit is not installed");
    const { page, own } = await leavingATitle(baseURL);
    await opener(page).press("Enter");
    await page.clock.runFor(400);
    await painted(page);
    await expect(ownLoading(page)).toHaveCount(0);
    await expect(page.getByRole(role)).toBeVisible();

    await page.keyboard.press("Escape");
    await expectOwnLoading(page, "/coming-up");
    await expect(tab(page, "/coming-up")).toBeFocused();
    expect(await coveredOpen(page)).toBe(false);
    await tab(page, "/search").click();
    await selected(page, "/search");
    await expect(ownLoading(page)).toHaveCount(0);
    await own.close();
  });
}

test("WebKit at 390: a page that takes an open dialog with it leaves the keyboard on its tab", async ({
  baseURL,
}) => {
  test.skip(!existsSync(webkit.executablePath()), "WebKit is not installed");
  const { page, requests, own } = await leavingATitle(baseURL);
  await listButton(page).press("Enter");
  await page.clock.runFor(400);
  await expect(page.getByRole("dialog")).toBeVisible();

  requests.release("/coming-up");
  await arrives(page, "/coming-up");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(tab(page, "/coming-up")).toBeFocused();
  await own.close();
});

const WATCHING = "/library?view=show&section=watching";

test("Chromium at 390: a hold that lands after it is drawn selects nothing", async ({
  baseURL, browser,
}) => {
  const { page, context, requests } = await signedIn(browser, baseURL, { touch: true });
  await open(page, requests, WATCHING, "/up-next");
  const box = (await page.getByRole("button", { name: /River House/ }).boundingBox())!;
  const finger = await context.newCDPSession(page);
  await tab(page, "/coming-up").click();
  await finger.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }],
  });
  await page.clock.runFor(400);
  await expectOwnLoading(page, "/coming-up");
  // The hold is still running under it, and then its time is up.
  await expect(page.locator("[data-holding]")).toHaveCount(1);
  await page.clock.runFor(200);
  await expect(page.locator("[data-holding]")).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-selecting");
  await expectOwnLoading(page, "/coming-up");
  await context.close();
});

test("Chromium at 1280: over a selection in Library it waits for Done", async ({ baseURL, browser }) => {
  const size = { width: 1280, height: 800 };
  const { page, context, requests } = await signedIn(browser, baseURL, { size });
  await keepFrames(page);
  await open(page, requests, WATCHING, "/up-next");
  await watchForCovered(page);
  await page.getByRole("button", { name: /River House/ }).hover();
  await page.mouse.down();
  await page.clock.runFor(500);
  await page.mouse.up();
  const done = page.getByRole("button", { name: "Done", exact: true });
  await expect(done).toBeVisible();

  await tab(page, "/coming-up").click();
  await selected(page, "/coming-up");
  await page.clock.runFor(400);
  await painted(page);
  await expect(ownLoading(page)).toHaveCount(0);
  await expect(done).toBeVisible();
  await done.click();
  await expectOwnLoading(page, "/coming-up");
  await expect(tab(page, "/coming-up")).toBeFocused();
  expect(await coveredOpen(page)).toBe(false);
  await context.close();
});

declare global {
  interface Window {
    coveredOpen?: boolean;
    ownFrame?: typeof requestAnimationFrame;
    screensDrawn?: number;
    screenCounter?: MutationObserver;
    wheeled?: boolean;
    sliding?: boolean;
  }
}
