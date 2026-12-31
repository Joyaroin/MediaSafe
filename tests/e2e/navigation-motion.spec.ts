import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  expect,
  test,
  webkit,
  type Browser,
  type Cookie,
  type Locator,
  type Page,
} from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import {
  drawnStrength,
  duration,
  freezeTransition,
  furthestPixel,
  recordTransitions,
  releaseTransition,
  runningTransition,
  seekTransition,
  settled,
  slideOffsets,
  transitions,
  waitForFrozen,
} from "./support/view-transition";

/**
 * Moving between screens, as it is drawn: the fade, and issue #649's slide. Which way each
 * pair of places goes is `tests/nav-transitions.test.ts`'s to sweep; here a browser shows
 * that the answer reaches the screen. Screens slide below `lg:` alone, so a test of a slide
 * sets a phone's viewport; the default one is wider.
 *
 * Every look at a change is taken with its clock stopped, so nothing here depends on how
 * fast the machine is. The one property about time is #305's, the first test.
 *
 * Its own account, with a show on it, so that the screens have content that would pass over
 * the sidebar or a bar if it were let.
 */

declare global {
  interface Window {
    __navFadeElapsedMs?: number | null;
  }
}

let show: SeededTitle;
let listId: string;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  show = await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });
  // Seeded before any page is read: the account's lists are cached from the first read on.
  await onDatabase(async (db) => {
    const [row] = await db
      .insert(schema.list)
      .values({ userId: session.userId, name: "Gone list" })
      .returning({ id: schema.list.id });
    listId = row.id;
  });

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "navigation-motion-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "navigation-motion-session.json") });

