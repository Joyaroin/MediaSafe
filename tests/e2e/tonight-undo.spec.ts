import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";

import {
  devices,
  expect,
  test,
  webkit,
  type BrowserContext,
  type Page,
  type Route,
} from "@playwright/test";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * *Undo* on Tonight is the app's shared message, and never covers the pick's buttons (issue
 * #770, spec #722 §8). `tests/undo-place.test.ts` sweeps the rule; this holds the page to it,
 * with the focus, and with what each *Undo* leaves behind.
 *
 * The page's clock is stopped, so a hold and the message's six seconds pass when a test says
 * so. With `UNDO_SHEET` set to an external directory, it saves the pictures there.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/** `HOLD_MS`, `up-next-card.tsx`. */
const HOLD_MS = 1_200;
/** `--dur-travel`: how long the next card takes to rise. */
const RISE_MS = 420;
const DAY = 24 * 60 * 60 * 1000;

interface Size {
  readonly width: number;
  readonly height: number;
}

/** Shows with their first episode watched, most recently first: the pick, then the rows. */
async function signIn(
  context: BrowserContext,
  shows: readonly { readonly episodes: number; readonly name?: string }[],
): Promise<SeededTitle[]> {
  const session = await seedFixtureSession();
  const seeded: SeededTitle[] = [];
  for (const [at, show] of shows.entries()) {
    seeded.push(
      await seedShowWithSeason(session.userId, {
        ...show,
        watched: [1],
        watchedAt: new Date(Date.now() - (at + 1) * DAY),
      }),
    );
  }
  await context.addCookies(toStorageState(session).cookies as never);
  return seeded;
}

async function openStopped(page: Page, url = "/up-next") {
  await page.clock.install();
  await page.goto(url);
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

const isAction = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/** Holds every write from here until the test lets it go. */
async function holdWrites(page: Page) {
  const held: Route[] = [];
  await page.route("**/*", (route) => {
    if (!isAction(route)) return route.fallback();
    held.push(route);
  });
  const next = async () => {
    await expect.poll(() => held.length).toBeGreaterThan(0);
    return held.shift()!;
  };
  return {
    held,
    async land() {
      const route = await next();
      const answered = page.waitForResponse((response) => response.request() === route.request());
      await route.continue();
      await answered;
    },
    async lose() {
      await (await next()).abort();
    },
    release: () => page.unroute("**/*"),
  };
}

const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const markCard = (page: Page) => featured(page).getByRole("button", { name: /^Mark / });
const cardTick = (page: Page) => featured(page).locator("[data-held-tick]");
const rowOf = (page: Page, show: SeededTitle) =>
  page.locator("li", { has: page.getByRole("link", { name: new RegExp(show.titleName) }) });
const markRow = (page: Page, show: SeededTitle) =>
  rowOf(page, show).getByRole("button", { name: /^Mark / });
const rowTick = (page: Page, show: SeededTitle) =>
  rowOf(page, show).locator('[role="img"][data-row-action]');
const bar = (page: Page) => page.locator("[data-undo-bar]");
const undo = (page: Page) => bar(page).getByRole("button", { name: /^Undo/ });
const alerts = (page: Page) => page.getByRole("alert").filter({ hasText: "That did not save" });

/** Loses a save from each of these rows, leaving a failed save for each. */
async function loseSaves(page: Page, shows: readonly SeededTitle[]) {
  await page.route("**/*", (route) => (isAction(route) ? route.abort() : route.fallback()));
  for (const [at, show] of shows.entries()) {
    /* By keyboard: the failed saves lie over the rows. */
    await markRow(page, show).press("Enter");
    await expect(alerts(page)).toHaveCount(at + 1);
    await page.clock.runFor(HOLD_MS);
  }
  await page.unroute("**/*");
}

async function dismissTo(page: Page, count: number) {
  while ((await alerts(page).count()) > count) {
    const before = await alerts(page).count();
    await alerts(page).first().getByRole("button", { name: "Dismiss" }).press("Enter");
    /* The toast leaves on a transition, and its node goes when that ends. */
    await expect(alerts(page)).toHaveCount(before - 1);
  }
}

/** Where the message stands and what it covers, as drawn. */
function drawn(page: Page) {
  return page.evaluate(() => {
    const message = document.querySelector<HTMLElement>("[data-undo-bar]")!;
    const button = message.querySelector("button")!;
    const row = [...document.querySelectorAll<HTMLElement>("[data-pick-actions]")].find(
      (one) => one.offsetHeight > 0,
    );
    const saves = document.querySelector<HTMLElement>('[aria-label="Failed saves"]');
    const banner = document.querySelector<HTMLElement>("[data-offline-banner]")!;
    const box = message.getBoundingClientRect();
    const shares = (element: Element | null | undefined) => {
      if (!element || element.getClientRects().length === 0) return false;
      const other = element.getBoundingClientRect();
      return (
        box.left < other.right && other.left < box.right &&
        box.top < other.bottom && other.top < box.bottom
      );
    };
    const press = button.getBoundingClientRect();
    return {
      at: message.dataset.at ?? "shared",
      top: box.top,
      left: box.left,
      width: box.width,
      bottom: box.bottom,
      wholly:
        box.left >= 0 && box.top >= 0 &&
        box.right <= window.innerWidth && box.bottom <= window.innerHeight,
      pressable: button.contains(
        document.elementFromPoint(press.x + press.width / 2, press.y + press.height / 2),
      ),
      coversButtons: shares(row),
      rowBottom: row?.getBoundingClientRect().bottom,
      coversSaves: shares(saves),
      coversBanner: shares(banner),
      banner: banner.getBoundingClientRect().height,
    };
  });
}

const CLEAR = {
  wholly: true,
  pressable: true,
  coversButtons: false,
  coversSaves: false,
  coversBanner: false,
};

/** Holds the message to the rule as the page stands, and says where it is. */
async function clearNow(page: Page, when: string) {
  await expect(async () => {
    expect(await drawn(page), when).toMatchObject(CLEAR);
  }).toPass({ timeout: 15_000 });
  const now = await drawn(page);
  if (now.at === "top") expect(now.top).toBeCloseTo(12, 0);
  return now.at;
}

/**
 * Resizes the one page through `sizes` with `count` failed saves, and holds each to the rule.
 * A resize works the place out again, whatever came before it: what else must do so has a test
 * below that never resizes.
 */
async function expectClear(page: Page, sizes: readonly Size[], count: number, when: string) {
  const places: string[] = [];
  for (const size of sizes) {
    await page.setViewportSize(size);
    places.push(await clearNow(page, `${when}, ${size.width}×${size.height}, ${count} saves`));
  }
  return places;
}

/** Takes the watch back and waits for the answer, so that leaving the page cannot drop it. */
async function undoAndSave(page: Page) {
  const saved = page.waitForResponse((response) => response.request().method() === "POST");
  await undo(page).press("Enter");
  await saved;
}

async function picture(page: Page, name: string) {
  const folder = process.env.UNDO_SHEET;
  if (folder === undefined) return;
  mkdirSync(folder, { recursive: true });
  await page.screenshot({ path: path.join(folder, `${name}.png`) });
}

/** Back to Tonight by the tab bar. React shows a streamed screen on a timer, which this
 *  page's stopped clock holds. */
async function backToTonight(page: Page) {
  await page
    .getByRole("navigation", { name: "Primary" })
    .filter({ visible: true })
    .getByRole("link", { name: "Tonight" })
    .press("Enter");
  await expect(async () => {
    await page.clock.runFor(100);
    await expect(featured(page)).toBeVisible({ timeout: 100 });
  }).toPass();
}

// ── Its place ────────────────────────────────────────────────────────────────────────

const PHONES: readonly Size[] = [360, 390, 430].flatMap((width) =>
  [664, 740, 844].map((height) => ({ width, height })),
);
const SIZES: readonly Size[] = [...PHONES, { width: 1024, height: 600 }, { width: 1360, height: 900 }];

/**
 * Three ways a message comes to be on Tonight — a save that lands during the hold, one that
 * lands after it, and one carried over from a title's page — and two title lengths after
 * Not tonight. Each is resized through `sizes`.
 */
async function sweep(page: Page, context: BrowserContext, sizes: readonly Size[]) {
  const [pick, ...rest] = await signIn(context, [
    { episodes: 12, name: "Severance and a longer name than most shows have" },
    { episodes: 4, name: "The Bear" },
    { episodes: 4, name: "Slow Horses" },
    ...Array.from({ length: 5 }, () => ({ episodes: 4 })),
  ]);
  const lost = rest.slice(2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(sizes[0]);
  const seen = new Set<string>();

  for (const when of ["during the hold", "after the hold", "carried over"] as const) {
    await page.setViewportSize({ width: 390, height: 844 });
    if (when === "carried over") {
      await openStopped(page, `/titles/${rest[0].libraryEntryId}`);
    } else {
      await openStopped(page);
    }
    await loseSaves(page, when === "carried over" ? [] : lost);
    if (when === "carried over") {
      await page
        .getByRole("button", { name: /^Mark Season 1, Episode 2 — .* watched$/ })
        .first()
        .press("Enter");
      await expect(bar(page)).toContainText(rest[0].titleName);
      await backToTonight(page);
    } else if (when === "during the hold") {
      await markCard(page).press("Enter");
      await expect(bar(page)).toContainText(pick.titleName);
      await expect(cardTick(page)).toHaveCount(1);
    } else {
      const writes = await holdWrites(page);
      /* The one marked above is on its next episode now, or its title has moved. */
      await markCard(page).press("Enter");
      await expect(cardTick(page)).toHaveCount(1);
      await page.clock.runFor(HOLD_MS);
      await expect(cardTick(page)).toHaveCount(0);
      await expect(bar(page)).toHaveCount(0);
      await writes.land();
      await expect(bar(page)).toHaveCount(1);
      await writes.release();
    }

    for (const count of when === "carried over" ? [0] : [5, 1, 0]) {
      await dismissTo(page, count);
      for (const place of await expectClear(page, sizes, count, when)) seen.add(place);
    }
  }
  const [longPick, shortPick, , ...putAwayLost] = await signIn(context, [
    { episodes: 4, name: "Severance and a longer name than most shows have" },
    { episodes: 4, name: "The Bear" },
    { episodes: 4, name: "Slow Horses" },
    ...Array.from({ length: 5 }, () => ({ episodes: 4 })),
  ]);
  await page.setViewportSize({ width: 390, height: 844 });
  await openStopped(page);
  await loseSaves(page, putAwayLost);
  for (const show of [longPick, shortPick]) {
    const skip = featured(page).getByRole("button", { name: "Not tonight", exact: true });
    await expect(featured(page)).toContainText(show.titleName);
    /* It ignores a press for as long as the last one's card takes to rise. */
    await page.clock.runFor(RISE_MS);
    await expect(skip).toBeEnabled();
    await skip.press("Enter");
    await expect(bar(page)).toContainText(show.titleName);
    await expect(bar(page)).toContainText("Put away until tomorrow");
    for (const count of show === longPick ? [5, 1, 0] : [0]) {
      await dismissTo(page, count);
      await expect(featured(page).locator("[data-pick-actions] button")).toHaveCount(2);
      for (const place of await expectClear(page, sizes, count, "after Not tonight")) seen.add(place);
    }
  }
  /* The setup: the message was in each of its places somewhere. */
  expect([...seen].sort()).toEqual(["shared", "top"]);
}

test("Undo is clear of the pick's buttons and the failed saves at every size", async ({
  page,
  context,
}) => {
  test.setTimeout(240_000); // A limit that only stops a hang.
  await sweep(page, context, SIZES);
});

test("in WebKit, Undo is clear of the pick's buttons across the sweep", async ({ baseURL }) => {
  test.skip(
    !existsSync(webkit.executablePath()),
    "WebKit isn't installed here: `npx playwright install webkit` installs it.",
  );
  test.setTimeout(240_000); // A limit that only stops a hang.
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({
      ...devices["Desktop Safari"],
      baseURL,
      storageState: { cookies: [], origins: [] },
    });
    await sweep(await context.newPage(), context, SIZES);
  } finally {
    await browser.close();
  }
});

/* A phone where the shared place, with no failed saves, is over the pick's buttons, and one
   where it is just under them. */
const OVER: Size = { width: 390, height: 664 };
const UNDER: Size = { width: 390, height: 940 };

test("with no resize, dismissing failed saves never lets Undo down onto the pick's buttons", async ({
  page,
  context,
}) => {
  const [, ...rows] = await signIn(context, Array.from({ length: 7 }, () => ({ episodes: 4 })));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(OVER);
  await openStopped(page);
  await loseSaves(page, rows.slice(0, 5));
  await markCard(page).press("Enter");
  await expect(bar(page)).toHaveCount(1);
  /* The setup: the failed saves hold it over the buttons, in its shared place. */
  expect(await clearNow(page, "5 saves")).toBe("shared");

  for (const count of [4, 3, 2, 1, 0]) {
    await dismissTo(page, count);
    const at = await clearNow(page, `dismissed to ${count}`);
    if (count === 0) expect(at).toBe("top");
  }
});

test("with no resize, a message carried over to Tonight is clear of the pick's buttons", async ({
  page,
  context,
}) => {
  const [, show] = await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await page.setViewportSize(OVER);
  await openStopped(page, `/titles/${show.libraryEntryId}`);
  await page
    .getByRole("button", { name: /^Mark Season 1, Episode 2 — .* watched$/ })
    .first()
    .press("Enter");
  await expect(bar(page)).toContainText(show.titleName);
  expect((await drawn(page)).at).toBe("shared");

  await backToTonight(page);
  expect(await clearNow(page, "carried over")).toBe("top");
});

test("with no resize, the pick's buttons moving down the page send Undo to the top", async ({
  page,
  context,
}) => {
  await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await page.setViewportSize(UNDER);
  await openStopped(page);
  await markCard(page).press("Enter");
  await expect(bar(page)).toHaveCount(1);
  expect(await clearNow(page, "before")).toBe("shared");

  const shared = await drawn(page);
  const extra = shared.top - shared.rowBottom! + 16;
  expect(extra).toBeGreaterThan(16);
  await featured(page).evaluate((card, height) => {
    const above = document.createElement("div");
    above.style.height = `${height}px`;
    card.before(above);
  }, extra);
  expect(await clearNow(page, "moved down")).toBe("top");
  expect((await drawn(page)).rowBottom! - shared.rowBottom!).toBeCloseTo(extra, 1);
});

/** Counts what changes in the page's body from here on, which would have *Undo* placed again:
 *  once the mark's save and its render are in, nothing does. */
async function watchBody(page: Page) {
  await page.evaluate(() => {
    const seen = window as unknown as { changes: string[] };
    seen.changes = [];
    new MutationObserver((all) => {
      for (const { target } of all) seen.changes.push((target as Element).outerHTML?.slice(0, 200));
    }).observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", () => seen.changes.push("resize"));
  });
  const changes = () =>
    page.evaluate(() => (window as unknown as { changes: string[] }).changes.splice(0));
  /* Quiet for a second: the page's own clock is stopped, so what is left is what is on its way. */
  await expect(async () => {
    await changes();
    await page.waitForTimeout(1_000);
    expect(await changes()).toEqual([]);
  }).toPass();
  return changes;
}

/* WebKit can say *resize* before the card and the stack take their new heights, and says nothing
   after: about 1 resize in 400. A style of the page's head changes both with no event at all. */
test("with no resize event, a card that grows late sends Undo to the top", async ({
  page,
  context,
}) => {
  await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await page.setViewportSize(UNDER);
  await openStopped(page);
  await markCard(page).press("Enter");
  await expect(bar(page)).toHaveCount(1);
  expect(await clearNow(page, "before")).toBe("shared");
  const shared = await drawn(page);
  const changes = await watchBody(page);
  const grown = (await featured(page).boundingBox())!.height + shared.top - shared.rowBottom! + 16;

  await page.addStyleTag({ content: `[data-featured] { min-height: ${grown}px !important; }` });
  expect(await clearNow(page, "the card grew")).toBe("top");
  expect(await changes()).toEqual([]);
  expect((await drawn(page)).rowBottom).toBeGreaterThan(shared.top);
});

const roomIs = (px: number) => `.message-stack { --message-room: ${px}px !important; }`;

test("with no resize event, failed saves given more room late don't push Undo onto the buttons", async ({
  page,
  context,
}) => {
  const [, ...rows] = await signIn(context, Array.from({ length: 7 }, () => ({ episodes: 4 })));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize(UNDER);
  await openStopped(page);
  /* The stack as it is before the window's new height reaches it: all of it under the row. */
  const under = await page.evaluate(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
    const tabs = document.querySelector("nav.phone-tab-bar")!.getBoundingClientRect().top;
    return tabs - document.querySelector("[data-pick-actions]")!.getBoundingClientRect().bottom;
  });
  const stack = await page.addStyleTag({ content: roomIs(under - 8) });
  await loseSaves(page, rows.slice(0, 5));
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await markCard(page).press("Enter");
  await expect(bar(page)).toHaveCount(1);
  expect(await clearNow(page, "before")).toBe("shared");

  /* With the room to come, the shared place is over the buttons. */
  const changes = await watchBody(page);
  await stack.evaluate((style, to) => void (style.textContent = to), roomIs(under + 24));
  await clearNow(page, "the failed saves grew");
  expect(await changes()).toEqual([]);
});

test("a window that only gets shorter, as when a browser's bar shows, sends Undo to the top", async ({
  page,
  context,
}) => {
  await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await page.setViewportSize(UNDER);
  await openStopped(page);
  await markCard(page).press("Enter");
  await expect(bar(page)).toHaveCount(1);
  expect(await clearNow(page, "before")).toBe("shared");
  /* Where the row is in the page: the card has its full height at both sizes, so the window's
     height is all that changes. */
  const row = () =>
    page
      .locator("[data-pick-actions]")
      .filter({ visible: true })
      .evaluate((one) => one.getBoundingClientRect().top + window.scrollY);
  const before = await row();

  await page.setViewportSize({ width: UNDER.width, height: 800 });
  expect(await clearNow(page, "shorter")).toBe("top");
  expect(await row()).toBe(before);
});

test("the message goes under the offline message, stays put on a scroll, and leaves other screens alone", async ({
  page,
  context,
}) => {
  await signIn(context, [{ episodes: 6 }, { episodes: 4 }]);
  /* High enough that the shared place is over the buttons with the offline message up too,
     which pushes them down. */
  await page.setViewportSize({ width: 360, height: 800 });
  await openStopped(page);

  await markCard(page).click();
  await expect(bar(page)).toHaveCount(1);
  /* Once it has slid in: until then its button is above the screen. */
  expect(await clearNow(page, "marked")).toBe("top");
  const up = await drawn(page);

  /* A scroll is not a change of screen: it stays where the reader is aiming. */
  await page.mouse.wheel(0, 200);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  expect((await drawn(page)).top).toBe(up.top);
  await page.mouse.wheel(0, -1_000);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);

  await context.setOffline(true);
  await expect.poll(async () => (await drawn(page)).banner).toBeGreaterThan(0);
  await expect(async () => {
    const now = await drawn(page);
    expect(now).toMatchObject({ ...CLEAR, at: "top" });
    expect(now.top).toBeCloseTo(now.banner + 12, 2);
  }).toPass();
  await context.setOffline(false);
  await expect.poll(async () => (await drawn(page)).top).toBeCloseTo(12, 0);

  /* Another screen: the shared place, `12px` above the tabs. */
  await page
    .getByRole("navigation", { name: "Primary" })
    .filter({ visible: true })
    .getByRole("link", { name: "Library" })
    .click();
  await expect(featured(page)).toHaveCount(0);
  const tabs = (await page.locator("nav.phone-tab-bar").boundingBox())!;
  await expect.poll(async () => (await drawn(page)).at).toBe("shared");
  expect((await drawn(page)).bottom).toBeCloseTo(tabs.y - 12, 0);
});

