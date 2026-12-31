import { randomInt } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { expect, webkit, type BrowserContextOptions, type Page, type Request, type Route } from "@playwright/test";

import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { test } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";
import { recordTransitions, transitions } from "./support/view-transition";
import { NOWHERE, standInForPictures, standInForWhereToWatch } from "./support/where-to-watch";

const PHONE = { width: 390, height: 844 };
const SHEET = process.env.TAB_MOVES_SHEET;

async function capture(page: Page, name: string) {
  if (!SHEET) return;
  mkdirSync(SHEET, { recursive: true });
  await page.screenshot({ path: path.join(SHEET, `${name}.png`) });
}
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
const TABS = Object.keys(HEADINGS) as Tab[];
const READY_ORDER: readonly Tab[] = ["/up-next", "/library", "/coming-up", "/search", "/you"];

const pageRequest = (request: Request) =>
  request.method() === "GET" && (request.headers().rsc === "1" || request.isNavigationRequest());

async function selected(page: Page, href: Tab) {
  await expect(bar(page).locator('[aria-current="page"]')).toHaveCount(1);
  await expect(tab(page, href)).toHaveAttribute("aria-current", "page");
  await expect(bar(page).locator("a:has(.text-accent)")).toHaveCount(1);
  await expect(tab(page, href).locator(".text-accent")).toBeVisible();
}

async function atRest(page: Page, href: Tab) {
  await expect(page).toHaveURL(address(href));
  await expect(heading(page, href)).toBeVisible();
  await expect(reading(page)).toHaveCount(0);
  await page.waitForFunction(() => {
    const screen = document as {
      activeViewTransition?: ViewTransition | null;
      __reactViewTransition?: ViewTransition | null;
    };
    return screen.activeViewTransition == null && screen.__reactViewTransition == null;
  });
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
      storageState: toStorageState(session) as BrowserContextOptions["storageState"],
      viewport: PHONE,
    });

    const page = await context.newPage();
    await standInForPictures(page);
    await standInForWhereToWatch(page, () => NOWHERE);

    const readTabs = ["/library", "/coming-up", "/you"] as const;
    const lateTab = draw(readTabs);
    const failedTab = draw(readTabs.filter((href) => href !== lateTab));
    const failedRead = slowRead(session.userId, failedTab);
    // Withhold the router's answer too, so its loading screen cannot have moved the bar.
    let letRequestThrough!: () => void;
    const wait = new Promise<void>((resolve) => { letRequestThrough = resolve; });
    let asked = 0;
    let answered = 0;
    await page.route((url) => url.pathname === lateTab, async (route) => {
      if (route.request().headers().rsc !== "1") return route.fallback();
      asked += 1;
      await wait;
      const response = await route.fetch();
      await route.fulfill({ response });
      if (response.ok()) answered += 1;
    });

    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await atRest(page, "/up-next");

    await test.step(`${lateTab} twice, then Search before its answer`, async () => {
      await tab(page, lateTab).click();
      await expect.poll(() => asked).toBeGreaterThan(0);
      await expect(heading(page, "/up-next")).toBeVisible();
      await selected(page, lateTab);
      await tab(page, lateTab).click();
      await tab(page, "/search").click();
      await atRest(page, "/search");
      letRequestThrough();
      await expect.poll(() => answered, { timeout: 20_000 }).toBeGreaterThan(0);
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
    for (let index = 0; index < 6; index++) {
      const next = draw(TABS);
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
    await context.close();
  });
}

declare global {
  interface Window {
    tabPress?: { target: string; start: number; arrival: number | null; loading: boolean };
    sentLoading?: boolean;
  }
}

