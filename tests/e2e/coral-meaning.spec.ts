import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page } from "@playwright/test";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { settled } from "./support/view-transition";

/**
 * What coral means, as a browser paints it (spec #638, section 2; #650, #640): nothing
 * recorded, finished or offline is coral; how far you are is (the title page's bar, Tonight's
 * watched segments, the line round *Up next*); and the coral button lights under a pointer
 * unless it is busy. `tests/accent-sweep.test.ts` holds who may name the accent; this holds
 * the resolved colours.
 *
 * Its own fixture account, and serial: the first two tests each finish a show.
 */

let featuredShow: SeededTitle;
let rowShow: SeededTitle;
let restingShow: SeededTitle;

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  // The most recently watched is Tonight's featured title; the others are rows.
  featuredShow = await seedShowWithSeason(session.userId, {
    episodes: 2,
    watched: [1],
    watchedAt: daysAgo(1),
  });
  rowShow = await seedShowWithSeason(session.userId, {
    episodes: 2,
    watched: [1],
    watchedAt: daysAgo(2),
  });
  restingShow = await seedShowWithSeason(session.userId, {
    episodes: 3,
    watched: [1],
    watchedAt: daysAgo(3),
  });

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "coral-meaning-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "coral-meaning-session.json") });

/** A colour token as this element resolves it, in the form computed styles come back in. */
const token = (element: Locator, name: string) =>
  element.evaluate((node, token) => {
    const probe = document.createElement("span");
    probe.style.color = `var(--color-${token})`;
    node.appendChild(probe);
    const value = getComputedStyle(probe).color;
    probe.remove();
    return value;
  }, name);

const style = (element: Locator, property: "color" | "backgroundColor", pseudo?: string) =>
  element.evaluate(
    (node, [property, pseudo]) =>
      getComputedStyle(node, pseudo ?? null)[property as "color" | "backgroundColor"],
    [property, pseudo] as const,
  );

/** Any CSS colour as the bytes a screen is sent. */
const bytes = (page: Page, value: string) =>
  page.evaluate((value) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d")!;
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  }, value);

/** How far a colour is from a grey: coral is over 100. */
const hue = async (page: Page, value: string) => {
  const [r, g, b] = await bytes(page, value);
  return Math.max(r, g, b) - Math.min(r, g, b);
};