test("at 360 × 664 offline, both buttons scroll clear and Not tonight Undo covers neither", async ({
  page,
  context,
}) => {
  const [first, next] = await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 360, height: 664 });
  await openStopped(page);
  await context.setOffline(true);
  await expect(page.locator("[data-offline-banner]")).toBeVisible();
  const gaps = () => featured(page).evaluate((node) => {
    const top = document.querySelector("nav.phone-tab-bar")!.getBoundingClientRect().top;
    return [...node.querySelectorAll("[data-pick-actions] button")]
      .map((button) => top - button.getBoundingClientRect().bottom);
  });
  expect(await gaps()).toHaveLength(2);
  await page.mouse.wheel(0, 70);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await expect.poll(async () => Math.min(...await gaps())).toBeGreaterThanOrEqual(0);
  await featured(page).getByRole("button", { name: "Not tonight", exact: true }).click();
  await expect(featured(page)).toContainText(next.titleName);
  await expect(bar(page)).toContainText(first.titleName);
  await expect(bar(page)).toContainText("Put away until tomorrow");
  await expect(async () => {
    expect(await drawn(page)).toMatchObject(CLEAR);
  }).toPass();
});

test("a quarter pixel of overlap with both buttons moves Undo to the top", async ({ page, context }) => {
  await signIn(context, [{ episodes: 4, name: "Lighthouse" }, { episodes: 4, name: "The Cove" }]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 1_000 });
  await openStopped(page);
  await featured(page).getByRole("button", { name: "Not tonight", exact: true }).press("Enter");
  await expect(bar(page)).toContainText("Put away until tomorrow");
  expect(await clearNow(page, "before")).toBe("shared");
  const row = featured(page).locator("[data-pick-actions]");
  await expect(row.getByRole("button")).toHaveCount(2);
  const measured = await row.evaluate((element: HTMLElement) => {
    const bar = document.querySelector<HTMLElement>("[data-undo-bar]")!;
    const before = bar.getBoundingClientRect().top;
    const padding = Number.parseFloat(getComputedStyle(bar).paddingTop);
    bar.style.paddingTop = `${padding + before - Math.floor(before) + 1.875}px`;
    const messageTop = bar.getBoundingClientRect().top;
    element.style.position = "relative";
    element.style.top = `${messageTop - element.getBoundingClientRect().bottom + 0.25}px`;
    const actualOverlap = element.getBoundingClientRect().bottom - messageTop;
    // The screen has changed, as when a different pick is drawn.
    element.append(document.createElement("span"));
    return { messageTop, actualOverlap };
  });
  expect(measured.actualOverlap).toBeCloseTo(0.25, 2);
  expect(measured.messageTop % 1).toBeCloseTo(0.125, 2);
  expect(await clearNow(page, `shared place overlaps by ${measured.actualOverlap}px`)).toBe("top");
});