async function onDatabase(write: (db: ReturnType<typeof drizzle>) => Promise<void>): Promise<void> {
  const pool = createPool(requireDatabaseUrl());
  try {
    await write(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

const sidebarLink = (page: Page, href: string) =>
  page.locator(`aside nav[aria-label="Primary"] a[href="${href}"]`);
const barLink = (page: Page, href: string) => page.locator(`nav.phone-tab-bar a[href="${href}"]`);
const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
/** The featured title's link on Tonight. */
const titleLink = (page: Page) => page.locator('main a[href^="/titles/"]').first();
const backButton = (page: Page, to: string) => page.getByRole("link", { name: `Back to ${to}` });

/** You's heading is the reader's display name, which `seedFixtureSession` sets. */
const YOU = "Playwright Fixture";
const PHONE = { width: 390, height: 844 };

async function open(page: Page, at: string): Promise<void> {
  await page.goto(at);
  // The bars' links have prefetched their loading screens by now.
  await page.waitForLoadState("networkidle");
}

/** A real press where `target` is drawn, without waiting for it to be pressable. */
async function pressAt(page: Page, target: Locator): Promise<void> {
  const box = (await target.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

/** Whether the browser's hit test at the middle of `target` finds `target`. */
async function pressable(target: Locator): Promise<boolean> {
  return target.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return element.contains(hit);
  });
}

/** Stops the change `act` starts, at its first frame, and says which way its screens go. */
async function directionOf(page: Page, act: () => Promise<unknown>) {
  await freezeTransition(page, { atMs: 0 });
  await act();
  await waitForFrozen(page);
  const start = await slideOffsets(page);
  await seekTransition(page, 100);
  const later = await slideOffsets(page);
  await releaseTransition(page);
  await settled(page);
  return {
    /** Where the arriving screen starts, as a percentage of its width. */
    from: start.arriving,
    /** Where the leaving screen has got to part-way through. */
    leaving: later.leaving,
  };
}

/** `forward`: the new screen comes from the right, its whole width away, and the old one
 *  goes left. */
function expectSlide(
  seen: Awaited<ReturnType<typeof directionOf>>,
  way: "forward" | "back",
): void {
  const sign = way === "forward" ? 1 : -1;
  expect(seen.from, `the arriving screen's start, going ${way}`).toEqual([sign * 100]);
  expect(seen.leaving, `one screen leaving, going ${way}`).toHaveLength(1);
  expect(seen.leaving[0] * sign, `the leaving screen's side, going ${way}`).toBeLessThan(0);
}

function expectFade(seen: Awaited<ReturnType<typeof directionOf>>): void {
  expect(seen.from, "a screen slid in").toEqual([]);
  expect(seen.leaving, "a screen slid out").toEqual([]);
}

/** Watches the page's requests from here on, for `quiet`. */
function watchNetwork(page: Page): { quiet(): Promise<void> } {
  let running = 0;
  let lastAt = Date.now();
  const move = (by: number) => () => {
    running += by;
    lastAt = Date.now();
  };
  page.on("request", move(1));
  page.on("requestfinished", move(-1));
  page.on("requestfailed", move(-1));
  return {
    /** Resolves once nothing has been asked or answered for half a second. */
    quiet: () =>
      expect.poll(() => running === 0 && Date.now() - lastAt > 500, { timeout: 15_000 }).toBe(true),
  };
}

/** Holds back the answer to Coming up's own read, until the returned function is called. */
async function holdComingUp(page: Page): Promise<() => void> {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/coming-up**", async (route) => {
    const headers = route.request().headers();
    if (headers["rsc"] === "1" && !headers["next-router-prefetch"]) await answered;
    await route.continue();
  });
  return answer;
}

test("the navigation's motion begins against the press, not hundreds of milliseconds later", async ({
  page,
}) => {
  // Issue #305: on production the motion once started 367ms after a press, because it was
  // the loading screen's swap that moved rather than the press.
  await open(page, "/up-next");
  await page.evaluate(() => {
    window.__navFadeElapsedMs = null;
    let pressedAt: number | null = null;
    document.addEventListener("click", () => (pressedAt = performance.now()), true);
    document.addEventListener(
      "animationstart",
      (event) => {
        if (event.animationName === "nav-fade" && pressedAt !== null) {
          window.__navFadeElapsedMs ??= performance.now() - pressedAt;
        }
      },
      true,
    );
  });

  await sidebarLink(page, "/library").click();
  await expect(heading(page, "Library")).toBeVisible();
  await page.waitForFunction(() => window.__navFadeElapsedMs !== null, undefined, {
    timeout: 15_000,
  });

  expect(await page.evaluate(() => window.__navFadeElapsedMs)).toBeLessThan(250);
});

test("a fade shows the arriving page part-faded", async ({ page }) => {
  await open(page, "/up-next");
  await freezeTransition(page, { atMs: 40, arriving: show.titleName });

  await titleLink(page).click();
  await waitForFrozen(page);
  const name = heading(page, show.titleName);
  const faded = await drawnStrength(page, name);

  await releaseTransition(page);
  await settled(page);
  const whole = await drawnStrength(page, name);

  expect(whole, "the name was not drawn at all once the change was over").toBeGreaterThan(100);
  expect(faded, `drawn at ${faded} of ${whole} part-way through`).toBeGreaterThan(whole * 0.1);
  expect(faded, `drawn at ${faded} of ${whole} part-way through`).toBeLessThan(whole * 0.85);
});

test("from `lg:` nothing slides: every change of screen is the fade, over its own time", async ({
  page,
}) => {
  await recordTransitions(page);
  await page.setViewportSize({ width: 1280, height: 500 });
  await open(page, "/you");
  await page.evaluate(() => window.scrollTo(0, 20));
  expect(await page.evaluate(() => window.scrollY), "You did not scroll").toBe(20);

  const out = await duration(page, "--dur-fast");
  const into = await duration(page, "--dur-quick");
  const fade = [`nav-fade:${out}`, `nav-fade:${into}`, `nav-rise:${into}`].sort();

  async function isTheFade(what: string, act: () => Promise<unknown>, arrived: Locator) {
    const before = (await transitions(page)).length;
    await act();
    await expect(arrived).toBeVisible();
    await settled(page);
    const changes = (await transitions(page)).slice(before);
    expect(changes.length, `${what} drew no transition`).toBeGreaterThan(0);
    for (const change of changes) expect([...new Set(change)].sort(), what).toEqual(fade);
  }

  const settings = page.getByRole("link", { name: "Settings" });
  const toSettings = () => pressAt(page, settings);
  await isTheFade("You to Settings", toSettings, heading(page, "Settings"));
  await isTheFade(
    "the app's back button",
    () => backButton(page, "You").click(),
    heading(page, YOU),
  );
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(20);

  await isTheFade("You to Settings again", toSettings, heading(page, "Settings"));
  const backToSettings = page.getByRole("link", { name: "Back to Settings" });
  await isTheFade(
    "Settings to deleting the account",
    () => page.locator('a[href="/settings/delete-account"]').click(),
    backToSettings,
  );
  await isTheFade("back to Settings", () => backToSettings.click(), heading(page, "Settings"));
  await isTheFade(
    "Settings to import",
    () => page.locator('main a[href="/import"]').click(),
    heading(page, "Import"),
  );
  await isTheFade(
    "import to a destination",
    () => sidebarLink(page, "/coming-up").click(),
    heading(page, "Coming up"),
  );
  await isTheFade(
    "along the bar, to a later tab",
    () => sidebarLink(page, "/library").click(),
    heading(page, "Library"),
  );
  await isTheFade(
    "along the bar, to an earlier tab",
    () => sidebarLink(page, "/coming-up").click(),
    heading(page, "Coming up"),
  );
});

test("from `lg:` a slow read's loading screen fades in and keeps its hold", async ({ page }) => {
  const answer = await holdComingUp(page);
  await open(page, "/up-next");
  const hold = await duration(page, "--dur-pending-hold");

  await freezeTransition(page, { atMs: 0 });
  await sidebarLink(page, "/coming-up").click();
  await waitForFrozen(page);
  // The setup: the change under way is the fade, to the loading screen.
  expect((await runningTransition(page)).join()).toContain("nav-fade");
  expect(await slideOffsets(page)).toEqual({ arriving: [], leaving: [] });
  const loading = page.locator('main [role="status"]');
  await expect(loading).toHaveCount(1);
  await expect(loading).toHaveCSS("animation-delay", `${hold / 1000}s`);
  await releaseTransition(page);
  await settled(page, { loading: true });

  answer();
  await expect(loading).toHaveCount(0);
});

test("on a phone the slide is the whole width, both ways along the bar", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, "/up-next");

  expectSlide(await directionOf(page, () => barLink(page, "/library").click()), "forward");
  await expect(page).toHaveURL(/\/library$/);
  expectSlide(await directionOf(page, () => barLink(page, "/coming-up").click()), "back");
  await expect(page).toHaveURL(/\/coming-up$/);
});

