import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";

import {
  devices,
  expect as playwrightExpect,
  test,
  webkit,
  type Browser,
  type Page,
  type Route,
} from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { atRest, holdTabs, tab, TABS, type Tab } from "./support/tabs";

/** Issue #849: a picture that didn't load leaves its box's colour, with no broken-image mark. */

/* A wait's limit only stops a hang. It is under the test's own 30 s, so that a failure says
   what it waited for. */
const expect = playwrightExpect.configure({ timeout: 20_000 });

const PHONE = { width: 390, height: 844 };

/** The title page's poster file, which no screen that opens a title asks for. */
const TITLE_SIZE = "/w342/";

async function db<T>(run: (d: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>) {
  const pool = createPool(requireDatabaseUrl());
  try {
    return await run(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

/** A reader with three shows, all on a list, and an account picture. */
async function reader() {
  const session = await seedFixtureSession();
  const shows: SeededTitle[] = [];
  for (let made = 0; made < 3; made += 1) {
    shows.push(await seedShowWithSeason(session.userId, { episodes: 4, watched: [1, 2] }));
  }
  const avatar = `https://image.tmdb.org/e2e-avatar-${randomUUID()}.jpg`;
  const list = await db(async (d) => {
    await d.update(schema.user).set({ image: avatar }).where(eq(schema.user.id, session.userId));
    const entries = await d
      .select()
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.userId, session.userId));
    const [made] = await d
      .insert(schema.list)
      .values({ userId: session.userId, name: "Kept" })
      .returning();
    for (const [position, entry] of entries.entries()) {
      await d.insert(schema.listMembership).values({
        listId: made.id,
        titleId: entry.titleId,
        userId: session.userId,
        position,
      });
    }
    return made.id;
  });
  const screens = {
    tonight: "/up-next",
    library: "/library",
    list: `/lists/${list}`,
    title: `/titles/${shows[0]!.libraryEntryId}`,
    you: "/you",
  };
  return { session, shows, avatar, screens };
}

type Reader = Awaited<ReturnType<typeof reader>>;

type Screen = keyof Reader["screens"];
const SCREENS: readonly Screen[] = ["tonight", "library", "list", "title", "you"];

/**
 * Keeps the tabs from being fetched ahead, all but `own`: a fetched tab asks for pictures of
 * its own, some at the addresses this screen's have.
 */
async function fetchNoTab(page: Page, own?: string) {
  const requests = await holdTabs(page);
  for (const href of TABS) {
    if (href === own) requests.release(href);
    else requests.drop(href);
  }
}

async function open(browser: Browser, one: Reader, baseURL: string | undefined) {
  const context = await browser.newContext({
    ...(browser.browserType().name() === "webkit" ? devices["Desktop Safari"] : {}),
    baseURL,
    viewport: PHONE,
    colorScheme: "light",
    storageState: toStorageState(one.session) as never,
  });
  const page = await context.newPage();
  await page.route("**/api/where-to-watch/**", (route) =>
    route.fulfill({ json: { services: [], rentOrBuy: false } }),
  );
  return { context, page };
}

const drawing = (name: string) => {
  const hue = [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 360;
  return {
    contentType: "image/svg+xml",
    body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${hue} 60% 45%)"/></svg>`,
  };
};

type How = "404" | "dropped";
const fail = (route: Route, how: How) =>
  (how === "404" ? route.fulfill({ status: 404, body: "" }) : route.abort()).catch(() => {});

/** Every picture: drawn, or failing where `failing` says so. Returns what was asked for. */
async function pictures(page: Page, failing: (url: string) => How | null) {
  const asked: string[] = [];
  await page.unroute("https://image.tmdb.org/**");
  await page.route("https://image.tmdb.org/**", (route) => {
    const url = route.request().url();
    asked.push(url);
    const how = failing(url);
    return how === null ? route.fulfill(drawing(url)) : fail(route, how);
  });
  return asked;
}

/** The posters' pictures and the account's: every picture these screens draw. */
const drawn = (page: Page, one: Reader) =>
  page.locator(`main .poster img, main img[src="${one.avatar}"]`).filter({ visible: true });

/** Pictures on screen that a browser could draw its broken mark for. */
const broken = (page: Page) =>
  page.evaluate(() =>
    [...document.images]
      .filter(
        (image) =>
          image.complete &&
          image.naturalWidth === 0 &&
          image.getClientRects().length > 0 &&
          getComputedStyle(image).visibility === "visible" &&
          getComputedStyle(image).opacity !== "0",
      )
      .map((image) => image.src),
  );

/** Where everything round the pictures is. Measured on a page opened `still`. */
const layout = (page: Page) =>
  page
    .locator("main :is(.poster, h1, h2, h3, p, a, button, li)")
    .filter({ visible: true })
    .evaluateAll((all) =>
      all.map((element) => {
        const box = element.getBoundingClientRect();
        /* Whole pixels: WebKit differs by thousandths between two loads of one page. */
        return [element.tagName, ...[box.x, box.y, box.width, box.height].map(Math.round)].join(" ");
      }),
    );

/**
 * Has the page arrive without its rise of 8px, which a slower machine measures half way, until
 * `move`. From before it opens: a rise that has begun may keep the frames it began with.
 */
async function still(page: Page) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  return { move: () => page.emulateMedia({ reducedMotion: "no-preference" }) };
}

/** Counts the posters that set off for a title page from here on. */
async function countGrown(page: Page) {
  await page.evaluate(() => {
    window.__grown = 0;
    new MutationObserver((changes) => {
      for (const { addedNodes } of changes) {
        for (const node of addedNodes) {
          if (node instanceof Element && node.matches(".poster-grow")) window.__grown! += 1;
        }
      }
    }).observe(document.body, { childList: true });
  });
  return () => page.evaluate(() => window.__grown);
}

const sunk = (page: Page) =>
  page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.background = "var(--color-sunk)";
    const colour = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return colour;
  });

