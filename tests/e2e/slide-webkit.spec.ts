import { existsSync } from "node:fs";

import { devices, expect, test, webkit, type Browser, type Page } from "@playwright/test";
import sharp from "sharp";

import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #871: two faults Safari's engine has and Chromium hasn't. `navigation-motion.spec.ts`
 * has the slide's other rules.
 */

interface Change {
  /** The arriving `main`'s `view-transition-name`. */
  arriving?: string;
  /** Where the page was scrolled to when the new screen had been captured. */
  readyY?: number;
}
declare global {
  interface Window {
    __change?: Change;
    __popY?: number;
    /** Where the page was scrolled to at the last press. */
    __leftY?: number;
  }
}

const W = 390;
let session: Awaited<ReturnType<typeof seedFixtureSession>>;

test.beforeAll(async () => {
  session = await seedFixtureSession();
  for (let at = 0; at < 5; at += 1) {
    await seedShowWithSeason(session.userId, { episodes: 4, watched: [1] });
  }
});

test.skip(
  !existsSync(webkit.executablePath()),
  "WebKit isn't installed here: `npx playwright install webkit` installs it.",
);

async function phone(baseURL: string): Promise<{ own: Browser; page: Page }> {
  const own = await webkit.launch();
  const context = await own.newContext({
    ...devices["iPhone 13"],
    viewport: { width: W, height: 844 },
    reducedMotion: "no-preference",
    baseURL,
    storageState: toStorageState(session) as never,
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    document.addEventListener("click", () => (window.__leftY = window.scrollY), true);
    // On the prototype: a growing poster takes the document's own property away and deletes it.
    const start = Document.prototype.startViewTransition;
    Document.prototype.startViewTransition = function (this: Document, asked: never) {
      const change: Change = (window.__change = {});
      const given = asked as unknown as { update: () => unknown };
      const drawing = (draw: () => unknown) => async () => {
        await draw();
        change.arriving = [...document.querySelectorAll<HTMLElement>("main")].find((main) =>
          main.checkVisibility(),
        )!.style.viewTransitionName;
      };
      const transition = start.call(
        document,
        (typeof given === "function"
          ? drawing(given)
          : { ...given, update: drawing(given.update) }) as never,
      );
      transition.ready.then(
        () => (change.readyY = window.scrollY),
        () => {},
      );
      return transition;
    } as never;
  });
  await page.goto("/up-next");
  await page.waitForLoadState("networkidle");
  return { own, page };
}

/** The slide, stopped this far in. */
const stopped = (atMs: number) =>
  `::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) {
     animation-delay: -${atMs}ms !important; animation-play-state: paused !important; }`;

/** Marks the screen on show, and no later one, with a red stripe from `at` pixels across. */
async function stripe(page: Page, at: number): Promise<void> {
  await page.evaluate((left) => {
    document.querySelector("style[data-stripe]")?.remove();
    for (const old of document.querySelectorAll("main[data-old]")) old.removeAttribute("data-old");
    [...document.querySelectorAll("main")]
      .find((main) => main.checkVisibility())!
      .setAttribute("data-old", "");
    const style = document.createElement("style");
    style.dataset.stripe = "";
    style.textContent = `main[data-old] { position: relative }
      main[data-old]::after { content: ""; position: absolute; inset: 0 auto 0 ${left}px;
        width: 8px; background: rgb(255, 0, 0); z-index: 99 }`;
    document.head.append(style);
  }, at);
}

/** Where the stripe is in a picture of the page, or `null`. */
async function stripeAt(page: Page): Promise<number | null> {
  const { data, info } = await sharp(await page.screenshot({ scale: "css" }))
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let x = 0; x < info.width; x += 1) {
    let red = 0;
    for (let y = 0; y < info.height; y += 1) {
      const at = (y * info.width + x) * info.channels;
      // WebKit draws pure red a little off it.
      if (data[at] > 200 && data[at + 1] < 100 && data[at + 2] < 100) red += 1;
    }
    if (red > 100) return x;
  }
  return null;
}