// ── Undo ─────────────────────────────────────────────────────────────────────────────

/** What is where on Tonight: the card's title and each row's line. */
const places = (page: Page) =>
  page.evaluate(() => {
    const main = [...document.querySelectorAll("main")].find((one) => one.getClientRects().length > 0)!;
    return {
      card: main.querySelector("[data-featured] h2")?.textContent ?? null,
      line: main.querySelector("[data-featured] [data-pick-line] p")?.textContent ?? null,
      rows: [...main.querySelectorAll("li:not([data-closing])")].map(
        (row) => row.querySelector("a")?.getAttribute("aria-label") ?? "",
      ),
    };
  });

async function expectAsReloaded(page: Page) {
  await page.clock.runFor(HOLD_MS * 3);
  await page.waitForLoadState("networkidle");
  await expect(page.locator("li[data-closing]")).toHaveCount(0);
  const settled = await places(page);
  await page.clock.resume();
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Tonight" })).toBeVisible();
  await expect.poll(() => places(page)).toEqual(settled);
  return settled;
}

for (const where of ["the card was tossed", "the row closed", "the reader left"] as const) {
  test(`Undo after ${where} takes that watch back`, async ({ page, context }) => {
    /* Two episodes, so one press finishes the show. */
    const shows =
      where === "the row closed"
        ? [{ episodes: 4 }, { episodes: 2 }, { episodes: 4 }]
        : [{ episodes: 2 }, { episodes: 4 }];
    const seeded = await signIn(context, shows);
    const finished = seeded[where === "the row closed" ? 1 : 0];
    await page.setViewportSize({ width: 390, height: 844 });
    await openStopped(page);
    const before = await places(page);

    if (where === "the row closed") await markRow(page, finished).click();
    else await markCard(page).click();
    await expect(bar(page)).toContainText(finished.titleName);
    /* The hold, and the row's close after it, which this clock also drives. */
    await page.clock.runFor(HOLD_MS * 2);
    await expect(page.getByRole("link", { name: new RegExp(finished.titleName) })).toHaveCount(0);

    if (where === "the reader left") {
      await page
        .getByRole("navigation", { name: "Primary" })
        .filter({ visible: true })
        .getByRole("link", { name: "Library" })
        .click();
      await expect(featured(page)).toHaveCount(0);
    }
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.headers()["next-action"]) sent.push(request.url());
    });
    const saved = page.waitForResponse((response) => response.request().method() === "POST");
    await undo(page).press("Enter");
    await saved;
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByRole("main")).toBeFocused();
    expect(sent).toHaveLength(1);
    if (where === "the reader left") await backToTonight(page);

    await expect(page.getByRole("link", { name: new RegExp(finished.titleName) })).toHaveCount(1);
    expect(await expectAsReloaded(page)).toEqual(before);
  });
}

