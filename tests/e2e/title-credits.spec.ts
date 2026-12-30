import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";

import { test, type Choices } from "./support/fake-title";
import { seedFilm } from "./support/fixture-film";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #701 — the title page's cast has faces and *Where to watch* has logos.
 *
 * The film is the fixture's and TMDB's answers about it are `support/fake-tmdb.mjs`'s: eight
 * cast, one with a very long word, one whose photo answers 404, one with none and one whose
 * photo never arrives; five services once the plan is dropped, two of whose logos answer
 * 404 and one of which has none.
 */

const PHONE = { width: 390, height: 844 };

/** Only stops a hang. */
const WAIT = { timeout: 30_000 };

const AUTH = path.join(__dirname, ".auth", "title-credits.json");
let userId: string;

test.use({ storageState: AUTH, viewport: PHONE, hasTouch: true });
// Room for a `WAIT` inside a test, which the default limit is no longer than.
test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  mkdirSync(path.dirname(AUTH), { recursive: true });
  const session = await seedFixtureSession();
  userId = session.userId;
  writeFileSync(AUTH, JSON.stringify(toStorageState(session), null, 2));
});

/** A film in the library whose live facts are the fake's, with what the test chose. */
async function film(
  tmdb: (choices?: Choices) => { readonly tmdbId: number },
  choices?: Choices,
): Promise<string> {
  const seeded = await seedFilm(userId, { tmdbId: tmdb(choices).tmdbId });
  return `/titles/${seeded.libraryEntryId}`;
}

const DRAWN = `<svg xmlns="http://www.w3.org/2000/svg" width="185" height="278"><rect width="185" height="278" fill="#888"/><circle cx="92" cy="110" r="60" fill="#fff"/></svg>`;

/**
 * The fixtures' artwork is not on TMDB: a `404` in the path answers 404, an `abort` drops
 * the connection, and the rest are drawn here. Nothing is answered before `until`.
 */
async function artwork(page: Page, until: Promise<void> = Promise.resolve()): Promise<void> {
  await page.route("https://image.tmdb.org/**", async (route) => {
    await until;
    const file = new URL(route.request().url()).pathname;
    if (file.includes("404")) await route.fulfill({ status: 404, body: "" });
    else if (file.includes("abort")) await route.abort();
    else await route.fulfill({ contentType: "image/svg+xml", body: DRAWN });
  });
}

function gate() {
  let open!: () => void;
  const shut = new Promise<void>((resolve) => (open = resolve));
  return { shut, open };
}

const row = (page: Page) => page.getByRole("list", { name: "Cast" });
const member = (page: Page, name: string) => row(page).getByRole("listitem").filter({ hasText: name });
const services = (page: Page) =>
  page.locator("ul").filter({ has: page.getByRole("listitem").filter({ hasText: "Netflix" }) });
const service = (page: Page, name: string) =>
  services(page).getByRole("listitem").filter({ hasText: name });
const more = (page: Page) => page.getByRole("button", { name: "2 more" });
/** The row takes the focus only once React has measured it, so this is hydration. */
const hydrated = (page: Page) => expect(row(page)).toHaveAttribute("tabindex", "0", WAIT);

const size = async (locator: Locator) => {
  const box = (await locator.boundingBox())!;
  return [Math.round(box.width), Math.round(box.height)];
};
const face = (page: Page, name: string) => member(page, name).locator("span[aria-hidden]").first();

async function endsAsInitialsAndPlainName(page: Page): Promise<void> {
  for (const [name, initials] of [
    ["Helena Missing Photo", "HMP"],
    ["Meat Loaf", "ML"],
    ["Jared Leto", "JL"],
  ]) {
    await expect(face(page, name)).toHaveText(initials, WAIT);
    await expect(member(page, name).locator("img")).toHaveCount(0);
  }
  await expect(service(page, "Crave").locator("img")).toHaveCount(0, WAIT);
  // The name alone, with no box left to hold a gap open.
  await expect(service(page, "Crave").locator("span")).toHaveCount(1);
  await expect(service(page, "Netflix").locator("img")).toHaveCount(1);
}

