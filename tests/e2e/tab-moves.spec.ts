import { randomInt } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import { expect, webkit, type BrowserContextOptions, type Page, type Request, type Route } from "@playwright/test";

import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { test } from "./support/slow-read";
import { toStorageState } from "./support/storage-state";
import {
  TABS,
  address,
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
import { recordTransitions, transitions } from "./support/view-transition";
import { NOWHERE, standInForPictures, standInForWhereToWatch } from "./support/where-to-watch";

const PHONE = { width: 390, height: 844 };
const SHEET = process.env.TAB_MOVES_SHEET;

async function capture(page: Page, name: string) {
  if (!SHEET) return;
  mkdirSync(SHEET, { recursive: true });
  await page.screenshot({ path: path.join(SHEET, `${name}.png`) });
}
const READY_ORDER: readonly Tab[] = ["/up-next", "/library", "/coming-up", "/search", "/you"];

const pageRequest = (request: Request) =>
  request.method() === "GET" && (request.headers().rsc === "1" || request.isNavigationRequest());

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
      // Nothing comes from the server, so the app draws the tab's loading screen.
      await expectOwnLoading(page, lateTab);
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

/**
 * The same presses where a tab isn't ready (#836). Each round starts six minutes on, so no
 * tab has a copy, and ends at rest: the last press wins, the app's own loading screen is gone,
 * and nothing is `inert` or hidden. The page's clock is stopped while a round is under way, so
 * the 400 ms are the test's to run.
 */
const ORDERS = [
  "answered before it is drawn",
  "answered as it is drawn",
  "answered while it slides in",
  "another tab",
  "the tab the reader is on",
  "the browser's Back",
  "a save answered",
  "the router's loading screen",
] as const;

function shuffled<T>(choices: readonly T[], draw: ReturnType<typeof drawFrom>): T[] {
  const left = [...choices];
  const out: T[] = [];
  while (left.length > 0) out.push(...left.splice(left.indexOf(draw(left)), 1));
  return out;
}

/** Waits for the answer to the next full request for `href`, to its last byte. */
function answerTo(page: Page, href: Tab) {
  return page
    .waitForResponse((response) =>
      new URL(response.url()).pathname === href && response.request().headers().rsc === "1",
    )
    .then((response) => response.finished());
}

/** Keeps every change of screen's animations paused until `window.letChange` is called. */
async function pauseChanges(page: Page) {
  await page.evaluate(() => {
    const own = document.startViewTransition;
    document.startViewTransition = function (this: Document, ...args: Parameters<typeof own>) {
      document.startViewTransition = own;
      const change = own.apply(this, args);
      void change.ready.then(() => {
        const paused = document.getAnimations().filter((one) =>
          (one.effect as KeyframeEffect).pseudoElement?.startsWith("::view-transition"),
        );
        for (const one of paused) one.pause();
        window.letChange = () => {
          for (const one of paused) one.finish();
        };
      });
      return change;
    } as typeof own;
  });
}

for (const seed of [835, 4202, 59813]) {
  test(`random presses on tabs that aren't ready (seed ${seed})`, async ({
    baseURL, browser, slowRead,
  }) => {
    test.setTimeout(180_000);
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
    await page.addInitScript(() => {
      // Says which tabs' loading screens the server has sent.
      window.sentTabs = [];
      const own = window.fetch;
      window.fetch = async (input, init) => {
        const response = await own(input, init);
        if (window.answers && new URL(response.url).pathname === window.answers.to) {
          const { here, let: go } = window.answers;
          await response.clone().arrayBuffer();
          here();
          await go;
        }
        if (response.body) {
          const reader = response.clone().body!.getReader();
          void (async () => {
            const decoder = new TextDecoder();
            let text = "";
            for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
              text += decoder.decode(chunk.value, { stream: true });
              for (const found of text.matchAll(/"tab":"(\/[a-z-]+)"/g)) {
                window.sentTabs!.push(found[1]!);
              }
              text = text.slice(-40);
            }
          })().catch(() => {});
        }
        return response;
      };
    });
    const requests = await holdTabs(page);

    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await atRest(page, "/up-next");
    await page.clock.install();

    let current: Tab = "/up-next";
    let marked = false;

    const press = (href: Tab) => tab(page, href).click();
    const others = (...not: Tab[]) => TABS.filter((href) => !not.includes(href));
    /** A move to `href`, answered at once. */
    async function go(href: Tab) {
      requests.release(href);
      await press(href);
      await page.clock.resume();
      await atRest(page, href);
      current = href;
    }
    /** A press on a tab nothing comes back for: the app draws its loading screen. */
    async function pressAndWait(href: Tab) {
      await press(href);
      await selected(page, href);
      await expect.poll(() => requests.held(href)).toBeGreaterThan(0);
      await page.clock.runFor(399);
      await expect(ownLoading(page)).toHaveCount(0);
      await page.clock.runFor(1);
      await expectOwnLoading(page, href);
      await expect(page.locator("[inert]")).toHaveCount(1);
    }
    async function ends(href: Tab) {
      await page.clock.resume();
      await atRest(page, href);
      await expectNothingLeft(page);
      current = href;
    }

    for (const order of shuffled(ORDERS, draw)) {
      await test.step(order, async () => {
        if (order === "a save answered" && current !== "/up-next") await go("/up-next");
        if (order === "the browser's Back") {
          // Somewhere for Back to go that isn't where the reader is.
          await forget(page, requests);
          await go(draw(others(current)));
        }
        await forget(page, requests);

        const target = draw(order === "the router's loading screen"
          // Search reads nothing of its own before it draws, so its read can't be held.
          ? (["/library", "/coming-up", "/you"] as const).filter((href) => href !== current)
          : others(current));

        if (order === "answered before it is drawn") {
          await press(target);
          await expect.poll(() => requests.held(target)).toBeGreaterThan(0);
          await page.clock.runFor(299);
          await watchForOwn(page);
          requests.release(target);
          await expect(heading(page, target)).toBeVisible();
          await page.clock.runFor(200);
          expect(await page.evaluate(() => window.drewOwn)).toBe(false);
          await ends(target);
        } else if (order === "answered as it is drawn") {
          await press(target);
          await expect.poll(() => requests.held(target)).toBeGreaterThan(0);
          // The whole answer is in the page, and is handed over at the 400 ms themselves.
          await page.evaluate((to) => {
            const answers = { to } as NonNullable<Window["answers"]>;
            answers.arrived = new Promise((resolve) => (answers.here = resolve));
            answers.let = new Promise((resolve) => (answers.go = resolve));
            window.answers = answers;
          }, target);
          requests.release(target);
          await page.evaluate(() => window.answers!.arrived);
          await page.clock.runFor(399);
          await expect(heading(page, current)).toBeVisible();
          await page.evaluate(() => {
            setTimeout(window.answers!.go, 1);
            window.answers = undefined;
          });
          await page.clock.runFor(1);
          await ends(target);
        } else if (order === "answered while it slides in") {
          await pauseChanges(page);
          await pressAndWait(target);
          await page.waitForFunction(() => window.letChange !== undefined);
          const answer = answerTo(page, target);
          requests.release(target);
          await answer;
          // The page waits for the slide to end.
          await expectOwnLoading(page, target);
          await page.evaluate(() => {
            window.letChange!();
            window.letChange = undefined;
          });
          await ends(target);
        } else if (order === "another tab") {
          await pressAndWait(target);
          const next = draw(others(current, target));
          await press(next);
          // The first move is over, and the clock hasn't moved for the second to draw.
          await expect(ownLoading(page)).toHaveCount(0);
          await selected(page, next);
          await expect.poll(() => requests.held(next)).toBeGreaterThan(0);
          await page.clock.runFor(400);
          await expectOwnLoading(page, next);
          requests.release(target);
          await expectOwnLoading(page, next);
          requests.release(next);
          await ends(next);
        } else if (order === "the tab the reader is on") {
          await pressAndWait(target);
          await press(current);
          await expect(ownLoading(page)).toHaveCount(0);
          await expect(heading(page, current)).toBeVisible();
          await selected(page, current);
          await page.clock.runFor(2_000);
          await expect(ownLoading(page)).toHaveCount(0);
          requests.release(target);
          requests.release(current);
          await ends(current);
        } else if (order === "the browser's Back") {
          const left = current;
          await pressAndWait(target);
          await page.goBack();
          await expect(ownLoading(page)).toHaveCount(0);
          await expect(page).not.toHaveURL(address(left));
          const back = TABS.find((href) => page.url().endsWith(href))!;
          expect(back).toBeDefined();
          requests.release(target);
          await page.clock.runFor(2_000);
          await ends(back);
        } else if (order === "a save answered") {
          let held: Route | undefined;
          await page.route("**/*", (route) => {
            if (held === undefined && route.request().method() === "POST" &&
                route.request().headers()["next-action"] &&
                route.request().postData()?.includes(show.libraryEntryId)) {
              held = route;
              return;
            }
            return route.fallback();
          });
          await page.getByRole("button", { name: `Mark ${show.titleName}, Season 1, Episode 2 — Fixture Episode 2, watched` }).click();
          await expect.poll(() => held).toBeDefined();
          await pressAndWait(target);
          const answer = page.waitForResponse((response) => response.request() === held!.request());
          await held!.continue();
          await (await answer).finished();
          await expectOwnLoading(page, target);
          requests.release(target);
          requests.release("/up-next");
          await ends(target);
          marked = true;
        } else {
          // The fetch ahead brings the router the loading screen, and its read is held.
          await page.clock.resume();
          for (const href of TABS) requests.release(href);
          const read = slowRead(session.userId, target);
          await page.reload({ waitUntil: "domcontentloaded" });
          await read.reached();
          await expect.poll(() => page.evaluate(() => window.sentTabs)).toContain(target);
          await changeOver(page);
          await stopClock(page);
          await watchForOwn(page);
          await press(target);
          await page.clock.runFor(300);
          await expect(reading(page)).toHaveCount(1);
          await page.clock.runFor(1_000);
          await expect(reading(page)).toHaveCount(1);
          expect(await page.evaluate(() => window.drewOwn)).toBe(false);
          await read.release();
          await ends(target);
        }
      });
    }

    if (marked) {
      await forget(page, requests);
      await go(current === "/up-next" ? "/search" : current);
      await forget(page, requests);
      await go("/up-next");
      await expect(page.getByRole("button", {
        name: `Mark ${show.titleName}, Season 1, Episode 3 — Fixture Episode 3, watched`,
      })).toBeVisible();
    }
    await context.close();
  });
}