for (const ending of ["lands", "is lost"] as const) {
  test(`a row's Undo that ${ending} empties no tick slowly, as a lost save would`, async ({
    page,
    context,
  }) => {
    const [, show] = await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
    await openStopped(page);
    await markRow(page, show).click();
    await expect(bar(page)).toContainText(show.titleName);
    /* The setup: still in its hold, so the row is here to show its tick again. */
    await expect(rowTick(page, show)).toHaveCount(1);

    const writes = await holdWrites(page);
    /* Pressed twice before the page can redraw: one write. */
    await undo(page).evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect.poll(() => writes.held.length).toBe(1);
    const tick = markRow(page, show).locator(":scope > span");
    await expect(tick).toHaveCount(1);
    await expect(tick).not.toHaveClass(/tick-rewind/);
    if (ending === "lands") {
      await writes.land();
      await expect(markRow(page, show)).toBeEnabled();
      await expect(alerts(page)).toHaveCount(0);
    } else {
      await writes.lose();
      await expect(alerts(page)).toContainText(show.titleName);
    }
    await page.clock.runFor(100);
    await expect(page.locator("[data-row-action] .tick-rewind")).toHaveCount(0);
    await expect(bar(page)).toHaveCount(0);
  });
}

test("a save still on its way, and a lost one, show no Undo", async ({ page, context }) => {
  await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await openStopped(page);
  const writes = await holdWrites(page);

  await markCard(page).click();
  await expect.poll(() => writes.held.length).toBe(1);
  await expect(cardTick(page)).toHaveCount(1);
  await expect(bar(page)).toHaveCount(0);
  await page.clock.runFor(HOLD_MS);
  await expect(bar(page)).toHaveCount(0);

  await writes.lose();
  await expect(alerts(page)).toHaveCount(1);
  await expect(bar(page)).toHaveCount(0);
});