/** Measures the click-to-content interval in the page and catches short-lived loading screens. */
async function watchPresses(page: Page) {
  await page.evaluate(() => {
    document.addEventListener("click", (event) => {
      const link = (event.target as Element).closest<HTMLAnchorElement>('nav[aria-label="Primary"] a');
      if (link) {
        window.tabPress = {
          target: link.pathname, start: performance.now(), arrival: null, loading: false,
        };
      }
    }, true);
    new MutationObserver(() => {
      const press = window.tabPress;
      if (!press || press.arrival !== null || location.pathname !== press.target) return;
      const main = Array.from(document.querySelectorAll("main")).find((node) => !node.closest("[hidden]"));
      if (!main) return;
      if (main.querySelector(".route-pending-hold")) press.loading = true;
      else press.arrival = performance.now() - press.start;
    }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  });
}

for (const { engine, size } of [
  { engine: "Chromium", size: PHONE },
  { engine: "WebKit", size: PHONE },
  { engine: "Chromium", size: { width: 1280, height: 800 } },
] as const) {
  test(`${engine} at ${size.width}: the five ready tabs draw no loading screen and make no page request`, async ({
    baseURL, browser,
  }) => {
    test.skip(engine === "WebKit" && !existsSync(webkit.executablePath()), "WebKit is not installed");
    test.setTimeout(120_000);
    const session = await seedFixtureSession();
    await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
    const own = engine === "WebKit" ? await webkit.launch() : browser;
    const context = await own.newContext({
      baseURL, viewport: size,
      storageState: toStorageState(session) as BrowserContextOptions["storageState"],
    });
    const page = await context.newPage();
    try {
      await standInForPictures(page);
      await standInForWhereToWatch(page, () => NOWHERE);
      const warming = new Map<string, string>();
      const fetched: string[] = [];
      await page.route("**/*", (route) => {
        const request = route.request();
        if (pageRequest(request) && !request.headers()["next-router-prefetch"]) {
          const href = new URL(request.url()).pathname;
          fetched.push(href);
          if (request.headers().rsc === "1" && !warming.has(href)) warming.set(href, request.url());
        }
        return route.fallback();
      });

      await page.goto("/settings", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
      await expect.poll(async () => {
        const completed = await page.evaluate(() =>
          performance.getEntriesByType("resource").map((entry) => entry.name),
        );
        return TABS.filter((href) => !completed.includes(warming.get(href) ?? ""));
      }, { timeout: 25_000 }).toEqual([]);
      await watchPresses(page);

      const elapsed: number[] = [];
      for (let pass = 0; pass < 5; pass++) {
        for (const href of READY_ORDER) {
          const before = fetched.length;
          const screenshot = pass === 0 && href === "/library" && engine === "Chromium";
          const frame = size.width === PHONE.width ? "ready" : "ready-desktop";
          if (screenshot) await capture(page, `${frame}-1-before`);
          await tab(page, href).click();
          await atRest(page, href);
          if (screenshot) await capture(page, `${frame}-2-library`);
          const measurement = await page.evaluate(() => window.tabPress);
          expect(measurement).toMatchObject({ target: href, arrival: expect.any(Number), loading: false });
          expect(fetched.slice(before).filter((path) => path === href)).toEqual([]);
          elapsed.push(measurement!.arrival!);
        }
      }
      elapsed.sort((a, b) => a - b);
      console.log(`${engine} ${size.width}px: ${elapsed.length} presses, median ${Math.round(elapsed[12])} ms, max ${Math.round(elapsed.at(-1)!)} ms`);
    } finally {
      await context.close();
      if (own !== browser) await own.close();
    }
  });
}

test("You shows an answered mark even when an older fetch ahead lands later", async ({
  page, context,
}) => {
  test.setTimeout(90_000);
  const session = await seedFixtureSession();
  const show = await seedShowWithSeason(session.userId, {
    episodes: 4, watched: [1], name: "River House",
  });
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);

  let oldCopy: { route: Route; response: Awaited<ReturnType<Route["fetch"]>> } | undefined;
  let capturing = true;
  await page.route((url) => url.pathname === "/you", async (route) => {
    const headers = route.request().headers();
    if (!capturing || headers.rsc !== "1" || headers["next-router-prefetch"]) {
      await route.fallback();
      return;
    }
    capturing = false;
    const response = await route.fetch();
    await response.body();
    oldCopy = { route, response };
  });

  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await atRest(page, "/up-next");
  await expect.poll(() => oldCopy?.response.ok(), { timeout: 20_000 }).toBe(true);
  const saved = page.waitForResponse((response) =>
    response.request().method() === "POST" &&
    !!response.request().headers()["next-action"] &&
    !!response.request().postData()?.includes(show.libraryEntryId),
  );
  await page.getByRole("button", { name: /^Mark River House, Season 1, Episode 2/ }).click();
  expect((await saved).ok()).toBe(true);
  await expect(page.getByRole("button", { name: /^Mark River House, Season 1, Episode 3/ })).toBeVisible();
  await oldCopy!.route.fulfill({ response: oldCopy!.response });

  await tab(page, "/you").click();
  await atRest(page, "/you");
  const episodes = page.getByRole("main").locator("dt", { hasText: "Episodes watched" }).locator("+ dd .sr-only");
  const onPress = await episodes.innerText();
  await page.reload({ waitUntil: "domcontentloaded" });
  await atRest(page, "/you");
  await expect(episodes).toHaveText("2");
  expect(onPress).toBe("2");
});

test("a server-side wait draws the tab's blocks, then the page", async ({
  page, context, slowRead,
}) => {
  const session = await seedFixtureSession();
  await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);

  const read = slowRead(session.userId, "/library");
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await atRest(page, "/up-next");
  await read.reached();
  await capture(page, "slow-1-before");

  await tab(page, "/library").click();
  await expect(reading(page)).toHaveCSS("opacity", "1");
  await expect(reading(page).locator(".pending-bar").first()).toBeVisible();
  await expect(page.getByRole("main").getByText("River House", { exact: true })).toHaveCount(0);
  await selected(page, "/library");
  await capture(page, "slow-2-reading");

  await read.release();
  await atRest(page, "/library");
  await expect(page.getByRole("main").getByText("River House", { exact: true }).first()).toBeVisible();
  await capture(page, "slow-3-library");
});