const brightness = async (page: Page, element: Locator) => {
  const [r, g, b] = await bytes(page, await style(element, "backgroundColor"));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

/** The fill once every fade on it has finished. */
const settledFill = async (element: Locator) => {
  await element.evaluate((node) =>
    Promise.all(node.getAnimations().map((animation) => animation.finished)),
  );
  return style(element, "backgroundColor");
};

const markName = (show: SeededTitle) =>
  `Mark ${show.titleName}, Season 1, Episode 2 — Fixture Episode 2, watched`;

/**
 * Tonight, with the page's clock stopped, so the mark hold lasts for as long as the test
 * looks at it.
 */
async function tonightHeld(page: Page, show: SeededTitle) {
  await page.clock.install();
  await page.goto("/up-next");
  const button = page.getByRole("button", { name: markName(show) });
  await expect(button).toBeVisible();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  return button;
}

test("a row that finishes a season is black and white: tick, line and wash", async ({ page }) => {
  const button = await tonightHeld(page, rowShow);
  const row = page.locator("li", {
    has: page.getByRole("link", { name: new RegExp(rowShow.titleName) }),
  });
  const restFill = await style(row, "backgroundColor");

  await button.click();
  const finish = row.locator(".finish-line", { hasText: "Season 1 done" });
  await expect(finish).toBeVisible();
  await expect(finish).toHaveCSS("color", await token(row, "text"));

  const tick = row.locator("span:has(> .tick-draw)");
  await expect(tick).toHaveCSS("background-color", await token(row, "text"));
  await expect(tick).toHaveCSS("color", await token(row, "ground"));

  // The wash is on the row (it is not the colour it rested at), and it is a grey.
  await expect(row).toHaveClass(/\bwatch-hold\b/);
  // Read once the fade has finished: part-way from transparent a grey has no steady bytes.
  await row.evaluate((element) =>
    Promise.all(element.getAnimations().map((animation) => animation.finished)),
  );
  expect(await style(row, "backgroundColor")).not.toBe(restFill);
  expect(await hue(page, await style(row, "backgroundColor"))).toBeLessThan(4);
  expect(await hue(page, await style(row, "backgroundColor", "::before"))).toBeLessThan(4);
});

test("the featured title's watched segments are coral, joined too, and its finish line is not", async ({
  page,
}) => {
  const button = await tonightHeld(page, featuredShow);
  const featured = page.locator("[data-featured]").filter({ visible: true });
  const segments = featured.getByRole("img", { name: /episodes this season watched/ }).locator("span");

  // One of two watched: the first segment is coral and the one still to watch is a grey.
  await expect(segments).toHaveCount(2);
  expect(await settledFill(segments.nth(0))).toBe(await token(featured, "accent"));
  expect(await hue(page, await settledFill(segments.nth(1)))).toBeLessThan(4);

  await button.click();
  // Both, once they have joined, in the scheme they were marked in and the other.
  await expect(featured.locator("[data-joined]")).toHaveCount(1);
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const segment of [segments.nth(0), segments.nth(1)]) {
      expect(await settledFill(segment)).toBe(await token(featured, "accent"));
    }
  }
  const finish = featured.locator(".finish-line", { hasText: "Season 1 done" });
  await expect(finish).toBeVisible();
  await expect(finish).toHaveCSS("color", await token(finish, "text"));
});

/** The box-shadows a row draws, the empty ones Tailwind composes left out. */
const shadows = (row: Locator) =>
  row.evaluate((node) =>
    getComputedStyle(node)
      .boxShadow.split(/,(?![^(]*\))/)
      .map((shadow) => shadow.trim())
      .filter((shadow) => shadow !== "none" && !shadow.startsWith("rgba(0, 0, 0, 0)")),
  );

for (const scheme of ["light", "dark"] as const) {
  test(`the Up next episode wears an inset coral line in ${scheme}, and no other line`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`/titles/${restingShow.libraryEntryId}`);
    const rows = page.getByRole("region", { name: "Episodes" }).locator("li");
    const upNext = rows.filter({ hasText: "Up next" });
    await expect(upNext).toHaveCount(1);
    await expect(upNext).toContainText("Fixture Episode 2");

    expect(await shadows(upNext)).toEqual([`${await token(upNext, "accent")} 0px 0px 0px 1px inset`]);
    expect(await shadows(rows.filter({ hasText: "Fixture Episode 3" }))).toEqual([]);
  });
}

test("a title page's drawn tick is black and white, and its progress bar is coral", async ({
  page,
}) => {
  await page.goto(`/titles/${restingShow.libraryEntryId}`);
  const watching = page.getByRole("main").getByRole("button", { name: "Watching", exact: true });
  const dot = watching.locator("span[aria-hidden]");
  await expect(dot).toHaveCSS("background-color", await token(watching, "accent"));
  const bar = page.locator(".progress-fill");
  await expect(bar).toHaveCSS("background-color", await token(bar, "accent"));

  // The drawing is held where it starts, so the row stays marking while it is read.
  await page.addStyleTag({ content: ".tick-draw path { animation-play-state: paused !important; }" });
  const written = page.waitForResponse((response) => response.request().method() === "POST");
  await page
    .getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: "Mark Season 1, Episode 2 — Fixture Episode 2 watched" })
    .click();

  const tick = page.getByRole("region", { name: "Episodes" }).locator("span:has(> .tick-draw)");
  await expect(tick).toHaveCSS("background-color", await token(bar, "text"));
  await expect(tick).toHaveCSS("color", await token(bar, "ground"));
  await written;

  // The line leaves the recorded episode and is round the next one.
  await page.reload();
  const rows = page.getByRole("region", { name: "Episodes" }).locator("li");
  const upNext = rows.filter({ hasText: "Up next" });
  await expect(upNext).toContainText("Fixture Episode 3");
  expect(await shadows(upNext)).toEqual([`${await token(upNext, "accent")} 0px 0px 0px 1px inset`]);
  expect(await shadows(rows.filter({ hasText: "Fixture Episode 2" }))).toEqual([]);
});