async function expectColourAlone(page: Page, one: Reader, screen: string) {
  await expect(drawn(page, one)).toHaveCount(0);
  expect(await broken(page)).toEqual([]);
  const colour = await sunk(page);
  const posters = page.locator("main .poster").filter({ visible: true });
  if (screen !== "you") await expect(posters.first()).toBeVisible();
  for (const poster of await posters.all()) {
    await expect(poster).toHaveCSS("background-color", colour);
    await expect(poster.locator("img")).toHaveCount(0);
  }
  if (screen !== "you") return;
  /* Not the hidden copy a page can hold while it streams. */
  const circle = page.locator("main h1").filter({ visible: true }).locator("xpath=preceding-sibling::*[1]");
  await expect(circle).toHaveCSS("background-color", colour);
  const box = (await circle.boundingBox())!;
  expect([box.width, box.height]).toEqual([64, 64]);
  expect(await circle.evaluate((e) => parseFloat(getComputedStyle(e).borderRadius))).toBeGreaterThanOrEqual(32);
}

/** The addresses of the posters and the account picture on screen. */
const addresses = (page: Page, one: Reader) =>
  drawn(page, one).evaluateAll((all: HTMLImageElement[]) => all.map((image) => image.src));

const skipWithoutWebKit = () =>
  test.skip(!existsSync(webkit.executablePath()), "Playwright's WebKit is not installed here");