test("a save that lands after its row has gone still offers Undo, which takes it back", async ({
  page,
  context,
}) => {
  const [, row] = await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await openStopped(page);
  const before = await places(page);
  const writes = await holdWrites(page);

  await markRow(page, row).click();
  await expect.poll(() => writes.held.length).toBe(1);
  await page
    .getByRole("navigation", { name: "Primary" })
    .filter({ visible: true })
    .getByRole("link", { name: "Library" })
    .click();
  /* The setup: the row is gone, and its save still out. */
  await expect(rowOf(page, row)).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);

  await writes.land();
  await expect(bar(page)).toContainText(row.titleName);
  await writes.release();
  const saved = page.waitForResponse((response) => response.request().method() === "POST");
  await undo(page).press("Enter");
  await saved;

  await backToTonight(page);
  await expect(markRow(page, row)).toBeVisible();
  expect(await expectAsReloaded(page)).toEqual(before);
});

// ── Keyboard focus ───────────────────────────────────────────────────────────────────

const focusIsNowhere = (page: Page) =>
  page.evaluate(() => document.activeElement === document.body);

test("the keyboard stays on a row's tick through its hold, and goes on when the row closes", async ({
  page,
  context,
}) => {
  const [pick, first] = await signIn(context, [{ episodes: 4 }, { episodes: 4 }, { episodes: 4 }]);
  await openStopped(page);
  const writes = await holdWrites(page);

  await markRow(page, first).press("Enter");
  await expect(rowTick(page, first)).toBeFocused();
  expect(await rowTick(page, first).evaluate((tick) => tick.matches(":focus-visible"))).toBe(true);
  /* The hold ends with the save still out: the row stays, on its next episode. */
  await page.clock.runFor(HOLD_MS);
  await expect(markRow(page, first)).toBeFocused();

  /* The save lands, and the show just watched is the pick: its row closes. The pick that
     was is now the row under it. */
  await writes.land();
  await expect(featured(page)).toContainText(first.titleName);
  await expect(markRow(page, pick)).toBeFocused();
  expect(await focusIsNowhere(page)).toBe(false);
});