test("a picture that fails after the page is running ends as initials, or as a plain name", async ({
  page,
  tmdb,
}) => {
  const pictures = gate();
  await artwork(page, pictures.shut);
  await page.goto(await film(tmdb), { waitUntil: "domcontentloaded" });
  await hydrated(page);

  // Held: every picture's box is already its full size, and nothing has failed yet.
  await expect(member(page, "Helena Missing Photo").locator("img")).toHaveCount(1);
  await expect(face(page, "Helena Missing Photo")).toHaveText("");
  expect(await size(face(page, "Helena Missing Photo"))).toEqual([84, 84]);
  const logo = service(page, "Netflix").locator("span").first();
  expect(await size(logo)).toEqual([40, 40]);
  // Where the tile sits in the row, by layout alone: the section may still be rising in.
  const place = () =>
    member(page, "Zach Grenier").evaluate((li: HTMLElement) => [
      li.offsetLeft,
      li.offsetTop - li.parentElement!.offsetTop,
      li.offsetWidth,
      li.offsetHeight,
    ]);
  const before = await place();

  pictures.open();
  await endsAsInitialsAndPlainName(page);
  await expect
    .poll(() => member(page, "Zach Grenier").locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  expect(await place()).toEqual(before);
  expect(await size(logo)).toEqual([40, 40]);

  // A logo that was not on the page until *more* was pressed.
  await more(page).click();
  await expect(service(page, "Hoopla").locator("span")).toHaveCount(1, WAIT);
});

test("a picture that failed before the page was running ends the same way", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  const scripts = gate();
  await page.route("**/_next/static/**/*.js", async (route) => {
    await scripts.shut;
    await route.continue();
  });
  await page.goto(await film(tmdb), { waitUntil: "commit" });

  // The failure has happened, and nothing was running to hear it.
  const broken = member(page, "Helena Missing Photo").locator("img");
  await expect
    .poll(() => broken.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth === 0), WAIT)
    .toBe(true);
  await expect(face(page, "Helena Missing Photo")).toHaveText("");

  scripts.open();
  await endsAsInitialsAndPlainName(page);
});

test("more shows the rest in place and takes the focus there, by key and by press", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  const url = await film(tmdb);
  for (const how of ["key", "press"] as const) {
    await page.goto(url);
    await hydrated(page);
    await expect(services(page).getByRole("listitem")).toHaveCount(4);
    await expect(service(page, "Tubi TV")).toHaveCount(0);

    if (how === "key") {
      await more(page).focus();
      await page.keyboard.press("Enter");
    } else {
      await more(page).dblclick();
    }

    await expect(more(page)).toHaveCount(0);
    await expect(services(page).getByRole("listitem")).toHaveCount(5);
    await expect(service(page, "Tubi TV")).toBeFocused();
    await expect(service(page, "Netflix Standard with Ads")).toHaveCount(0);
    // A ring for the keyboard alone.
    expect(await service(page, "Tubi TV").evaluate((li) => li.matches(":focus-visible"))).toBe(
      how === "key",
    );
  }
});