for (const screen of SCREENS) {
  test(`WebKit, ${screen}: a picture answered with a 404, or dropped, leaves its colour, and nothing moves`, async ({
    baseURL,
  }) => {
    skipWithoutWebKit();
    const one = await reader();
    const url = one.screens[screen];
    const browser = await webkit.launch();

    /* A browser context for each load, or WebKit answers the next from its own copies. */
    const loaded = await open(browser, one, baseURL);
    await fetchNoTab(loaded.page, url);
    await pictures(loaded.page, () => null);
    await still(loaded.page);
    await loaded.page.goto(url);
    await loaded.page.waitForLoadState("networkidle");
    await expect(drawn(loaded.page, one).first()).toBeVisible();
    const own = await addresses(loaded.page, one);
    const before = await layout(loaded.page);
    await loaded.context.close();

    for (const how of ["404", "dropped"] as const) {
      const { context, page } = await open(browser, one, baseURL);
      await fetchNoTab(page, url);
      const asked = await pictures(page, () => how);
      const { move } = await still(page);
      await page.goto(url);
      await page.waitForLoadState("networkidle");
      /* The failure happened: each picture this screen draws was asked for. */
      expect(asked).toEqual(expect.arrayContaining(own));
      await expectColourAlone(page, one, screen);
      expect(await layout(page)).toEqual(before);
      await move();

      /* The watched bar is drawn in the text's colour, as on a poster with no picture. */
      if (screen === "library") {
        const text = await page.locator("body").evaluate((e) => getComputedStyle(e).color);
        await expect(page.locator("main .poster .progress-fill").first()).toHaveCSS(
          "background-color",
          text,
        );
      }

      /* A press where the picture was still opens its title. */
      if (how === "404" && screen !== "title") {
        const poster = page.locator("main .poster").filter({ visible: true }).first();
        await poster.scrollIntoViewIfNeeded();
        const box = (await poster.boundingBox())!;
        const grown = await countGrown(page);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page).toHaveURL(/\/titles\//);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        /* With its movement: from these two a poster grows into the title page. */
        if (screen === "library" || screen === "you") expect(await grown()).toBe(1);
        /* And the screen it came from, shown again, has none either. */
        await page.goBack();
        await expect(page).toHaveURL(new RegExp(`${url}$`));
        await expect(drawn(page, one)).toHaveCount(0);
        await expect.poll(() => broken(page)).toEqual([]);
      }
      await context.close();
    }

    await browser.close();
  });
}

for (const [engine, screen] of [
  ["WebKit", "library"],
  ["Chromium", "you"],
] as const) {
  test(`${engine}, ${screen}: a picture that failed before the page was listening leaves its colour, and isn't asked for again`, async ({
    browser: chromium,
    baseURL,
  }) => {
    if (engine === "WebKit") skipWithoutWebKit();
    const one = await reader();
    const browser = engine === "WebKit" ? await webkit.launch() : chromium;
    const { context, page } = await open(browser, one, baseURL);
    await fetchNoTab(page);
    const asked = await pictures(page, () => "404");
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    let listen!: () => void;
    const listening = new Promise<void>((resolve) => (listen = resolve));
    await page.route("**/_next/static/**/*.js", async (route) => {
      await listening;
      await route.continue().catch(() => {});
    });

    await page.goto(one.screens[screen], { waitUntil: "commit" });
    /* Failed, and still there: React isn't on the page yet. */
    await expect
      .poll(() =>
        drawn(page, one).evaluateAll(
          (all: HTMLImageElement[]) =>
            all.length > 0 && all.every((image) => image.complete && image.naturalWidth === 0),
        ),
      )
      .toBe(true);
    const own = await addresses(page, one);
    const before = asked.length;
    expect(asked).toEqual(expect.arrayContaining(own));
    listen();
    await expectColourAlone(page, one, screen);
    await page.waitForLoadState("networkidle");

    /* A page React had to build again would ask anew. WebKit's You is one (#855). */
    expect(errors).toEqual([]);
    /* Its own pictures alone: a wide picture that failed is asked for again by design. */
    expect(asked.slice(before).filter((url) => own.includes(url))).toEqual([]);

    await context.close();
    if (engine === "WebKit") await browser.close();
  });
}