test("a row that closes with none under it hands the keyboard to the list's heading", async ({
  page,
  context,
}) => {
  const [pick, , last] = await signIn(context, [{ episodes: 4 }, { episodes: 4 }, { episodes: 4 }]);
  await openStopped(page);

  await markRow(page, last).press("Enter");
  await expect(rowTick(page, last)).toBeFocused();
  await expect(bar(page)).toContainText(last.titleName);
  await page.clock.runFor(HOLD_MS);

  await expect(rowOf(page, pick)).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 2, name: "Keep watching" })).toBeFocused();
});

test("the last row to close takes its list with it, and the keyboard goes to the screen's heading", async ({
  page,
  context,
}) => {
  const [, row] = await signIn(context, [{ episodes: 4 }, { episodes: 2 }]);
  await openStopped(page);
  const writes = await holdWrites(page);

  await markRow(page, row).press("Enter");
  await expect(rowTick(page, row)).toBeFocused();
  await page.clock.runFor(HOLD_MS);

  await expect(page.getByRole("heading", { level: 1, name: "Tonight" })).toBeFocused();
  /* The row's close, and with it the list's, which this clock also drives. */
  await page.clock.runFor(HOLD_MS);
  await expect(rowOf(page, row)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1, name: "Tonight" })).toBeFocused();
  await writes.lose();
});