test("a deeper screen slides forward, and leaving it for a destination slides back", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await open(page, "/you");

  expectSlide(
    await directionOf(page, () => page.getByRole("link", { name: "Settings" }).click()),
    "forward",
  );
  await expect(heading(page, "Settings")).toBeVisible();

  const deleteAccount = page.locator('a[href="/settings/delete-account"]');
  expectSlide(await directionOf(page, () => deleteAccount.click()), "forward");
  const backToSettings = page.getByRole("link", { name: "Back to Settings" });
  expectSlide(await directionOf(page, () => backToSettings.click()), "back");

  const importLink = page.locator('main a[href="/import"]');
  expectSlide(await directionOf(page, () => importLink.click()), "forward");
  await expect(heading(page, "Import")).toBeVisible();
  expectSlide(await directionOf(page, () => barLink(page, "/search").click()), "back");
});

test("the app's back button slides back from Settings and keeps the place it left", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 500 });
  await open(page, "/you");
  await page.evaluate(() => window.scrollTo(0, 20));
  expect(await page.evaluate(() => window.scrollY), "You did not scroll").toBe(20);

  const settings = page.getByRole("link", { name: "Settings" });
  expectSlide(await directionOf(page, () => pressAt(page, settings)), "forward");
  await expect(heading(page, "Settings")).toBeVisible();

  const back = backButton(page, "You");
  expectSlide(await directionOf(page, () => back.click()), "back");
  await expect(heading(page, YOU)).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(20);
});