test("WebKit: a picture that fails once the page is listening leaves its colour", async ({
  baseURL,
}) => {
  skipWithoutWebKit();
  const one = await reader();
  const browser = await webkit.launch();
  const { page } = await open(browser, one, baseURL);
  const held: Route[] = [];
  let failNow = false;
  await page.route("https://image.tmdb.org/**", (route) =>
    failNow ? fail(route, "404") : void held.push(route),
  );

  await page.goto(one.screens.library, { waitUntil: "domcontentloaded" });
  /* React has every picture, and none has ended. */
  await expect
    .poll(() =>
      drawn(page, one).evaluateAll(
        (all: HTMLImageElement[]) =>
          all.length > 0 &&
          all.every(
            (image) =>
              !image.complete && Object.keys(image).some((key) => key.startsWith("__reactProps")),
          ),
      ),
    )
    .toBe(true);
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
  failNow = true;
  await Promise.all(held.splice(0).map((route) => fail(route, "404")));
  await expectColourAlone(page, one, "library");

  await browser.close();
});

test("WebKit: a failed address on two screens, and on a screen opened again from its copy", async ({
  baseURL,
}) => {
  skipWithoutWebKit();
  const one = await reader();
  const browser = await webkit.launch();
  const { page } = await open(browser, one, baseURL);
  const asked = await pictures(page, () => "404");

  await page.goto("/library");
  await page.waitForLoadState("networkidle");
  await expectColourAlone(page, one, "library");
  const first = asked.filter((url) => url.includes(one.shows[0]!.posterPath));
  expect(first.length).toBeGreaterThan(0);
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));

  /* You draws the same posters at the same addresses. */
  await tab(page, "/you" satisfies Tab).click();
  await atRest(page, "/you");
  await expectColourAlone(page, one, "you");

  await tab(page, "/library" satisfies Tab).click();
  await atRest(page, "/library");
  await expectColourAlone(page, one, "library");
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);

  await browser.close();
});

test("a new address in a failed picture's place is asked for and drawn", async ({ page, context }) => {
  const one = await reader();
  await context.clearCookies();
  await context.addCookies(toStorageState(one.session).cookies as never);
  const old = one.shows[0]!.posterPath;
  const next = `/e2e-fixture-new-${randomUUID()}.jpg`;
  await fetchNoTab(page);
  const asked = await pictures(page, (url) => (url.endsWith(old) ? "404" : null));

  await page.goto(one.screens.list);
  await page.waitForLoadState("networkidle");
  const boxes = page.locator("main .poster").filter({ visible: true });
  await expect(boxes).toHaveCount(3);
  await expect(drawn(page, one)).toHaveCount(2);
  const place = boxes.filter({ hasNot: page.locator("img") });
  await place.evaluate((box) => box.setAttribute("data-place", ""));
  const failedSoFar = asked.filter((url) => url.endsWith(old)).length;
  expect(failedSoFar).toBeGreaterThan(0);

  await db((d) =>
    d.update(schema.title).set({ posterPath: next }).where(eq(schema.title.posterPath, old)),
  );
  /* A rename has the server draw the list again, on the same page. */
  await page.locator('summary[aria-label^="More for"]').click();
  await page.getByRole("button", { name: "Rename" }).click();
  await page.getByLabel("List name").fill("Renamed");
  await page.locator("form").getByRole("button", { name: "Save" }).click();

  const picture = page.locator(`main .poster[data-place] img[src$="${next}"]`);
  await expect(picture).toBeVisible();
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  expect(asked.filter((url) => url.endsWith(old))).toHaveLength(failedSoFar);
});

/* ── A poster growing into its title page, with one of the two pictures not loading ── */

declare global {
  interface Window {
    __flights?: Animation[];
    __grown?: number;
  }
}

/** A phone on Library, the flight stopped at its start until `land`. */
async function library(page: Page, one: Reader, failing: (url: string) => How | null) {
  await page.context().clearCookies();
  await page.context().addCookies(toStorageState(one.session).cookies as never);
  await page.setViewportSize(PHONE);
  await page.addInitScript(() => {
    window.__flights = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<typeof animate>) {
      const animation = animate.apply(this, args);
      if (this.closest(".poster-grow") !== null) {
        window.__flights!.push(animation);
        queueMicrotask(() => {
          animation.pause();
          animation.currentTime = 0;
        });
      }
      return animation;
    };
  });
  return pictures(page, failing);
}