test("a row's lost save gives the keyboard its tick back", async ({ page, context }) => {
  const [, row] = await signIn(context, [{ episodes: 4 }, { episodes: 4 }]);
  await openStopped(page);
  const writes = await holdWrites(page);

  await markRow(page, row).press("Enter");
  await expect(rowTick(page, row)).toBeFocused();
  await writes.lose();

  await expect(alerts(page)).toHaveCount(1);
  await expect(markRow(page, row)).toBeFocused();
});

// ── Pictures ─────────────────────────────────────────────────────────────────────────

test("pictures of the message in each of its places", async ({ page, context }) => {
  test.skip(process.env.UNDO_SHEET === undefined, "UNDO_SHEET names where to save them.");
  test.setTimeout(240_000);
  const [, , ...lost] = await signIn(context, [
    { episodes: 12, name: "Severance" },
    { episodes: 4 },
    { episodes: 4 },
    { episodes: 4 },
  ]);
  await page.emulateMedia({ reducedMotion: "reduce" });

  for (const theme of ["light", "dark"] as const) {
    for (const width of [390, 1280]) {
      const size = { width, height: width === 390 ? 844 : 800 };
      const name = `${theme}-${width}`;
      await page.emulateMedia({ reducedMotion: "reduce", colorScheme: theme });
      await page.setViewportSize(size);
      await openStopped(page);

      /* In the shared place: scrolled until the pick's buttons are above the message. */
      await page.mouse.wheel(0, 320);
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
      await markRow(page, lost[1]).press("Enter");
      await expect(bar(page)).toHaveCount(1);
      await page.clock.runFor(100);
      await picture(page, `${name}-bottom`);
      await undoAndSave(page);

      /* A short window, which has the buttons at the height of the shared place. At 1280 the
         message is beside them and stays; at 390 and 1024 it goes to the top. */
      for (const short of width === 390 ? ([390] as const) : ([1280, 1024] as const)) {
        const at = short === 1280 ? "shared" : "top";
        const shot = `${theme}-${short}-short-${at}`;
        await page.setViewportSize({ width: short, height: { 390: 664, 1024: 520, 1280: 600 }[short] });
        await openStopped(page);
        await markCard(page).click();
        await expect(bar(page)).toHaveCount(1);
        await expect.poll(async () => (await drawn(page)).at).toBe(at);
        await page.clock.runFor(100);
        await picture(page, shot);

        await context.setOffline(true);
        await expect.poll(async () => (await drawn(page)).banner).toBeGreaterThan(0);
        await expect.poll(async () => (await drawn(page)).coversBanner).toBe(false);
        await picture(page, `${shot}-offline`);
        await context.setOffline(false);
        await undoAndSave(page);
      }
      await page.setViewportSize({ width, height: width === 390 ? 664 : 600 });
      await openStopped(page);
      await loseSaves(page, lost.slice(0, 2));
      await markCard(page).press("Enter");
      await expect(bar(page)).toHaveCount(1);
      await page.clock.runFor(100);
      await expect.poll(async () => (await drawn(page)).coversSaves).toBe(false);
      await picture(page, `${name}-two-failed-saves`);
      await undoAndSave(page);
    }
  }
});