test("a page that answers inside the wait is drawn without it, and with no loading screen", async ({
  page, context, slowRead,
}) => {
  const session = await seedFixtureSession();
  await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);
  // Says when the server's loading screen for Library has reached the browser.
  await page.addInitScript(() => {
    const own = window.fetch;
    window.fetch = async (input, init) => {
      const response = await own(input, init);
      const asked = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (asked.pathname === "/library" && response.body) {
        const reader = response.clone().body!.getReader();
        void (async () => {
          const decoder = new TextDecoder();
          let text = "";
          for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
            text += decoder.decode(chunk.value, { stream: true });
            if (text.includes('"tab":"/library"')) window.sentLoading = true;
          }
        })();
      }
      return response;
    };
  });

  const read = slowRead(session.userId, "/library");
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await atRest(page, "/up-next");
  await read.reached();
  await expect.poll(() => page.evaluate(() => window.sentLoading)).toBe(true);
  await watchPresses(page);
  // The page's clock stands still from here, so the wait never ends.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1_000);

  await tab(page, "/library").click();
  await selected(page, "/library");
  await expect(heading(page, "/up-next")).toBeVisible();
  await expect(reading(page)).toHaveCount(0);

  await read.release();
  await expect(page.getByRole("main").getByText("River House", { exact: true }).first()).toBeVisible();
  await expect(heading(page, "/library")).toBeVisible();
  expect(await page.evaluate(() => window.tabPress?.loading)).toBe(false);
  await page.clock.resume();
  await atRest(page, "/library");
});

test("pressing an arriving Tonight again keeps Library's scroll until Tonight is drawn", async ({
  page, context, slowRead,
}) => {
  const session = await seedFixtureSession();
  for (let title = 1; title <= 20; title++) {
    await seedShowWithSeason(session.userId, {
      episodes: 3, watched: [1], name: `River House ${title}`,
    });
  }
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);

  const read = slowRead(session.userId, "/up-next");
  let calls = 0;
  page.on("request", (request) => {
    const headers = request.headers();
    if (pageRequest(request) && !headers["next-router-prefetch"] &&
        new URL(request.url()).pathname === "/up-next") calls += 1;
  });
  await page.goto("/library?view=show&section=watching", { waitUntil: "domcontentloaded" });
  const watching = page.getByRole("heading", { name: "Watching", level: 1, exact: true });
  await expect(watching).toBeVisible();
  await selected(page, "/library");
  await read.reached();
  await page.evaluate(() => window.scrollTo(0, 260));
  const scroll = () => page.evaluate(() => window.scrollY);
  await expect.poll(scroll).toBe(260);
  // Freeze the router's wait while both presses happen.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1_000);

  await tab(page, "/up-next").click();
  await selected(page, "/up-next");
  await expect(watching).toBeVisible();
  await expect.poll(() => calls).toBeGreaterThan(0);
  const asked = calls;
  await tab(page, "/up-next").click();
  expect(await scroll()).toBe(260);
  await expect(watching).toBeVisible();
  expect(calls).toBe(asked);

  await read.release();
  await page.clock.resume();
  await atRest(page, "/up-next");
  await page.evaluate(() => window.scrollTo(0, 260));
  await expect.poll(scroll).toBe(260);
  await tab(page, "/up-next").press("Enter");
  await expect.poll(scroll).toBe(0);
  await atRest(page, "/up-next");
});