/** Notes, in `window.drewOwn`, whether the app's own loading screen is ever drawn from here. */
async function watchForOwn(page: Page) {
  await page.evaluate(() => {
    window.drewOwn = false;
    new MutationObserver(() => {
      if (document.querySelector("[data-own-loading]")) window.drewOwn = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
}

declare global {
  interface Window {
    sentTabs?: string[];
    drewOwn?: boolean;
    letChange?: () => void;
    barPresses?: string[];
    /** Holds each whole answer to requests for `to` in the page, until `go`. */
    answers?: {
      to: string;
      arrived: Promise<void>;
      here: () => void;
      let: Promise<void>;
      go: () => void;
    };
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

/** Every change of screen stays where it is while the returned style is there. By the
 *  stylesheet, because `document.getAnimations()` crashes WebKit (#813). */
const holdChanges = (page: Page) =>
  page.addStyleTag({
    content: `::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) {
      animation-play-state: paused !important;
    }`,
  });
const letChanges = (style: Awaited<ReturnType<typeof holdChanges>>) =>
  style.evaluate((element) => (element as Element).remove());

/** A change of screen is running, and the bar can't be hit. */
const midChange = (page: Page) =>
  page.waitForFunction(() => {
    const bar = document.querySelector("nav.phone-tab-bar")!;
    const { left, top } = bar.getBoundingClientRect();
    return document.elementFromPoint(left + 40, top + 25)?.closest("nav") == null;
  });

/** A finger or the mouse where the tab is drawn, without waiting for it to be pressable. */
async function pressAt(page: Page, href: Tab, by: "finger" | "mouse") {
  const box = (await tab(page, href).boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await (by === "finger" ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
}

for (const engine of ["Chromium", "WebKit"] as const) {
  test(`${engine}: a tap on a ready tab while another slides in goes there, once`, async ({
    baseURL, browser,
  }) => {
    test.skip(engine === "WebKit" && !existsSync(webkit.executablePath()), "WebKit is not installed");
    const session = await seedFixtureSession();
    await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
    const own = engine === "WebKit" ? await webkit.launch() : browser;
    const context = await own.newContext({
      baseURL, viewport: PHONE, hasTouch: true,
      storageState: toStorageState(session) as BrowserContextOptions["storageState"],
    });
    const page = await context.newPage();
    await standInForPictures(page);
    await standInForWhereToWatch(page, () => NOWHERE);
    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await atRest(page, "/up-next");
    await page.waitForLoadState("networkidle");

    for (const [first, last] of [["/library", "/coming-up"], ["/you", "/search"]] as const) {
      const style = await holdChanges(page);
      const entries = await page.evaluate(() => history.length);
      await pressAt(page, first, "finger");
      await expect(page).toHaveURL(address(first));
      await midChange(page);
      await page.evaluate(() => {
        window.barPresses = [];
        window.addEventListener("click", (event) => {
          const link = (event.target as Element).closest<HTMLAnchorElement>('nav[aria-label="Primary"] a');
          if (link) window.barPresses!.push(link.pathname);
        }, true);
      });
      await pressAt(page, last, "finger");
      await expect(page).toHaveURL(address(last));
      await letChanges(style);
      await atRest(page, last);
      expect(await page.evaluate(() => window.barPresses)).toEqual([last]);
      expect(await page.evaluate(() => history.length)).toBe(entries + 2);
      // The listener goes with the document.
      await page.reload({ waitUntil: "domcontentloaded" });
      await atRest(page, last);
      await page.waitForLoadState("networkidle");
    }
    await context.close();
    if (own !== browser) await own.close();
  });
}

test("a drag, a second finger and a long press on the bar while a screen slides press nothing", async ({
  baseURL, browser,
}) => {
  const session = await seedFixtureSession();
  await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
  const context = await browser.newContext({
    baseURL, viewport: PHONE, hasTouch: true,
    storageState: toStorageState(session) as BrowserContextOptions["storageState"],
  });
  const page = await context.newPage();
  await standInForPictures(page);
  await standInForWhereToWatch(page, () => NOWHERE);
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await atRest(page, "/up-next");
  await page.waitForLoadState("networkidle");
  const style = await holdChanges(page);
  await pressAt(page, "/library", "finger");
  await expect(page).toHaveURL(address("/library"));
  await midChange(page);

  const client = await context.newCDPSession(page);
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", ...touchPoints: { x: number; y: number }[]) =>
    client.send("Input.dispatchTouchEvent", { type, touchPoints });
  const box = (await tab(page, "/you").boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const heard = async () => {
    // A press is heard in the same task as the lift, so the bar says at once if there was one.
    await selected(page, "/library");
    await expect(page).toHaveURL(address("/library"));
    await midChange(page);
  };
  await touch("touchStart", at);
  for (const dy of [12, 40, 80, 0]) await touch("touchMove", { x: at.x, y: at.y - dy });
  await touch("touchEnd");
  await heard();
  await touch("touchStart", at);
  await touch("touchStart", at, { x: 100, y: 300 });
  await touch("touchEnd");
  await heard();
  await touch("touchStart", at);
  await page.waitForTimeout(600);
  await touch("touchEnd");
  await heard();

  // The setup: a tap there is heard.
  await touch("touchStart", at);
  await touch("touchEnd");
  await selected(page, "/you");
  await letChanges(style);
  await atRest(page, "/you");
  await context.close();
});

/**
 * The same at random in WebKit, Safari's engine (#835, #836): a finger or the mouse, on tabs
 * that are ready or not, at rest and while a screen slides, and with the connection lost before
 * a press and back after it. Every press is heard at once, the last one wins, and nothing is
 * left over it.
 */
for (const seed of [835, 4202, 59813]) {
  test(`random taps and clicks in WebKit, offline and back (seed ${seed})`, async ({ baseURL }) => {
    test.skip(!existsSync(webkit.executablePath()), "WebKit is not installed");
    test.setTimeout(180_000);
    const draw = drawFrom(seed);
    const session = await seedFixtureSession();
    await seedShowWithSeason(session.userId, { episodes: 4, watched: [1] });
    const own = await webkit.launch();
    const context = await own.newContext({
      baseURL, viewport: PHONE, hasTouch: true,
      storageState: toStorageState(session) as BrowserContextOptions["storageState"],
    });
    const page = await context.newPage();
    await standInForPictures(page);
    await standInForWhereToWatch(page, () => NOWHERE);
    const requests = await holdTabs(page);
    const releaseAll = () => TABS.forEach((href) => requests.release(href));
    releaseAll();
    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await atRest(page, "/up-next");
    await page.clock.install();
    let current: Tab = "/up-next";

    /** Presses another tab than the last, by finger or mouse, and is heard before anything
     *  answers. */
    async function pressAnother() {
      const next = draw(TABS.filter((href) => href !== current));
      const by = draw(["finger", "finger", "mouse"] as const);
      await test.step(`${by} on ${next}`, async () => {
        await pressAt(page, next, by);
        await selected(page, next);
      });
      current = next;
    }

    const rounds = ["ready", "ready", "not ready", "not ready", "offline", "offline"] as const;
    for (const round of shuffled(rounds, draw)) {
      await test.step(round, async () => {
        const shown = current;
        const presses = draw([1, 2, 3]);
        if (round === "ready") {
          // Each press but the first is made while the one before slides in.
          const style = await holdChanges(page);
          for (let press = 0; press < presses; press++) {
            await pressAnother();
            await expect(page).toHaveURL(address(current));
            await midChange(page);
          }
          await letChanges(style);
        } else {
          await forget(page, requests);
          const lost: string[] = [];
          page.on("requestfailed", (request) => {
            if (request.isNavigationRequest()) lost.push(new URL(request.url()).pathname);
          });
          if (round === "offline") await context.setOffline(true);
          for (let press = 0; press < presses; press++) {
            await pressAnother();
            await page.clock.runFor(draw([100, 350, 400, 1_000]));
          }
          if (round === "offline") {
            // The router has given up on it, and the browser has stayed on the page.
            await page.clock.resume();
            releaseAll();
            await expect.poll(() => lost).toContain(current);
            const calledOff = current === shown;
            // Pressed again with no connection, it is still the one on its way.
            if (draw([true, false]) && !calledOff) await pressAt(page, current, "finger");
            if (calledOff) await expect(ownLoading(page)).toHaveCount(0);
            else await expectOwnLoading(page, current);
            await context.setOffline(false);
          }
          releaseAll();
        }
        await page.clock.resume();
        await atRest(page, current);
        await expectNothingLeft(page);
      });
    }
    await context.close();
    await own.close();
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

for (const first of ["loading screen", "page"] as const) {
  test(`Library's ${first} slides in though another part of Search was drawn while it waited`, async ({
    page, context, slowRead,
  }) => {
    const session = await seedFixtureSession();
    await seedShowWithSeason(session.userId, { episodes: 3, watched: [1], name: "River House" });
    await context.addCookies(toStorageState(session).cookies as never);
    await page.setViewportSize(PHONE);
    await standInForPictures(page);
    await standInForWhereToWatch(page, () => NOWHERE);
    await recordTransitions(page);
    // Search is there but for one of its rails, and Library but for its page.
    const rail = slowRead(session.userId, "/search");
    const library = slowRead(session.userId, "/library");
    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await atRest(page, "/up-next");
    await rail.reached();
    await library.reached();
    await tab(page, "/search").click();
    await expect(page.getByRole("searchbox")).toBeVisible();
    await atRest(page, "/search");
    await page.clock.install();
    await page.clock.pauseAt(Date.now() + 1_000);

    await tab(page, "/library").click();
    await selected(page, "/library");
    // The rail is drawn with Library still waiting, and says that it did not load.
    const failures = page.getByRole("heading", { name: "This did not load" });
    const others = await failures.count();
    const answered = page.waitForEvent("requestfinished", (request) =>
      new URL(request.url()).pathname === "/search" && request.headers().rsc === "1",
    );
    await rail.fail();
    await answered;
    // React can wait up to 300 ms on this clock before it draws one. The tab's own wait goes on.
    await page.clock.runFor(250);
    await expect.poll(() => failures.count()).toBeGreaterThan(others);
    await expect(heading(page, "/search")).toBeVisible();
    await changeOver(page);
    const before = (await transitions(page)).length;

    if (first === "page") await library.release();
    else await page.clock.runFor(50);
    await expect(heading(page, "/library")).toBeVisible();
    await expect(reading(page)).toHaveCount(first === "page" ? 0 : 1);
    await expect.poll(async () => (await transitions(page)).length).toBeGreaterThan(before);
    expect((await transitions(page))[before]!.join()).toContain("slide-in");
    if (first !== "page") await library.release();
    await page.clock.resume();
    await atRest(page, "/library");
  });
}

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