for (const screen of [
  { name: "on a phone", width: PHONE.width, slides: true },
  { name: "from `lg:`", width: 1280, slides: false },
]) {
  test(`${screen.name} the first frame of the app's back button leaves a scrolled screen where it was`, async ({
    page,
  }) => {
    // Short, so that both screens have several hundred pixels to scroll.
    const height = 360;
    await page.setViewportSize({ width: screen.width, height });
    await open(page, "/you");
    const settings = page.getByRole("link", { name: "Settings" });
    const back = backButton(page, "You");
    const scrollY = () => page.evaluate(() => window.scrollY);
    const scrollTo = async (y: number): Promise<number> => {
      await page.evaluate((to) => window.scrollTo(0, to), y);
      return scrollY();
    };

    // Each side scrolled on its own, so neither can hide the other.
    for (const side of [
      { name: "the screen left", you: 0, settings: 400 },
      { name: "the screen gone back to", you: 1000, settings: 0 },
    ]) {
      const youAt = await scrollTo(side.you);
      if (side.you) expect(youAt, "You did not scroll far").toBeGreaterThan(200);
      // Dispatched, here and below: a real click would first scroll the link into view.
      await settings.dispatchEvent("click");
      await expect(heading(page, "Settings")).toBeVisible();
      await settled(page);
      const settingsAt = await scrollTo(side.settings);
      expect(settingsAt, "Settings did not scroll that far").toBe(side.settings);

      // What is beside the sidebar and above the phone bar: the screen itself.
      const aside = screen.slides ? null : await page.locator("aside").boundingBox();
      const bar = screen.slides ? await page.locator("nav.phone-tab-bar").boundingBox() : null;
      const left = aside ? aside.x + aside.width : 0;
      const clip = { x: left, y: 0, width: screen.width - left, height: bar?.y ?? height };
      const before = await page.screenshot({ clip });

      await freezeTransition(page, { atMs: 0 });
      await back.dispatchEvent("click");
      await waitForFrozen(page);
      // The setup: the walk's own change is under way, and You is where it was left.
      if (screen.slides) expect((await slideOffsets(page)).arriving).toEqual([-100]);
      else expect((await runningTransition(page)).join()).toContain("nav-fade");
      await expect(heading(page, YOU)).toHaveCount(1);
      await expect.poll(scrollY).toBe(youAt);
      const first = await page.screenshot({ clip });
      // Nor does it drift afterwards: the screen left is at one place all the way through.
      const place = () =>
        page.evaluate(
          () =>
            getComputedStyle(document.documentElement, "::view-transition-group(app-leaving)")
              .transform,
        );
      const startedAt = await place();
      expect(startedAt).toContain("matrix");
      await seekTransition(page, 100);
      expect.soft(await place(), `${side.name} scrolled: it drifts`).toBe(startedAt);
      await releaseTransition(page);
      await settled(page);

      expect.soft(await furthestPixel(before, first), `${side.name} scrolled`).toBeLessThan(24);
      expect(await scrollY()).toBe(youAt);
    }
  });
}

for (const screen of [
  { name: "on a phone", size: PHONE, slides: true },
  { name: "from `lg:`", size: { width: 1280, height: 720 }, slides: false },
]) {
  const loads = screen.slides ? "slides in drawn" : "keeps its hold";

  test(`${screen.name} a loading screen behind the app's back button ${loads}`, async ({
    page,
    context,
  }) => {
    // Its own account: this marks an episode, which the other tests' Tonight must not see.
    const session = await seedFixtureSession();
    await seedShowWithSeason(session.userId, { episodes: 3, watched: [1] });
    await context.clearCookies();
    await context.addCookies(toStorageState(session).cookies as Cookie[]);
    await page.setViewportSize(screen.size);

    let answerWrite!: () => void;
    const written = new Promise<void>((resolve) => (answerWrite = resolve));
    let answerRead!: () => void;
    const read = new Promise<void>((resolve) => (answerRead = resolve));
    let holdYou = false;
    await page.route("**/*", async (route) => {
      const request = route.request();
      const headers = request.headers();
      if (headers["next-action"]) await written;
      else if (
        holdYou &&
        headers["rsc"] === "1" &&
        !headers["next-router-prefetch"] &&
        new URL(request.url()).pathname === "/you"
      ) {
        await read;
      }
      await route.continue();
    });
    const network = watchNetwork(page);

    await open(page, "/up-next");
    const hold = await duration(page, "--dur-pending-hold");
    // A late write empties the client's cache, so that You has to be read again.
    await page
      .locator("main")
      .getByRole("button", { name: /^Mark .*watched/ })
      .first()
      .click();
    const bar = screen.slides ? barLink : sidebarLink;
    await bar(page, "/you").click();
    await expect(heading(page, YOU)).toBeVisible();
    await settled(page);
    await page.getByRole("link", { name: "Settings" }).click();
    await expect(heading(page, "Settings")).toBeVisible();
    await settled(page);
    // The setup: the write's answer has You fetched ahead again, which only an emptied
    // cache does, and that has landed.
    const again = page.waitForRequest(
      (request) =>
        request.headers()["next-router-prefetch"] !== undefined &&
        new URL(request.url()).pathname === "/you",
    );
    answerWrite();
    await again;
    await network.quiet();

    holdYou = true;
    await freezeTransition(page, { atMs: 0 });
    await backButton(page, "You").click();
    await waitForFrozen(page);
    await expect(page.locator("html")).toHaveAttribute(
      "data-app-back",
      screen.slides ? "slide-back" : "screen-fade",
    );
    // The loading screen, not the page: the read has not answered.
    const loading = page.locator('main [role="status"]');
    await expect(loading).toHaveCount(1);
    await expect(loading).toHaveCSS("animation-delay", screen.slides ? "0s" : `${hold / 1000}s`);
    if (screen.slides) await expect(loading).toHaveCSS("opacity", "1");
    await releaseTransition(page);
    await settled(page, { loading: true });

    answerRead();
    await expect(loading).toHaveCount(0);
    await expect(heading(page, YOU)).toBeVisible();
  });
}