/* Three moves the same way and then one back: WebKit drew the first right, and no later one
   whose leaving animation had the name the last change's had. */
test("in WebKit, the screen left slides out beside the one arriving, move after move", async ({
  baseURL,
}) => {
  const { own, page } = await phone(baseURL!);
  try {
    const moves = [
      { to: "/coming-up", way: 1, from: 400 },
      { to: "/library", way: 1, from: 0 },
      { to: "/you", way: 1, from: 0 },
      { to: "/library", way: -1, from: 0 },
    ];
    for (const [nth, { to, way, from }] of moves.entries()) {
      await page.evaluate((y) => window.scrollTo(0, y), from);
      expect(await page.evaluate(() => window.scrollY), "the setup's scroll").toBe(from);
      // Where it can be seen through the samples, whichever way the screen goes.
      const mark = way === 1 ? 300 : 80;
      await stripe(page, mark);
      await page.evaluate(() => (window.__change = undefined));
      const style = await page.addStyleTag({ content: stopped(20) });
      await page.locator(`nav.phone-tab-bar a[href="${to}"]`).tap();
      await page.waitForFunction(() => window.__change?.readyY !== undefined);
      const atMs = 45;
      await style.evaluate((node, css) => (node.textContent = css), stopped(atMs));
      const arriving = await page.evaluate(() =>
        parseFloat(
          getComputedStyle(
            document.documentElement,
            `::view-transition-new(${window.__change!.arriving})`,
          ).translate,
        ),
      );
      expect(Math.abs(arriving), "the arriving screen is part-way").toBeGreaterThan(20);
      expect(Math.abs(arriving)).toBeLessThan(100);
      // Beside the arriving one: a screen's width from it, on the side it came from.
      const expected = mark + (arriving / 100) * W - way * W;
      await expect
        .poll(async () => Math.abs(((await stripeAt(page)) ?? Infinity) - expected), {
          message: `move ${nth + 1}, to ${to}: the screen left, as drawn`,
        })
        .toBeLessThanOrEqual(2);
      await style.evaluate((node) => (node as HTMLElement).remove());
      await page.waitForFunction(
        () =>
          (document as { __reactViewTransition?: unknown }).__reactViewTransition == null,
      );
    }
  } finally {
    await own.close();
  }
});

test("in WebKit, back from a title draws a scrolled Tonight at its place from the first frame", async ({
  baseURL,
}) => {
  const { own, page } = await phone(baseURL!);
  try {
    const row = page.locator('main a[href^="/titles/"]:visible').last();
    const back = page.getByRole("link", { name: "Back to Tonight" });
    const toTitle = async () => {
      await page.evaluate(() => window.scrollTo(0, 500));
      await row.scrollIntoViewIfNeeded();
      await row.tap();
      await expect(back).toBeVisible();
      // Read at the press: the tap itself may scroll, to get the row clear of the bar.
      const left = await page.evaluate(() => window.__leftY!);
      expect(left, "Tonight was left scrolled").toBeGreaterThan(200);
      await page.waitForLoadState("networkidle");
      expect(await page.evaluate(() => window.scrollY), "the title's page starts at its top").toBe(0);
      return left;
    };

    // The app's own back button, which starts a change of screen.
    let left = await toTitle();
    await page.evaluate(() => (window.__change = undefined));
    await back.tap();
    await page.waitForFunction(() => window.__change?.readyY !== undefined);
    expect(await page.evaluate(() => window.__change!.readyY)).toBe(left);
    await expect(row).toBeVisible();

    // The browser's, which starts none: its first frame is the next one after `popstate`.
    left = await toTitle();
    await page.evaluate(() =>
      window.addEventListener(
        "popstate",
        () => requestAnimationFrame(() => (window.__popY = window.scrollY)),
        { once: true },
      ),
    );
    await page.goBack();
    await page.waitForFunction(() => window.__popY !== undefined);
    expect(await page.evaluate(() => window.__popY)).toBe(left);
  } finally {
    await own.close();
  }
});