test("two opposite presses take the last tab and fade in the same change", async ({
  page, context, slowRead,
}) => {
  const session = await seedFixtureSession();
  await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);
  await recordTransitions(page);
  let releaseLibrary!: () => void;
  const library = new Promise<void>((resolve) => { releaseLibrary = resolve; });
  let libraryAsked = false;
  await page.route((url) => url.pathname === "/library", async (route) => {
    if (route.request().headers().rsc === "1") {
      libraryAsked = true;
      await library;
    }
    await route.fallback();
  });
  const tonight = slowRead(session.userId, "/up-next");

  await page.goto("/coming-up", { waitUntil: "domcontentloaded" });
  await atRest(page, "/coming-up");
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1_000);
  const before = (await transitions(page)).length;

  await tab(page, "/library").click();
  await expect.poll(() => libraryAsked).toBe(true);
  await selected(page, "/library");
  await expect(heading(page, "/coming-up")).toBeVisible();
  await capture(page, "quick-1-library-selected");
  await tab(page, "/up-next").click();
  await selected(page, "/up-next");
  await expect(heading(page, "/coming-up")).toBeVisible();
  await capture(page, "quick-2-tonight-selected");

  await tonight.reached();
  await page.clock.resume();
  await expect(heading(page, "/up-next")).toBeVisible();
  await expect(reading(page)).toHaveCSS("opacity", "1");
  await expect.poll(async () => (await transitions(page)).length).toBeGreaterThan(before);
  const change = (await transitions(page))[before].join();
  expect(change).toContain("nav-fade");
  expect(change).not.toContain("slide-");

  releaseLibrary();
  await expect(heading(page, "/up-next")).toBeVisible();
  await tonight.release();
  await atRest(page, "/up-next");
  await capture(page, "quick-3-tonight");
});

test("the server's first opening and reload each show Library reading", async ({
  baseURL, browser, slowRead,
}) => {
  const session = await seedFixtureSession();
  await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
  const context = await browser.newContext({
    baseURL, javaScriptEnabled: false,
    storageState: toStorageState(session) as BrowserContextOptions["storageState"],
  });
  const page = await context.newPage();
  await standInForPictures(page);
  for (const reload of [false, true]) {
    const read = slowRead(session.userId, "/library");
    if (reload) await page.reload({ waitUntil: "commit" });
    else await page.goto("/library", { waitUntil: "commit" });
    await read.reached();
    await expect(heading(page, "/library")).toBeVisible();
    await expect(reading(page)).toBeVisible();
    await expect(reading(page).locator(".pending-bar").first()).toBeVisible();
    await read.release();
    // React streams the remainder with a script. The following load has a fresh response.
    await page.waitForLoadState("domcontentloaded");
  }
  await context.close();
});