test("the browser's own back never slides", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await recordTransitions(page);
  await open(page, "/you");
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(heading(page, "Settings")).toBeVisible();
  await settled(page);
  const before = (await transitions(page)).length;
  // The setup: the way in slid, so a slide is there to be seen on the way out.
  expect((await transitions(page)).flat().join()).toContain("slide-in");

  await page.goBack();
  await expect(heading(page, YOU)).toBeVisible();
  await settled(page);

  const onTheWayBack = (await transitions(page)).slice(before).flat();
  expect(onTheWayBack.join()).not.toContain("slide-");
});

test("opening a title and leaving it, by its button or a tab, is a fade", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page, "/up-next");

  expectFade(await directionOf(page, () => titleLink(page).click()));
  await expect(heading(page, show.titleName)).toBeVisible();
  expectFade(await directionOf(page, () => backButton(page, "Tonight").click()));
  await expect(page).toHaveURL(/\/up-next$/);

  await titleLink(page).click();
  await expect(heading(page, show.titleName)).toBeVisible();
  await settled(page);
  expectFade(await directionOf(page, () => barLink(page, "/coming-up").click()));
});

test("a slow read slides its loading screen in, drawn from the first frame, and fades the page in", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  const answer = await holdComingUp(page);
  await open(page, "/up-next");

  await freezeTransition(page, { atMs: 0 });
  await barLink(page, "/coming-up").click();
  await waitForFrozen(page);
  expect((await slideOffsets(page)).arriving).toEqual([100]);
  // The loading screen, not the page: the read has not answered.
  const loading = page.locator('main [role="status"]');
  await expect(loading).toHaveCount(1);
  // No hold while it slides. The delay is read rather than the opacity, which the hold
  // itself would bring to 1 for a test that looked late.
  await expect(loading).toHaveCSS("animation-delay", "0s");
  await expect(loading).toHaveCSS("opacity", "1");
  await releaseTransition(page);
  await settled(page, { loading: true });

  await freezeTransition(page, { atMs: 0 });
  answer();
  await waitForFrozen(page);
  await expect(loading).toHaveCount(0);
  // The page arrives in place: nothing slides a second time.
  expect(await slideOffsets(page)).toEqual({ arriving: [], leaving: [] });
});

test("a read that fails slides in and says so in place", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await recordTransitions(page);
  await open(page, "/library?view=lists");
  const row = page.getByRole("link", { name: /Gone list/ });
  await expect(row).toBeVisible();
  // Deleted since the page was drawn, so the list's own read throws.
  await onDatabase(async (db) => {
    await db.delete(schema.list).where(eq(schema.list.id, listId));
  });

  await row.click();
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await settled(page);

  const slides = (await transitions(page)).filter((one) => one.join().includes("slide-in"));
  expect(slides, "slides on the way to the failure").toHaveLength(1);
});