/** Nothing on the page reaches past its sides, and it cannot be scrolled sideways. */
async function neverSideways(page: Page): Promise<void> {
  const reach = await page.evaluate(() => {
    window.scrollBy(500, 0);
    return {
      scrolled: window.scrollX,
      wider: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
  expect(reach).toEqual({ scrolled: 0, wider: 0 });
}

/** Every name and role is at most two lines, and no wider than the room it has. */
async function twoLinesAtMost(page: Page): Promise<void> {
  // By position, not by the class that clamps them.
  const lines = await row(page)
    .locator("li > span:last-child > span")
    .evaluateAll((all) =>
      all.map((one) => ({
        tall: one.getBoundingClientRect().height / parseFloat(getComputedStyle(one).lineHeight),
        over: one.scrollWidth - one.clientWidth,
        past: one.getBoundingClientRect().width - one.closest("li")!.getBoundingClientRect().width,
      })),
    );
  // Eight names, and the seven who have a role.
  expect(lines).toHaveLength(15);
  for (const line of lines) {
    expect(line.tall).toBeLessThanOrEqual(2.05);
    expect(line.over).toBeLessThanOrEqual(0);
    expect(line.past).toBeLessThanOrEqual(0);
  }
}

test("at 390, 1024, 1280 and 1360, dark and light, the page never scrolls sideways", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  await page.goto(await film(tmdb));
  await hydrated(page);
  await more(page).click();

  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    for (const width of [390, 1024, 1280, 1360]) {
      await page.setViewportSize({ width, height: width < 1024 ? 844 : 900 });
      await neverSideways(page);
      await twoLinesAtMost(page);

      const track = await row(page).evaluate((ol) => ({
        left: ol.getBoundingClientRect().left,
        right: ol.getBoundingClientRect().right,
        scrolls: ol.scrollWidth > ol.clientWidth,
      }));
      if (width < 1024) {
        expect(track).toEqual({ left: 0, right: width, scrolls: true });
        expect(await size(face(page, "Meat Loaf"))).toEqual([84, 84]);
      } else {
        expect(track.scrolls).toBe(false);
        expect(await size(face(page, "Meat Loaf"))).toEqual([56, 56]);
        // A list: the words beside the face, and nothing to tab to.
        const words = (await member(page, "Meat Loaf").getByText("Bob").boundingBox())!;
        const picture = (await face(page, "Meat Loaf").boundingBox())!;
        expect(words.x).toBeGreaterThan(picture.x + picture.width);
        await expect(row(page)).not.toHaveAttribute("tabindex", /.*/);
      }
    }
  }
});

const scrolled = (page: Page) => row(page).evaluate((ol) => ol.scrollLeft);

test("the cast row scrolls by touch and by keyboard", async ({ page, tmdb }) => {
  await artwork(page);
  await page.goto(await film(tmdb));
  await hydrated(page);
  await row(page).scrollIntoViewIfNeeded();
  expect(await scrolled(page)).toBe(0);

  const box = (await row(page).boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.synthesizeScrollGesture", {
    x: 300,
    y: Math.round(box.y + 40),
    xDistance: -220,
    gestureSourceType: "touch",
  });
  await expect.poll(() => scrolled(page), WAIT).toBeGreaterThan(0);
  await neverSideways(page);

  await row(page).evaluate((ol) => ol.scrollTo({ left: 0, behavior: "instant" }));
  await expect.poll(() => scrolled(page)).toBe(0);
  // Tab from the control before it, as a reader reaches it.
  await more(page).focus();
  await page.keyboard.press("Tab");
  await expect(row(page)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => scrolled(page), WAIT).toBeGreaterThan(0);
  await neverSideways(page);
});

test("the cast row keeps the focus when the window widens past `lg:`, and is no tab stop after", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  await page.goto(await film(tmdb));
  await hydrated(page);
  await row(page).focus();

  await page.setViewportSize({ width: 1360, height: 900 });
  const overflows = () => row(page).evaluate((ol) => ol.scrollWidth > ol.clientWidth);
  await expect.poll(overflows, WAIT).toBe(false);
  // Past the observer that measures the row, and what React draws after it.
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 100))),
  );
  await expect(row(page)).toBeFocused();

  // The focus moves on, and leaves no stop on a list that does nothing.
  await page.keyboard.press("Shift+Tab");
  await expect(more(page)).toBeFocused();
  await expect(row(page)).not.toHaveAttribute("tabindex", /.*/);

  // A row again, it is a stop again.
  await page.setViewportSize(PHONE);
  await hydrated(page);
});

for (const [fails, failed, other] of [
  ["credits", "Cast & crew", "Where to watch"],
  ["providers", "Where to watch", "Cast & crew"],
] as const) {
  test(`${failed} failing leaves ${other} alone, and Try again fills it in`, async ({
    page,
    tmdb,
  }) => {
    await artwork(page);
    await page.goto(await film(tmdb, { [fails]: "fails once" }));

    const section = (heading: string) =>
      page.locator("div.mt-7").filter({ has: page.getByRole("heading", { name: heading }) });
    const again = section(failed).getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible(WAIT);
    const content = fails === "credits" ? service(page, "Netflix") : member(page, "Meat Loaf");
    await expect(content).toBeVisible();
    await expect(section(other).getByRole("button", { name: "Try again" })).toHaveCount(0);

    // Held on its way: the placeholder stands in, and the other section is as it was.
    const answer = gate();
    await page.route("**/titles/**", async (route) => {
      if (route.request().method() === "POST") await answer.shut;
      await route.continue();
    });
    await again.click();
    const waiting = page.getByRole("status").filter({ hasText: failed });
    await expect(waiting).toBeVisible();
    await expect(content).toBeVisible();

    answer.open();
    const arrived = fails === "credits" ? member(page, "Meat Loaf") : service(page, "Netflix");
    await expect(arrived).toBeVisible(WAIT);
    await expect(waiting).toHaveCount(0);
    await expect(content).toBeVisible();
    await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    // What arrived by *Try again* draws its pictures' failures too.
    await endsAsInitialsAndPlainName(page);
  });
}
