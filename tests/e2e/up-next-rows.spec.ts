import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFixtureSession, type FixtureSession } from "./support/fixture-session";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";

/**
 * Tonight's rows, issue #769: how long and how far. The episode's name is what is cut and the
 * length never is; a part that isn't known leaves no dot; the logo's place takes what is put
 * in it without moving anything; the loading screen's rows are the page's height; and a hold
 * moves no row and puts nothing where the finger just was.
 *
 * `ROW_SHEET=<directory>` also saves pictures of the rows and the loading screen.
 */

/** One word, far wider than any row. */
const LONG_WORD = "Llanfairpwllgwyngyll".repeat(9);
const LONG = `The ${LONG_WORD} Show`;
const SHEET = process.env.ROW_SHEET;

let cookie: FixtureSession["cookie"];
let long: SeededTitle;
let bare: SeededTitle;
let named: SeededTitle;
let timed: SeededTitle;
let finale: SeededTitle;
let old: SeededTitle;
/** Marked for good, one by each double tap. */
let tapped: SeededTitle[];
let arriving: string;

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const show = (days: number, more: Partial<Parameters<typeof seedShowWithSeason>[1]> = {}) =>
    seedShowWithSeason(session.userId, {
      episodes: 6,
      watched: [1, 2],
      watchedAt: daysAgo(days),
      ...more,
    });

  // The thirteenth most recently watched is *Been a while*.
  old = await show(400, { name: "Old Friend" });
  tapped = [];
  for (let index = 0; index < 6; index += 1) {
    tapped.push(await show(30 + index, { name: `Filler ${index + 1}` }));
    await length(tapped[index]!, 72);
  }
  finale = await show(6, { name: "Finale Night", episodes: 2, watched: [1] });
  timed = await show(5, { name: "No Episode Name", episodeName: "" });
  named = await show(4, { name: "No Length", episodeName: "A Name Without A Length" });
  bare = await show(3, { name: "Neither One", episodeName: "" });
  long = await show(2, { name: LONG, episodeName: LONG_WORD });
  await show(1, { name: "The Pick" });
  await length(long, 72);
  await length(timed, 31);
  await length(finale, 24);
  await length(old, 49);
  arriving = await seedArriving(session.userId);
  cookie = session.cookie;
});

test.use({ storageState: { cookies: [], origins: [] } });

/** The fixture's session cookie, on the server under test. */
const forHost = (cookie: FixtureSession["cookie"]) => ({ ...cookie, domain: "localhost" });

test.beforeEach(async ({ page }) => {
  await page.context().addCookies([forHost(cookie)]);
  // A picture for every poster, so a screenshot shows posters and no test waits on TMDB.
  await page.route("https://image.tmdb.org/**", (route) =>
    route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${[...route.request().url()].reduce((sum, one) => sum + one.charCodeAt(0), 0) % 360} 45% 40%)"/></svg>`,
    }),
  );
});