for (const bar of [
  { name: "the sidebar", size: { width: 1280, height: 720 }, link: sidebarLink, named: false },
  { name: "the phone bar", size: PHONE, link: barLink, named: true },
]) {
  // Beside the sidebar the screens fade, and above the phone bar they slide.
  const screensSliding = bar.named ? 1 : 0;

  test(`a press on ${bar.name} mid-change goes there at once, and the last press wins`, async ({
    page,
  }) => {
    await page.setViewportSize(bar.size);
    await open(page, "/up-next");

    await freezeTransition(page, { atMs: 60 });
    await bar.link(page, "/library").click();
    await waitForFrozen(page);
    // The setup: the change is running, and where the bar has a name the browser can't hit it.
    expect(await runningTransition(page)).not.toEqual([]);
    expect((await slideOffsets(page)).arriving).toHaveLength(screensSliding);
    expect(await pressable(bar.link(page, "/coming-up"))).toBe(!bar.named);

    // A modified press asks for a new tab, so this screen stays.
    await page.keyboard.down("Meta");
    await pressAt(page, bar.link(page, "/you"));
    await page.keyboard.up("Meta");
    await expect(page).toHaveURL(/\/library$/);

    // The stopped transition holds back every later screen, so arriving at all is proof that
    // the press ended it.
    await pressAt(page, bar.link(page, "/coming-up"));
    await pressAt(page, bar.link(page, "/search"));
    await expect(page).toHaveURL(/\/search$/);
    await expect(page.locator('main input[type="search"], main [role="searchbox"]')).toBeVisible();
    await settled(page);
    await expect(page).toHaveURL(/\/search$/);
  });

  test(`${bar.name} holds still while the screens change`, async ({ page }) => {
    await page.setViewportSize(bar.size);
    await open(page, "/up-next");
    const chrome = bar.named ? page.locator("nav.phone-tab-bar") : page.locator("aside");
    const box = (await chrome.boundingBox())!;

    await freezeTransition(page, { atMs: 60 });
    await bar.link(page, "/library").click();
    await waitForFrozen(page);
    expect(await runningTransition(page)).not.toEqual([]);
    expect((await slideOffsets(page)).leaving).toHaveLength(screensSliding);
    await page.mouse.move(bar.size.width - 1, 1);
    if (!bar.named) {
      // The marker is already on the tab gone to: it jumps rather than travels.
      const marker = await page.locator("aside [data-selection-fill]").boundingBox();
      const link = await bar.link(page, "/library").boundingBox();
      expect(marker).toEqual(link);
    }
    const during = await page.screenshot({ clip: box });

    await releaseTransition(page);
    await settled(page);
    await expect(heading(page, "Library")).toBeVisible();
    const after = await page.screenshot({ clip: box });

    // The bars are frosted at 95%, so a trace of what is behind them shows through; a
    // screen passing over one would be far past that.
    expect(await furthestPixel(during, after), `${bar.name} during the change`).toBeLessThan(24);
  });
}

test("the browser's back mid-slide goes back at once, with no slide", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await recordTransitions(page);
  await open(page, "/up-next");

  await freezeTransition(page, { atMs: 60 });
  await barLink(page, "/library").click();
  await waitForFrozen(page);
  expect((await slideOffsets(page)).arriving).toHaveLength(1);
  await expect(page).toHaveURL(/\/library$/);
  const before = (await transitions(page)).length;

  await page.goBack();
  await expect(page).toHaveURL(/\/up-next$/);
  await expect(titleLink(page)).toBeVisible();
  await settled(page);

  expect((await transitions(page)).slice(before).flat().join()).not.toContain("slide-");
});

test("a back press whose walk never happens moves nothing and leaves the screen usable", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await recordTransitions(page);
  await open(page, "/you");
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(heading(page, "Settings")).toBeVisible();
  await settled(page);

  await page.evaluate(() => {
    const walk = history.back.bind(history);
    history.back = () => {
      history.back = walk;
    };
  });
  // Kept by the page itself, so a slow machine can't look too late to see the mark.
  await page.evaluate(() => {
    new MutationObserver(() => {
      const mark = document.documentElement.dataset.appBack;
      if (mark) document.body.dataset.marked = mark;
    }).observe(document.documentElement, { attributeFilter: ["data-app-back"] });
  });
  await backButton(page, "You").click();
  // The setup: the button marked the document for its walk.
  await expect(page.locator("body")).toHaveAttribute("data-marked", "slide-back");
  // The mark goes once the walk's limit passes, however long that takes here.
  await expect(page.locator("html")).not.toHaveAttribute("data-app-back", /.*/, {
    timeout: 15_000,
  });
  await expect(page.locator("html")).not.toHaveAttribute("data-app-drawn", /.*/);
  await expect(heading(page, "Settings")).toBeVisible();
  await settled(page);
  const before = (await transitions(page)).length;

  await page.goBack();
  await expect(heading(page, YOU)).toBeVisible();
  await settled(page);

  expect((await transitions(page)).slice(before).flat().join()).not.toContain("slide-");

  // And the next screen change is an ordinary one.
  await barLink(page, "/library").click();
  await expect(heading(page, "Library")).toBeVisible();
});

/* ── The browser's back while a screen is still arriving (#824) ── */