for (const scheme of ["light", "dark"] as const) {
  test(`the coral button gets ${scheme === "light" ? "darker" : "lighter"} under a pointer in ${scheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(`/titles/${restingShow.libraryEntryId}`);
    // The title's own action comes before the episode rows' ticks; its fill says it is that one.
    const button = page.getByRole("button", { name: /^Mark Season 1, Episode \d .* watched$/ }).first();
    await expect(button).toHaveCSS("background-color", await token(button, "accent"));
    const rest = await brightness(page, button);

    await button.hover();
    const pointed = expect.poll(() => brightness(page, button));
    if (scheme === "light") await pointed.toBeLessThan(rest - 3);
    else await pointed.toBeGreaterThan(rest + 3);
  });
}

test("a busy coral button keeps its colour under a pointer", async ({ page }) => {
  await page.goto("/lists");
  // The write is never answered, so the button stays busy and no list is made.
  await page.route("**/*", (route) =>
    route.request().method() === "POST" ? undefined : route.fallback(),
  );
  await page.getByPlaceholder("Name a new list").fill("Busy");
  await page.getByRole("button", { name: "New list" }).click();

  const button = page.getByRole("button", { name: "Creating" });
  await expect(button).toBeDisabled();
  await button.hover({ force: true });
  expect(await button.evaluate((element) => element.matches(":hover"))).toBe(true);
  expect(await settledFill(button)).toBe(await token(button, "accent"));
});

test("a filled button that is not armed stays grey under a pointer", async ({ page }) => {
  await page.goto("/lists");
  const button = page.getByRole("button", { name: "New list" });
  await expect(button).toBeDisabled();
  // While the screen fades in over its loading screen, nothing on it is under the pointer.
  await settled(page);

  await button.hover({ force: true });
  expect(await button.evaluate((element) => element.matches(":hover"))).toBe(true);
  await expect(button).toHaveCSS("background-color", await token(page.locator("main"), "hair"));
});

test("the offline banner is black and white", async ({ page, context }) => {
  await page.goto("/up-next");
  const banner = page.getByText("You are offline.");
  await expect(banner).toBeHidden();

  await context.setOffline(true);
  await expect(banner).toBeVisible();
  await expect(banner).toHaveCSS("background-color", await token(banner, "text"));
  await expect(banner).toHaveCSS("color", await token(banner, "ground"));
});

test("Search's coral Add pill gets darker under a pointer on its target", async ({ page }) => {
  test.skip(
    (process.env.TMDB_READ_ACCESS_TOKEN ?? "test-").startsWith("test-"),
    "needs a real TMDB_READ_ACCESS_TOKEN",
  );
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/search");
  await page.getByLabel("Search films and shows").fill("severance");
  const add = page.getByRole("button", { name: /^Add / }).first();
  const pill = add.locator("span").first();
  await expect(pill).toHaveCSS("background-color", await token(page.locator("main"), "accent"));
  const rest = await brightness(page, pill);

  // Just inside the target's top edge, above the drawn pill: the whole target lights it.
  await add.hover({ position: { x: 10, y: 2 } });
  await expect.poll(() => brightness(page, pill)).toBeLessThan(rest - 3);

  // No screen disables this pill today, so the test does.
  await add.evaluate((element: HTMLButtonElement) => (element.disabled = true));
  expect(await add.evaluate((element) => element.matches(":hover"))).toBe(true);
  expect(await settledFill(pill)).toBe(await token(page.locator("main"), "accent"));
});