const copy = (page: Page) => page.locator("body > .poster-grow");

const cell = (page: Page, one: Reader) =>
  page.getByRole("button", { name: one.shows[0]!.titleName });

const titlePoster = (page: Page, one: Reader) =>
  page.locator(`[data-title-poster="${one.shows[0]!.libraryEntryId}"] .poster`).filter({ visible: true });

/** Lets the flight end, and checks that nothing of it is left. */
async function land(page: Page, one: Reader) {
  await expect(page.getByRole("heading", { level: 1, name: one.shows[0]!.titleName })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.__flights!.length)).toBeGreaterThan(0);
  await page.evaluate(() => window.__flights!.forEach((flight) => flight.finish()));
  await expect(copy(page)).toHaveCount(0);
  await expect(page.locator("html")).not.toHaveAttribute("data-poster-growing", /.*/);
  await expect(titlePoster(page, one)).toBeVisible();
  await expect.poll(() => broken(page)).toEqual([]);
}

test("a poster grows into the title page when the pressed one didn't load, and takes the title's picture", async ({
  page,
}) => {
  const one = await reader();
  await library(page, one, (url) => (url.includes(TITLE_SIZE) ? null : "404"));
  await page.goto("/library");
  await page.waitForLoadState("networkidle");
  await expect(drawn(page, one)).toHaveCount(0);

  await cell(page, one).click();
  await expect(copy(page)).toHaveCount(1);
  await expect(copy(page).locator("img[data-sharp]")).toHaveCount(1);
  await expect(copy(page).locator("img")).toHaveCount(1);
  await land(page, one);
  await expect(titlePoster(page, one).locator("img")).toBeVisible();
});

test("a poster grows into the title page when the title's one doesn't load", async ({ page }) => {
  const one = await reader();
  const asked = await library(page, one, (url) => (url.includes(TITLE_SIZE) ? "404" : null));
  await page.goto("/library");
  await page.waitForLoadState("networkidle");

  await cell(page, one).click();
  await expect(copy(page)).toHaveCount(1);
  await expect(copy(page).locator("img")).toHaveCount(1);
  /* Asked for and gone, while the flight still hides the title's poster. */
  await expect(page.getByRole("heading", { level: 1, name: one.shows[0]!.titleName })).toBeVisible();
  await expect.poll(() => asked.some((url) => url.includes(TITLE_SIZE))).toBe(true);
  const hidden = page.locator(`[data-title-poster="${one.shows[0]!.libraryEntryId}"] .poster`);
  await expect(hidden.first()).toBeAttached();
  await expect(hidden.locator("img")).toHaveCount(0);
  await land(page, one);
  await expect(titlePoster(page, one).locator("img")).toHaveCount(0);
});

test("a poster that fails on the way to the title page leaves the copy its colour", async ({ page }) => {
  const one = await reader();
  await library(page, one, () => null);
  const held: Route[] = [];
  let failNow = false;
  await page.unroute("https://image.tmdb.org/**");
  await page.route("https://image.tmdb.org/**", (route) =>
    failNow ? fail(route, "404") : void held.push(route),
  );
  await page.goto("/library", { waitUntil: "domcontentloaded" });
  /* React has the cell, so a press on it is heard. */
  await expect
    .poll(() => cell(page, one).evaluate((e) => Object.keys(e).some((k) => k.startsWith("__reactProps"))))
    .toBe(true);

  await cell(page, one).click();
  await expect(copy(page)).toHaveCount(1);
  await expect(copy(page).locator("img")).toHaveCount(1);
  expect(held.length).toBeGreaterThan(0);
  failNow = true;
  await Promise.all(held.splice(0).map((route) => fail(route, "404")));

  await expect(copy(page).locator("img")).toHaveCount(0);
  await expect(copy(page)).toHaveCount(1);
  await land(page, one);
});