/** A new account with two shows on a list, so that one can be moved by hand. */
async function seedHandList() {
  const session = await seedFixtureSession();
  const shows: SeededTitle[] = [];
  for (const name of ["Heat", "Ronin"]) {
    shows.push(await seedShowWithSeason(session.userId, { name, episodes: 1, watched: [] }));
  }
  let id = "";
  await onDatabase(async (db) => {
    const [list] = await db
      .insert(schema.list)
      .values({ userId: session.userId, name: "By hand" })
      .returning({ id: schema.list.id });
    id = list.id;
    for (const [index, seeded] of shows.entries()) {
      const [entry] = await db
        .select()
        .from(schema.libraryEntry)
        .where(eq(schema.libraryEntry.id, seeded.libraryEntryId));
      await db.insert(schema.listMembership).values({
        userId: session.userId,
        listId: id,
        titleId: entry.titleId,
        position: index + 1,
      });
    }
  });
  return { session, path: `/lists/${id}` };
}

const handles = (page: Page) => page.getByRole("button", { name: /^Reorder / });
const movedFirst = (page: Page) => page.getByRole("button", { name: /^Reorder Ronin, position 1 / });
const navLink = (page: Page, name: string) =>
  page.getByRole("link", { name, exact: true }).filter({ visible: true });

/** Its own list, open in its rows, in a window `size` of `browser`. */
async function openHandList(browser: Browser, size: { width: number; height: number }) {
  const { session, path: at } = await seedHandList();
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    storageState: toStorageState(session) as { cookies: Cookie[]; origins: [] },
    viewport: size,
  });
  const page = await context.newPage();
  await open(page, at);
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(handles(page)).toHaveCount(2);
  return { context, page, list: new RegExp(`${at}$`) };
}

/** Every view transition stays where it is while the returned style is there. By the stylesheet: `freezeTransition` asks `document.getAnimations()`, which crashes
 *  WebKit (#813). */
const holdTransitions = (page: Page) =>
  page.addStyleTag({
    content: `::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) {
      animation-play-state: paused !important;
    }`,
  });

/**
 * Marks `<html>` when the running change is over (`data-over`), and when React asks to be told
 * that (`data-held`), which is it holding a commit back until then.
 */
const watchChange = (page: Page) =>
  page.evaluate(async () => {
    const change = (document as unknown as { __reactViewTransition: ViewTransition })
      .__reactViewTransition;
    await change.ready;
    const { finished } = change;
    const then = finished.then.bind(finished);
    void then(() => (document.documentElement.dataset.over = ""));
    finished.then = ((...args: Parameters<typeof then>) => {
      document.documentElement.dataset.held = "";
      return then(...args);
    }) as typeof finished.then;
  });

/**
 * Waits for the change `watchChange` saw to be over, which paused animations never are on their
 * own, and then lets later changes run: the screen gone back to may still arrive with a fade.
 */
async function overThenLetGo(page: Page, style: Awaited<ReturnType<typeof holdTransitions>>) {
  await expect(page.locator("html")).toHaveAttribute("data-over", "");
  await style.evaluate((element) => (element as Element).remove());
}

/** Whether a change of screen is running: React's own note of it, until it is over. */
const changing = (page: Page) =>
  page.evaluate(
    () => (document as { __reactViewTransition?: unknown }).__reactViewTransition != null,
  );