async function withDb<T>(run: (db: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>) {
  const pool = createPool(requireDatabaseUrl());
  try {
    return await run(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

async function length(show: SeededTitle, runtimeMins: number) {
  await withDb(async (db) => {
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, show.libraryEntryId));
    await db
      .update(schema.episode)
      .set({ runtimeMins })
      .where(eq(schema.episode.titleId, entry.titleId));
  });
}

/** A show added whose episodes haven't arrived. */
async function seedArriving(userId: string): Promise<string> {
  const name = `Still Arriving ${randomUUID()}`;
  await withDb(async (db) => {
    const [title] = await db
      .insert(schema.title)
      .values({
        kind: "show",
        tmdbId: 30_000_000 + Math.floor(Math.random() * 10_000_000),
        name,
        inProduction: true,
        episodesMirroredAt: null,
      })
      .returning({ id: schema.title.id });
    await db.insert(schema.libraryEntry).values({ userId, titleId: title.id });
  });
  return name;
}

/** *Been a while* is closed until its heading is pressed (#778). */
async function openBeenAWhile(page: Page) {
  const heading = page.getByRole("button", { name: /^Been a while/ });
  await heading.click();
  await expect(heading).toHaveAttribute("aria-expanded", "true");
}

const rowOf = (page: Page, name: string) =>
  page
    .locator("li", { has: page.getByRole("link", { name: new RegExp(name) }) })
    .filter({ visible: true });
const keepWatching = (page: Page) => page.getByRole("region", { name: "Keep watching" });

async function setFont(page: Page, size: number) {
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Page.enable");
  await devtools.send("Page.setFontSizes", { fontSizes: { standard: size, fixed: size } });
}

const heightOf = async (row: Locator) => (await row.boundingBox())!.height;

/** The length is whole and inside the row's words, and the name before it is what is cut. */
async function expectLengthWhole(page: Page, where: string) {
  const drawn = await rowOf(page, LONG).evaluate((row) => {
    const box = (selector: string) => row.querySelector(selector)!.getBoundingClientRect();
    const episode = row.querySelector<HTMLElement>("[data-row-episode]")!;
    const length = row.querySelector<HTMLElement>("[data-row-length]")!;
    return {
      text: length.textContent,
      lengthRight: box("[data-row-length]").right,
      lengthWidth: box("[data-row-length]").width,
      ownWidth: length.scrollWidth,
      wordsRight: row.querySelector("a")!.getBoundingClientRect().right,
      below: box("[data-row-length]").bottom - row.getBoundingClientRect().bottom,
      countRight: box("[data-row-count]").right,
      cut: episode.scrollWidth - episode.clientWidth,
      height: row.getBoundingClientRect().height,
      root: parseFloat(getComputedStyle(document.documentElement).fontSize),
      sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(drawn.text, where).toBe(" · 1 h 12 min");
  expect(drawn.cut, `${where}: the name is the part that is cut`).toBeGreaterThan(0);
  expect(drawn.lengthWidth + 1, `${where}: the length has its whole width`).toBeGreaterThanOrEqual(
    drawn.ownWidth,
  );
  expect(drawn.lengthRight, `${where}: the length ends inside the words`).toBeLessThanOrEqual(
    drawn.wordsRight + 0.5,
  );
  expect(drawn.below, `${where}: the length ends inside the row`).toBeLessThanOrEqual(0.5);
  expect(drawn.countRight, `${where}: the count is whole`).toBeLessThanOrEqual(
    drawn.wordsRight + 0.5,
  );
  expect(drawn.height, where).toBeGreaterThanOrEqual(92);
  expect(drawn.sideways, `${where}: the page does not scroll sideways`).toBeLessThanOrEqual(0);
  return drawn;
}

const isWrite = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/** Once *Keep watching* has risen in. The arriving row's shimmer never ends. */
const risen = (page: Page) =>
  keepWatching(page)
    .locator("ul")
    .evaluate((list) =>
      Promise.all(
        list
          .getAnimations({ subtree: true })
          .filter((one) => one.effect!.getTiming().iterations !== Infinity)
          .map((one) => one.finished),
      ),
    );

/** Every row of *Keep watching*, and the long row's tick, which a hold must leave where they
 *  are: measured from the list's own top. */
const placesOf = (page: Page) =>
  keepWatching(page).evaluate((list, name) => {
    const top = list.getBoundingClientRect().y;
    const box = (one: Element) => {
      const { x, y, width, height } = one.getBoundingClientRect();
      return [x, y - top, width, height].map((at) => Math.round(at * 10) / 10);
    };
    const rows = [...list.querySelectorAll("li")];
    const long = rows.find((row) => row.textContent!.includes(name))!;
    return { rows: rows.map(box), tick: box(long.querySelector("svg:not(.undo-ring)")!) };
  }, LONG);

/** *Undo* on the held row: a `44px` target inside the row, off the length and off the tick. */
async function expectUndoClear(page: Page, where: string) {
  const drawn = await rowOf(page, LONG).evaluate((row) => {
    const undo = [...row.querySelectorAll("button")].find((one) => one.textContent === "Undo")!;
    const own = row.getBoundingClientRect();
    const target = undo.getBoundingClientRect();
    const face = undo.firstElementChild!.getBoundingClientRect();
    const tick = row.querySelector(".undo-ring")!.closest("[aria-hidden]:not(svg)")!;
    const words = document.createRange();
    words.selectNodeContents(row.querySelector("[data-row-length]")!);
    const over = (one: DOMRect, other: DOMRect) =>
      one.left < other.right - 0.5 &&
      other.left < one.right - 0.5 &&
      one.top < other.bottom - 0.5 &&
      other.top < one.bottom - 0.5;
    return {
      width: Math.min(target.right, own.right) - Math.max(target.left, own.left),
      height: Math.min(target.bottom, own.bottom) - Math.max(target.top, own.top),
      faceInside: face.top >= own.top && face.bottom <= own.bottom && face.left >= own.left,
      overLength: [...words.getClientRects()].some((line) => over(face, line)),
      overTick: over(target, tick.getBoundingClientRect()),
      pressed: undo.contains(
        document.elementFromPoint(face.x + face.width / 2, face.y + face.height / 2),
      ),
    };
  });
  expect(drawn.width, `${where}: Undo's target`).toBeGreaterThanOrEqual(44);
  expect(drawn.height, `${where}: Undo's target`).toBeGreaterThanOrEqual(44);
  expect(drawn, where).toMatchObject({
    faceInside: true,
    overLength: false,
    overTick: false,
    pressed: true,
  });
}

for (const font of [16, 20, 24, 32]) {
  test(`a long name is cut, the length is whole and a hold moves nothing, at a ${font}px font`, async ({
    page,
  }) => {
    await setFont(page, font);
    await page.clock.install();
    // No write is answered, so the marks below record nothing.
    await page.route("**/*", (route) => (isWrite(route) ? undefined : route.fallback()));
    for (const width of [320, 360, 390, 1360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.clock.resume();
      await page.goto("/up-next");
      const drawn = await expectLengthWhole(page, `${width} wide`);
      expect(drawn.root, "the browser's font is set").toBe(font);

      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
      const mark = rowOf(page, LONG).getByRole("button", { name: /^Mark / });
      await risen(page);
      const before = await placesOf(page);
      await mark.click();
      await expect(rowOf(page, LONG).getByRole("button", { name: /^Undo marking/ })).toBeVisible();
      await expectLengthWhole(page, `${width} wide, held`);
      await expectUndoClear(page, `${width} wide, held`);
      expect(await placesOf(page), `${width} wide, held`).toEqual(before);
    }
  });
}

for (const [index, [font, width]] of (
  [
    [16, 320],
    [20, 320],
    [24, 390],
    [32, 320],
  ] as const
).entries()) {
  test(`a double tap on a tick marks one episode, at ${width} with a ${font}px font`, async ({
    page,
  }) => {
    const show = tapped[index]!;
    let asked = 0;
    let ended = 0;
    page.on("request", (request) => {
      if (request.headers()["next-action"] !== undefined) asked += 1;
    });
    // The router drops an answer it has read all it needs of, which ends as a failed request.
    for (const end of ["requestfinished", "requestfailed"] as const) {
      page.on(end as "requestfinished", (request) => {
        if (request.headers()["next-action"] !== undefined) ended += 1;
      });
    }
    await setFont(page, font);
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/up-next");
    const row = rowOf(page, show.titleName);
    const tick = row.getByRole("button", { name: /^Mark / });
    await expect(tick).toBeEnabled();
    await risen(page);
    // Clear of the tabs.
    await tick.evaluate((button) => button.scrollIntoView({ block: "center", behavior: "instant" }));
    const at = (await tick.boundingBox())!;
    const press = () => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);

    await press();
    await expect(row.getByRole("button", { name: /^Undo marking/ })).toBeVisible();
    await page.waitForTimeout(250);
    await press();

    // The hold is over and everything the presses sent is answered.
    await expect(row.getByRole("button", { name: /^Undo marking/ })).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect.poll(() => asked > 0 && ended === asked).toBe(true);
    await page.reload();
    // The show marked last leads, so it is the card if its mark stood.
    await expect(page.locator("[data-featured]").filter({ visible: true })).toContainText(
      show.titleName,
    );
    await expect(page.locator("[data-featured]").filter({ visible: true })).toContainText("3 of 6");
  });
}

test("a part that isn't known is left out with its dot", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/up-next");
  const line = (name: string) => rowOf(page, name).locator("[data-row-episode]").locator("..");
  await expect(line(bare.titleName)).toHaveText("S1 E3");
  await expect(line(timed.titleName)).toHaveText("S1 E3 · 31 min");
  await expect(line(named.titleName)).toHaveText("S1 E3 · A Name Without A Length");
});

for (const font of [16, 24]) {
  test(`filling the logo's place moves nothing, at a ${font}px font`, async ({ page }) => {
    await setFont(page, font);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/up-next");
    await openBeenAWhile(page);
    await expect(rowOf(page, old.titleName)).toBeVisible();
    // *Keep watching* rows keep the place; *Been a while* rows have none.
    await expect(rowOf(page, named.titleName).locator("[data-row-service]")).toHaveCount(1);
    await expect(rowOf(page, old.titleName).locator("[data-row-service]")).toHaveCount(0);

    const places = () =>
      keepWatching(page).evaluate((list) =>
        [...list.querySelectorAll("li, li *:not([data-row-service] *)")].map((one) => {
          const { x, y, width, height } = one.getBoundingClientRect();
          return [x, y, width, height];
        }),
      );
    await risen(page);
    const before = await places();
    const filled = await keepWatching(page).evaluate((list) => {
      const slots = [...list.querySelectorAll("[data-row-service]")];
      for (const slot of slots) {
        const logo = document.createElement("span");
        logo.style.cssText = "display:block;width:300px;height:300px;background:red";
        logo.textContent = "A service with a very long name";
        slot.append(logo);
      }
      return slots.map((slot) => {
        const { width, height } = slot.getBoundingClientRect();
        return [width, height, slot.childElementCount];
      });
    });
    expect(filled.length).toBeGreaterThan(0);
    for (const slot of filled) expect(slot).toEqual([22, 22, 1]);
    expect(await places()).toEqual(before);
  });
}

/** Tonight's loading screen, held there: Library is open, and Tonight's own answer waits. */
async function holdTonight(page: Page) {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/up-next**", async (route) => {
    const headers = route.request().headers();
    if (headers["rsc"] === "1" && !headers["next-router-prefetch"]) await answered;
    await route.continue();
  });
  await page.goto("/library");
  await page.waitForLoadState("networkidle");
  await page.getByRole("link", { name: "Tonight" }).filter({ visible: true }).click();
  // The first list: the shelf's posters are one too.
  const lists = page.locator('main [role="status"] ul').filter({ visible: true });
  const rows = lists.first().locator("li");
  await expect(rows).toHaveCount(5);
  return { rows, answer };
}

for (const font of [12, 16, 24]) {
  test(`the loading screen's rows are the page's height, at a ${font}px font`, async ({ page }) => {
    await setFont(page, font);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const { rows, answer } = await holdTonight(page);
      const loading = await Promise.all((await rows.all()).map(heightOf));
      answer();
      await expect(rows).toHaveCount(0);
      const full = await heightOf(rowOf(page, long.titleName));
      expect(full).toBeGreaterThanOrEqual(92);
      for (const height of loading.slice(0, -1)) {
        expect(height, `${width} wide`).toBeCloseTo(full, 0);
      }
      // A list's last row has no hairline under it, on either screen.
      const last = keepWatching(page).locator("li").last();
      expect(loading.at(-1), `${width} wide, the last row`).toBeCloseTo(await heightOf(last), 0);
      // A row with parts missing and one still arriving are that height too.
      for (const name of [bare.titleName, arriving]) {
        expect(await heightOf(rowOf(page, name)), `${name} at ${width}`).toBeCloseTo(full, 0);
      }
      await page.unroute("**/up-next**");
    }
  });
}

test("pictures of the rows", async ({ page }) => {
  test.skip(SHEET === undefined, "ROW_SHEET is not set");
  test.setTimeout(120_000);
  mkdirSync(SHEET!, { recursive: true });
  await page.clock.install();
  // Writes are held for the held pictures, then dropped, so none is ever recorded.
  const held: Route[] = [];
  let dropping = false;
  await page.route("**/*", (route) => {
    if (!isWrite(route)) return route.fallback();
    if (dropping) return route.abort();
    held.push(route);
  });
  const save = (file: string, target: Locator) =>
    target.screenshot({ path: path.join(SHEET!, `${file}.png`), animations: "disabled" });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    for (const width of [390, 1280]) {
      const at = `${width}-${scheme}`;
      await page.setViewportSize({ width, height: 1400 });
      await page.clock.resume();
      await page.goto("/up-next");
      await page.waitForLoadState("networkidle");
      await save(`rows-${at}`, keepWatching(page));
      await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
      await rowOf(page, named.titleName).getByRole("button", { name: /^Mark / }).click();
      await rowOf(page, finale.titleName).getByRole("button", { name: /^Mark / }).click();
      await expect(rowOf(page, finale.titleName).locator(".finish-line")).toBeVisible();
      await save(`held-${at}`, rowOf(page, named.titleName));
      await save(`finish-${at}`, rowOf(page, finale.titleName));
      // The second write is queued behind the first, and is sent once that one fails.
      dropping = true;
      for (const route of held.splice(0)) await route.abort();
      await page.clock.resume();
      await expect(page.getByRole("button", { name: /^Mark Finale Night/ })).toBeVisible();
      const { answer } = await holdTonight(page);
      dropping = false;
      // The skeleton is held unpainted for `--dur-pending-hold`.
      await expect(page.locator("main .route-pending-hold")).toHaveCSS("opacity", "1");
      // Below `lg:` the screens slide, so the picture waits for the slide to be over.
      await page.waitForFunction(() =>
        document
          .getAnimations()
          .every((one) => !(one.effect as KeyframeEffect).pseudoElement?.startsWith("::view-transition")),
      );
      await page.screenshot({ path: path.join(SHEET!, `loading-${at}.png`) });
      answer();
      await page.unroute("**/up-next**");
    }
  }
});