test("Undo, Stop watching, adding a title and making a list are on the next tab", async ({
  page, context,
}) => {
  test.setTimeout(120_000);
  const session = await seedFixtureSession();
  const show = await seedShowWithSeason(session.userId, {
    episodes: 3, watched: [1], name: "River House", tmdbId: randomInt(1_900_000_000, 1_990_000_000),
  });
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);
  const episodes = page.getByRole("main").locator("dt", { hasText: "Episodes watched" }).locator("+ dd .sr-only");

  await test.step("Undo is reflected in You's count", async () => {
    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await atRest(page, "/up-next");
    await page.getByRole("button", { name: /^Mark River House, Season 1, Episode 2/ }).click();
    await expect(page.getByRole("button", { name: /^Mark River House, Season 1, Episode 3/ })).toBeVisible();
    await page.locator("[data-undo-bar]").getByText("Undo", { exact: true }).click();
    await expect(page.getByRole("button", { name: /^Mark River House, Season 1, Episode 2/ })).toBeVisible();
    await tab(page, "/you").click();
    await atRest(page, "/you");
    await expect(episodes).toHaveText("1");
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(episodes).toHaveText("1");
  });

  await test.step("a new list is on Library", async () => {
    await page.goto(`/titles/${show.libraryEntryId}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /^List: add / }).click();
    const picker = page.getByRole("dialog");
    await picker.getByRole("textbox", { name: "List name" }).fill("For the weekend");
    await picker.getByRole("button", { name: "New list", exact: true }).click();
    await expect(picker.getByRole("button", { name: "For the weekend, added" })).toBeVisible();
    await page.keyboard.press("Escape");
    await tab(page, "/library").click();
    await atRest(page, "/library");
    await page.getByRole("button", { name: "Lists", exact: true }).click();
    const list = page.getByRole("link", { name: /For the weekend/ });
    await expect(list).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(list).toBeVisible();
  });

  await test.step("a stopped show leaves Tonight", async () => {
    await page.goto(`/titles/${show.libraryEntryId}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "Watching", exact: true }).click();
    await page.getByRole("menuitem", { name: "Stop watching" }).click();
    await expect(page.getByRole("button", { name: "Dropped", exact: true })).toBeVisible();
    await tab(page, "/up-next").click();
    await atRest(page, "/up-next");
    const empty = page.getByRole("heading", { name: "Nothing queued for tonight" });
    await expect(empty).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(empty).toBeVisible();
  });

  await test.step("an added film appears on Tonight", async () => {
    const id = randomInt(1_900_000_000, 1_990_000_000);
    const name = `Stand-in film ${id}`;
    await page.goto(`/catalogue/film/${id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: `Add ${name} to your library`, exact: true }).click();
    await expect(page).toHaveURL(/\/titles\//);
    await tab(page, "/up-next").click();
    await atRest(page, "/up-next");
    const pick = page.locator("[data-featured]").getByRole("link", { name });
    await expect(pick).toBeVisible();
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(pick).toBeVisible();
  });
});

test("Tonight can take back a press on Library while that read is held", async ({
  page, context, slowRead,
}) => {
  const session = await seedFixtureSession();
  await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);
  const library = slowRead(session.userId, "/library");

  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await atRest(page, "/up-next");
  await library.reached();
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 1_000);

  await tab(page, "/library").click();
  await selected(page, "/library");
  await expect(heading(page, "/up-next")).toBeVisible();
  await tab(page, "/up-next").click();
  await selected(page, "/up-next");
  await page.clock.resume();
  await library.release();
  await atRest(page, "/up-next");
});

test("a failed fetch ahead is shown on the tab until Try again", async ({
  page, context, slowRead,
}) => {
  const session = await seedFixtureSession();
  await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
  await context.addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize(PHONE);
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);

  const library = slowRead(session.userId, "/library");
  const warming = page.waitForRequest((request) =>
    new URL(request.url()).pathname === "/library" &&
    request.headers().rsc === "1" && !request.headers()["next-router-prefetch"],
  );
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await atRest(page, "/up-next");
  await library.reached();
  const prefetched = await warming;
  await library.fail();
  await page.waitForFunction((url) =>
    performance.getEntriesByName(url, "resource").length > 0,
    prefetched.url(),
  );

  await tab(page, "/library").click();
  await expect(heading(page, "/library")).toBeVisible();
  await expect(page.getByRole("heading", { name: "This did not load" })).toBeVisible();
  await selected(page, "/library");
  await page.getByRole("button", { name: "Try again" }).click();
  await atRest(page, "/library");
  await expect(page.getByRole("heading", { name: "This did not load" })).toHaveCount(0);
  await expect(page.getByRole("main").getByText("River House", { exact: true }).first()).toBeVisible();
});

test.describe("on a phone in Toronto", () => {
  test.use({ timezoneId: "America/Toronto" });

  test("a ready copy of Tonight picks up what was put away until 05:00", async ({
    page, context,
  }) => {
    const session = await seedFixtureSession();
    await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
    await context.addCookies(toStorageState(session).cookies as never);
    await page.setViewportSize(PHONE);
    await standInForPictures(page);
    await standInForWhereToWatch(page, () => NOWHERE);
    const morning = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 15, 10));
    await page.clock.setFixedTime(new Date(+morning - 60_000));

    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await atRest(page, "/up-next");
    const pick = page.locator("[data-featured]").getByRole("link", { name: /River House/ });
    await expect(pick).toBeVisible();
    await page.getByRole("button", { name: "Not tonight", exact: true }).click();
    await expect(page.getByRole("heading", { name: "That's everything for tonight" })).toBeVisible();

    let tonightReads = 0;
    let delivered = false;
    await page.route((url) => url.pathname === "/up-next", async (route) => {
      const headers = route.request().headers();
      if (headers.rsc !== "1" || headers["next-router-prefetch"]) return route.fallback();
      tonightReads += 1;
      const response = await route.fetch();
      await response.body();
      await route.fulfill({ response });
      delivered = response.ok();
    });
    // A fresh document fetches Tonight ahead while the title is still put away.
    await page.goto("/library", { waitUntil: "domcontentloaded" });
    await atRest(page, "/library");
    await expect.poll(() => delivered, { timeout: 20_000 }).toBe(true);
    const before = tonightReads;

    await page.clock.setFixedTime(morning);
    await tab(page, "/up-next").click();
    await atRest(page, "/up-next");
    await expect(pick).toBeVisible();
    expect(tonightReads).toBe(before);
  });
});