for (const engine of ["Chromium", "WebKit"] as const) {
  for (const size of [PHONE, { width: 1280, height: 800 }]) {
    test(`${engine} at ${size.width}: the browser's back, after a save is answered mid-change, shows the list at its own address`, async ({
      browser,
    }) => {
      test.skip(engine === "WebKit" && !existsSync(webkit.executablePath()), "no WebKit here");
      const own = engine === "WebKit" ? await webkit.launch() : browser;
      const { context, page, list } = await openHandList(own, size);

      let save!: () => void;
      const saved = new Promise<void>((resolve) => (save = resolve));
      let arrive!: () => void;
      const arrived = new Promise<void>((resolve) => (arrive = resolve));
      let libraryReads = 0;
      let saves = 0;
      await page.route("**/*", async (route) => {
        const request = route.request();
        const headers = request.headers();
        if (request.method() === "POST" && headers["next-action"]) {
          saves += 1;
          await saved;
        } else if (
          new URL(request.url()).pathname === "/library" &&
          headers["rsc"] === "1" &&
          !headers["next-router-prefetch"] &&
          ++libraryReads === 1
        ) {
          // Library is still arriving, so the save's answer is all that can be held back.
          await arrived;
        }
        await route.fallback();
      });

      await page.getByRole("button", { name: /^Reorder Heat,/ }).press("ArrowDown");
      await expect.poll(() => saves).toBe(1);
      const style = await holdTransitions(page);
      await navLink(page, "Library").click();
      await expect(page).toHaveURL(/\/library$/);
      await expect.poll(() => changing(page)).toBe(true);

      await watchChange(page);
      await expect(page.locator("html")).not.toHaveAttribute("data-held", /.*/);
      save();
      await expect(page.locator("html")).toHaveAttribute("data-held", /.*/);
      expect(await changing(page)).toBe(true);

      await page.goBack();
      await overThenLetGo(page, style);
      await expect(page).toHaveURL(list);
      await expect(movedFirst(page)).toBeVisible();
      arrive();
      await expect.poll(() => changing(page)).toBe(false);
      await expect(page).toHaveURL(list);
      await expect(movedFirst(page)).toBeVisible();
      await expect(heading(page, "Library")).toBeHidden();

      // The list's entry is as it was: Forward is Library, and Back the list again.
      await page.goForward();
      await expect(page).toHaveURL(/\/library$/);
      await expect(heading(page, "Library")).toBeVisible();
      await page.goBack();
      await expect(page).toHaveURL(list);
      await expect(movedFirst(page)).toBeVisible();

      await context.close();
      if (own !== browser) await own.close();
    });
  }
}

test("a back pressed before the change is ready ends on the list", async ({ browser }) => {
  const { context, page, list } = await openHandList(browser, PHONE);

  // The next transition's screen is drawn, and Back is pressed before it can be ready.
  await page.evaluate(() => {
    const start = document.startViewTransition;
    const own = document as unknown as { startViewTransition: unknown };
    own.startViewTransition = (change: { update: () => unknown; types?: string[] }) => {
      own.startViewTransition = start;
      let ready = false;
      const transition = start.call(document, {
        ...change,
        update: async () => {
          await change.update();
          const heard = new Promise((resolve) =>
            window.addEventListener("popstate", resolve, { once: true }),
          );
          history.back();
          await heard;
          document.documentElement.dataset.backBeforeReady = String(!ready);
        },
      });
      transition.ready.then(
        () => (ready = true),
        () => {},
      );
      return transition;
    };
  });
  await navLink(page, "Library").click();

  await expect(page.locator("html")).toHaveAttribute("data-back-before-ready", "true");
  await expect(page).toHaveURL(list);
  await expect.poll(() => changing(page)).toBe(false);
  await expect(page).toHaveURL(list);
  await expect(handles(page)).toHaveCount(2);
  await page.goForward();
  await expect(heading(page, "Library")).toBeVisible();
  await context.close();
});

test("two quick backs, the first mid-change, end on the first screen", async ({ browser }) => {
  const { context, page, list } = await openHandList(browser, PHONE);
  await navLink(page, "Library").click();
  await expect(heading(page, "Library")).toBeVisible();
  await expect.poll(() => changing(page)).toBe(false);

  const style = await holdTransitions(page);
  await navLink(page, "You").click();
  await expect(page).toHaveURL(/\/you$/);
  await expect.poll(() => changing(page)).toBe(true);
  await watchChange(page);
  await page.goBack();
  await page.goBack();

  await overThenLetGo(page, style);
  await expect(page).toHaveURL(list);
  await expect.poll(() => changing(page)).toBe(false);
  await expect(page).toHaveURL(list);
  await expect(handles(page)).toHaveCount(2);
  await page.goForward();
  await expect(heading(page, "Library")).toBeVisible();
  await page.goForward();
  await expect(heading(page, YOU)).toBeVisible();
  await context.close();
});

test("with reduced motion nothing slides, and every screen still arrives", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(PHONE);
  await recordTransitions(page);
  await open(page, "/up-next");

  await barLink(page, "/library").click();
  await expect(heading(page, "Library")).toBeVisible();
  await settled(page);

  const drawn = (await transitions(page)).flat();
  // The setup: the change was one that slides for a reader who hasn't asked.
  expect(drawn.join()).toContain("slide-in");
  expect(drawn.filter((one) => !one.endsWith(":0"))).toEqual([]);
});
