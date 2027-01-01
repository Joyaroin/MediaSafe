import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page, type Route } from "@playwright/test";

import { test, type Choices, type FakeTitle } from "./support/fake-title";
import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #701 — the title page's cast has faces and *Where to watch* has logos. Issue #714 —
 * *Where to watch* is one 44px line, a *Try again* ends, and the credit stands on its own.
 *
 * The titles are the fixture's and TMDB's answers about them are `support/fake-tmdb.mjs`'s:
 * eight cast, one with a very long word, one whose photo answers 404, one with none and one
 * whose photo never arrives; unless a test asks for other services, five once the plan is
 * dropped, two of whose logos answer 404 and one of which has none.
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

/** A show in the library, one of its two episodes watched. */
async function show(
  tmdb: (choices?: Choices) => { readonly tmdbId: number },
  choices?: Choices,
): Promise<string> {
  const seeded = await seedShowWithSeason(userId, {
    episodes: 2,
    watched: [1],
    tmdbId: tmdb(choices).tmdbId,
  });
  return `/titles/${seeded.libraryEntryId}`;
}

// In `main`: while the page streams, React holds a second, hidden copy outside it.
const main = (page: Page) => page.getByRole("main");
const line = (page: Page) => main(page).getByRole("group", { name: "Where to watch" });
const loading = (page: Page) => line(page).getByRole("status");
const tryAgain = (page: Page) => line(page).getByRole("button", { name: "Try again" });
const credit = (page: Page) =>
  main(page).getByText("Where to watch is for Canada, from JustWatch.");
/** What stands under the line on a show's page. */
const progress = (page: Page) => main(page).getByText("1 of 2 in season 1, 1 episode left in all");
const section = (page: Page, heading: string) =>
  main(page)
    .locator("div")
    .filter({ has: page.getByRole("heading", { name: heading, exact: true }) })
    .last();
/** A cast or synopsis section waiting, by the words it waits with. */
const waiting = (page: Page, words: string) =>
  main(page).getByRole("status").filter({ hasText: words });

/** A press before React has the button is lost. */
const ready = (button: Locator) =>
  expect
    .poll(
      () => button.evaluate((el) => Object.keys(el).some((key) => key.startsWith("__reactProps"))),
      WAIT,
    )
    .toBe(true);

/** Where it is laid out, whatever an arriving panel is doing to it. */
const layoutTop = (locator: Locator) =>
  locator.evaluate((el: HTMLElement) => {
    let top = 0;
    for (let at: HTMLElement | null = el; at !== null; at = at.offsetParent as HTMLElement | null) {
      top += at.offsetTop;
    }
    return top;
  });

/** The words in the line that are set on more than one line, and how many rows of services. */
const wrapped = (page: Page) =>
  line(page).evaluate((el) => {
    const texts: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node !== null; node = walk.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const tops = new Set([...range.getClientRects()].map((rect) => Math.round(rect.top)));
      if (tops.size > 1) texts.push(node.textContent!);
    }
    const rows = new Set([...el.querySelectorAll("li")].map((li) => li.offsetTop)).size;
    return { texts, rows: Math.max(rows, 1) };
  });

/** The line's height and whether it wraps, and how far under its top the progress starts. */
async function shape(page: Page) {
  return {
    tall: await line(page).evaluate((el: HTMLElement) => el.offsetHeight),
    under: (await layoutTop(progress(page))) - (await layoutTop(line(page))),
    ...(await wrapped(page)),
  };
}

/** Where the line and what is under it are, to hold two states of one page against. */
const places = async (page: Page) => [await layoutTop(line(page)), await layoutTop(progress(page))];

const row = (page: Page) => page.getByRole("list", { name: "Cast" });
const member = (page: Page, name: string) => row(page).getByRole("listitem").filter({ hasText: name });
const services = (page: Page) => line(page).getByRole("list");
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
  const where = () =>
    member(page, "Zach Grenier").evaluate((li: HTMLElement) => {
      const row = li.parentElement!;
      return JSON.stringify({
        fonts: document.fonts.status,
        parent: (li.offsetParent as HTMLElement)?.tagName,
        row: [row.getBoundingClientRect().x, row.scrollLeft, row.offsetLeft],
        tiles: [...row.children].map((one) => [(one as HTMLElement).offsetLeft, (one as HTMLElement).offsetWidth]),
      });
    });
  console.log("DIAG before", await where());

  pictures.open();
  await endsAsInitialsAndPlainName(page);
  await expect
    .poll(() => member(page, "Zach Grenier").locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  console.log("DIAG after", await where());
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

/** Wholly inside the line's box, so it is on screen. */
async function inTheLine(page: Page, item: Locator): Promise<void> {
  await expect
    .poll(async () => {
      const box = (await line(page).boundingBox())!;
      const it = (await item.boundingBox())!;
      return it.x >= box.x - 0.5 && it.x + it.width <= box.x + box.width + 0.5;
    }, WAIT)
    .toBe(true);
}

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
    await inTheLine(page, service(page, "Tubi TV"));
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

for (const kind of ["film", "show"] as const) {
  test(`a ${kind}: at 390, 1024, 1280 and 1360, dark and light, never sideways`, async ({
    page,
    tmdb,
  }) => {
    await artwork(page);
    await page.goto(await (kind === "film" ? film : show)(tmdb));
    await hydrated(page);
    await more(page).click();

    for (const colorScheme of ["dark", "light"] as const) {
      await page.emulateMedia({ colorScheme });
      for (const width of [390, 1024, 1280, 1360]) {
        await page.setViewportSize({ width, height: width < 1024 ? 844 : 900 });
        await neverSideways(page);
        await twoLinesAtMost(page);
        expect(await line(page).evaluate((el: HTMLElement) => el.offsetHeight)).toBe(44);

        const track = await row(page).evaluate((ol) => ({
          left: ol.getBoundingClientRect().left,
          right: ol.getBoundingClientRect().right,
          scrolls: ol.scrollWidth > ol.clientWidth,
        }));
        const words = (await member(page, "Meat Loaf").getByText("Bob").boundingBox())!;
        const picture = (await face(page, "Meat Loaf").boundingBox())!;
        if (width < 1024) {
          expect(track).toEqual({ left: 0, right: width, scrolls: true });
          expect(await size(face(page, "Meat Loaf"))).toEqual([84, 84]);
          continue;
        }
        // Nothing to scroll, and nothing to tab to.
        expect(track.scrolls).toBe(false);
        await expect(row(page)).not.toHaveAttribute("tabindex", /.*/);
        const tops = await row(page)
          .getByRole("listitem")
          .evaluateAll((all) => all.map((li) => (li as HTMLElement).offsetTop));
        if (kind === "film") {
          // Still a row of faces, names under them.
          expect(await size(face(page, "Meat Loaf"))).toEqual([84, 84]);
          expect(words.y).toBeGreaterThan(picture.y + picture.height);
          expect(tops[1]).toBe(tops[0]);
        } else {
          // A list: the words beside the face.
          expect(await size(face(page, "Meat Loaf"))).toEqual([56, 56]);
          expect(words.x).toBeGreaterThan(picture.x + picture.width);
          expect(tops[1]).toBeGreaterThan(tops[0]!);
        }
      }
    }
  });
}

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

test("credits failing leaves where to watch alone, and Try again fills it in", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  await page.goto(await film(tmdb, { credits: "fails once" }));

  const again = section(page, "Cast & crew").getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible(WAIT);
  await expect(service(page, "Netflix")).toBeVisible();
  await expect(tryAgain(page)).toHaveCount(0);
  await ready(again);

  // Held on its way: the placeholder stands in, and the line is as it was.
  const answer = gate();
  await page.route("**/titles/**", async (route) => {
    if (route.request().method() === "POST") await answer.shut;
    await route.continue();
  });
  await again.click();
  await expect(waiting(page, "Cast & crew")).toBeVisible();
  await expect(service(page, "Netflix")).toBeVisible();

  answer.open();
  await expect(member(page, "Meat Loaf")).toBeVisible(WAIT);
  await expect(waiting(page, "Cast & crew")).toHaveCount(0);
  await expect(main(page).getByRole("button", { name: "Try again" })).toHaveCount(0);
  // What arrived by *Try again* draws its pictures' failures too.
  await endsAsInitialsAndPlainName(page);
});

/**
 * Each state of the line, by what TMDB is asked to answer. `says` is what shows it is that
 * state.
 */
const STATES: { state: string; choices: Choices; says: string }[] = [
  { state: "neither", choices: { services: 0 }, says: "Not streaming in Canada" },
  { state: "rent only", choices: { services: 0, rent: true }, says: "Rent or buy only" },
  { state: "buy only", choices: { services: 0, buy: true }, says: "Rent or buy only" },
  { state: "both", choices: { services: 0, rent: true, buy: true }, says: "Rent or buy only" },
  { state: "one service", choices: { services: 1 }, says: "Netflix" },
  // The third has a very long name.
  { state: "three services", choices: { services: 3 }, says: "Crave" },
  { state: "eight services", choices: { services: 8 }, says: "5 more" },
  { state: "failed", choices: { providers: "fails" }, says: "Where to watch did not load." },
];

const WIDTHS = [360, 390, 1360];

/** The line is 44px high at every width, and what is under it starts `under` below its top. */
async function everyWidth(page: Page, under: number[], state: string): Promise<void> {
  for (const [at, width] of WIDTHS.entries()) {
    await page.setViewportSize({ width, height: width < 1024 ? 844 : 900 });
    // Asked again until it holds: React swaps the part in, and while it does it has no height.
    let now = await shape(page);
    await expect
      .poll(async () => {
        now = await shape(page);
        return { state, width, ...now };
      })
      .toEqual({
        state,
        width,
        tall: 44,
        under: under[at] ?? expect.any(Number),
        texts: [],
        rows: 1,
      });
    under[at] ??= now.under;
    await neverSideways(page);
  }
}

test("the line is 44px high in every state, with what is under it in one place", async ({
  page,
  tmdb,
}) => {
  test.setTimeout(240_000);
  await artwork(page);
  const under: number[] = [];

  // Loading, then the answer, on one page: neither the line nor what is under it moves.
  const held = tmdb({ providers: "held", services: 3 });
  const seeded = await seedShowWithSeason(userId, { episodes: 2, watched: [1], tmdbId: held.tmdbId });
  await page.goto(`/titles/${seeded.libraryEntryId}`, { waitUntil: "commit" });
  await expect(loading(page)).toBeVisible(WAIT);
  await expect(progress(page)).toBeVisible(WAIT);
  await everyWidth(page, under, "loading");
  await page.setViewportSize(PHONE);
  const whileLoading = await places(page);
  await held.release("providers");
  await expect(line(page).getByText("Watch on")).toBeVisible(WAIT);
  await expect(loading(page)).toHaveCount(0);
  await expect.poll(() => places(page)).toEqual(whileLoading);
  await everyWidth(page, under, "answered");

  for (const { state, choices, says } of STATES) {
    await page.setViewportSize(PHONE);
    await page.goto(await show(tmdb, choices));
    await expect(line(page).getByText(says)).toBeVisible(WAIT);
    await expect(loading(page)).toHaveCount(0);
    await everyWidth(page, under, state);
  }

  // The last one failed; the rest of a long list, once asked for.
  await page.setViewportSize(PHONE);
  await page.goto(await show(tmdb, { services: 8 }));
  const five = line(page).getByRole("button", { name: "5 more" });
  await expect(five).toBeVisible(WAIT);
  await ready(five);
  await five.click();
  await expect(line(page).getByRole("listitem")).toHaveCount(8);
  await everyWidth(page, under, "all eight");
});

test("after 5 more the first it brought out has the focus and is in view", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  const url = await show(tmdb, { services: 8 });
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: width < 1024 ? 844 : 900 });
    await page.goto(url);
    const five = line(page).getByRole("button", { name: "5 more" });
    await expect(five).toBeAttached(WAIT);
    await ready(five);
    await five.focus();
    await page.keyboard.press("Enter");

    await expect(service(page, "Tubi TV")).toBeFocused();
    await inTheLine(page, service(page, "Tubi TV"));
    await neverSideways(page);
  }
});

test("a line that does not fit scrolls by touch and by keyboard", async ({ page, tmdb }) => {
  await artwork(page);
  await page.goto(await show(tmdb, { services: 3 }));
  const across = () => line(page).evaluate((el) => el.scrollLeft);
  await expect(line(page)).toHaveAttribute("tabindex", "0", WAIT);
  expect(await across()).toBe(0);

  const box = (await line(page).boundingBox())!;
  const touch = await page.context().newCDPSession(page);
  await touch.send("Input.synthesizeScrollGesture", {
    x: 300,
    y: Math.round(box.y + 22),
    xDistance: -220,
    gestureSourceType: "touch",
  });
  await expect.poll(across, WAIT).toBeGreaterThan(0);
  await neverSideways(page);

  await line(page).evaluate((el) => el.scrollTo({ left: 0, behavior: "instant" }));
  await expect.poll(across).toBe(0);
  // Tab from the control before it, as a reader reaches it.
  await main(page).getByRole("button", { name: /^List: add / }).focus();
  await page.keyboard.press("Tab");
  await expect(line(page)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect.poll(across, WAIT).toBeGreaterThan(0);

  // A line with room for all it holds is no tab stop.
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.goto(await show(tmdb, { services: 1 }));
  await expect(service(page, "Netflix")).toBeVisible(WAIT);
  await expect(line(page)).toHaveAttribute("tabindex", "-1", WAIT);
});

/** Holds, or drops, the requests a *Try again* makes: the page's POSTs. */
async function onRetries(page: Page, act: (route: Route) => unknown): Promise<void> {
  await page.route("**/titles/**", async (route) => {
    if (route.request().method() === "POST") await act(route);
    else await route.fallback();
  });
}

for (const [ends, fate, says] of [
  ["answered", "fails once", "Watch on"],
  ["failed again", "fails", "Where to watch did not load."],
] as const) {
  test(`Try again, ${ends}: the focus goes to the line and stays`, async ({ page, tmdb }) => {
    await artwork(page);
    await page.goto(await show(tmdb, { providers: fate }));
    await expect(tryAgain(page)).toBeVisible(WAIT);
    await ready(tryAgain(page));
    const before = await places(page);
    const answer = gate();
    await onRetries(page, async (route) => {
      await answer.shut;
      await route.continue();
    });

    await tryAgain(page).focus();
    await page.keyboard.press("Enter");
    await expect(loading(page)).toBeVisible(WAIT);
    await expect(tryAgain(page)).toHaveCount(0);
    await expect(line(page)).toBeFocused();
    // A keyboard's press, so the line has a ring.
    expect(await line(page).evaluate((el) => el.matches(":focus-visible"))).toBe(true);
    expect(await places(page)).toEqual(before);

    answer.open();
    await expect(line(page).getByText(says)).toBeVisible(WAIT);
    await expect(loading(page)).toHaveCount(0);
    await expect(line(page)).toBeFocused();
    expect(await places(page)).toEqual(before);
    expect(await line(page).evaluate((el: HTMLElement) => el.offsetHeight)).toBe(44);
  });
}

test("a Try again whose request is lost shows the failed line again, and can be pressed again", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  await page.goto(await show(tmdb, { providers: "fails once" }));
  await expect(tryAgain(page)).toBeVisible(WAIT);
  await ready(tryAgain(page));
  const before = await places(page);
  let lost = 0;
  await onRetries(page, (route) => {
    lost += 1;
    return route.abort();
  });

  await tryAgain(page).click();
  await expect.poll(() => lost, WAIT).toBe(1);
  await expect(tryAgain(page)).toBeVisible(WAIT);
  await expect(line(page).getByText("Where to watch did not load.")).toBeVisible();
  await expect(loading(page)).toHaveCount(0);
  await expect(line(page)).toBeFocused();
  expect(await places(page)).toEqual(before);

  await page.unroute("**/titles/**");
  await tryAgain(page).click();
  await expect(service(page, "Netflix")).toBeVisible(WAIT);
});

/** Keeps the body of every answer the page's own code is given to a POST. */
const keepAnswers = (page: Page) =>
  page.addInitScript(() => {
    const kept: string[] = [];
    const real = window.fetch;
    Object.assign(window, {
      kept,
      fetch: async (...args: Parameters<typeof fetch>) => {
        const response = await real(...args);
        if (args[1]?.method === "POST") void response.clone().text().then((body) => kept.push(body));
        return response;
      },
    });
  });
const answers = (page: Page) =>
  page.evaluate(() => (window as unknown as { kept: string[] }).kept.join(""));

test("a Try again that is never answered ends in the failed line, whatever lands later", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  await keepAnswers(page);
  await page.goto(await show(tmdb, { providers: "fails once" }));
  await expect(tryAgain(page)).toBeVisible(WAIT);
  await ready(tryAgain(page));
  const before = await places(page);
  const held: Route[] = [];
  await onRetries(page, (route) => held.push(route));

  await tryAgain(page).click();
  await expect.poll(() => held.length, WAIT).toBe(1);
  await expect(loading(page)).toBeVisible();
  // The app's own limit, which this waits out.
  await expect(tryAgain(page)).toBeVisible(WAIT);
  await expect(loading(page)).toHaveCount(0);
  expect(await places(page)).toEqual(before);

  // The answer lands after all, and the line stays as it said.
  await held[0]!.continue();
  await expect.poll(() => answers(page), WAIT).toContain("Netflix");
  // And past what React would draw of it.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 200))));
  await expect(tryAgain(page)).toBeVisible();
  await expect(service(page, "Netflix")).toHaveCount(0);

  // The read that landed is a press away.
  await page.unroute("**/titles/**");
  await tryAgain(page).click();
  await expect(service(page, "Netflix")).toBeVisible(WAIT);
});

/** To the library by the tab bar, so the app stays and only the page goes. */
async function leaveForLibrary(page: Page): Promise<void> {
  await page.locator('nav.phone-tab-bar a[href="/library"]').click();
  await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible(WAIT);
}

/** Holds every retry made from the page at `url`, and says which. */
async function holdRetriesFrom(page: Page, url: string): Promise<Route[]> {
  const held: Route[] = [];
  await page.route(`**${url}`, async (route) => {
    if (route.request().method() === "POST") held.push(route);
    else await route.fallback();
  });
  return held;
}

/** Presses the line's *Try again*, which reaches TMDB well inside a held one's 12 s. */
async function askedAtOnce(page: Page, title: FakeTitle): Promise<void> {
  await expect(tryAgain(page)).toBeVisible(WAIT);
  await ready(tryAgain(page));
  const before = title.asked("providers");
  await tryAgain(page).click();
  await expect.poll(() => title.asked("providers"), { timeout: 5_000 }).toBe(before + 1);
}

for (const waitingToo of [false, true]) {
  test(`a held Try again${waitingToo ? ", with two more waiting," : ""} does not follow the reader to another title`, async ({
    page,
    context,
    tmdb,
  }) => {
    // An account of its own: the library is cached for the one the other tests share.
    const reader = await seedFixtureSession();
    await context.addCookies([{ ...reader.cookie, domain: "localhost" }]);
    await artwork(page);
    const left = tmdb({ providers: "fails once", credits: "fails once", details: "fails once" });
    const next = tmdb({ providers: "fails once" });
    const inLibrary = ({ tmdbId }: FakeTitle) =>
      seedShowWithSeason(reader.userId, { episodes: 2, watched: [1], tmdbId });
    const leftUrl = `/titles/${(await inLibrary(left)).libraryEntryId}`;
    const { titleName } = await inLibrary(next);
    const held = await holdRetriesFrom(page, leftUrl);

    await page.goto(leftUrl);
    const others = ["Synopsis", "Cast & crew"].map((heading) =>
      section(page, heading).getByRole("button", { name: "Try again" }),
    );
    for (const button of [tryAgain(page), ...others]) {
      await expect(button).toBeVisible(WAIT);
      await ready(button);
    }
    await tryAgain(page).click();
    await expect.poll(() => held.length, WAIT).toBe(1);
    const asked = Date.now();
    if (waitingToo) {
      for (const button of others) await button.click();
      await expect(waiting(page, "Synopsis")).toBeVisible();
      await expect(waiting(page, "Cast & crew")).toBeVisible();
    }

    await leaveForLibrary(page);
    await page.getByRole("button", { name: titleName }).click();
    await expect(page.getByRole("heading", { level: 1, name: titleName })).toBeVisible(WAIT);
    await askedAtOnce(page, next);
    await expect(service(page, "Netflix")).toBeVisible(WAIT);

    if (!waitingToo) return;
    // Past the held one's 12 s, when the others' turn would have come.
    await page.waitForTimeout(asked + 14_000 - Date.now());
    expect([left.asked("details"), left.asked("credits")]).toEqual([1, 1]);
  });
}

test("a title come back to is a new visit, on a title that isn't in the library too", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  const film = tmdb({ providers: "fails" });
  const url = `/catalogue/film/${film.tmdbId}`;
  const held = await holdRetriesFrom(page, url);
  await page.goto(url);
  await expect(tryAgain(page)).toBeVisible(WAIT);
  await ready(tryAgain(page));
  await tryAgain(page).click();
  await expect.poll(() => held.length, WAIT).toBe(1);

  await leaveForLibrary(page);
  await page.unroute(`**${url}`);
  await page.goBack();
  await askedAtOnce(page, film);
});

for (const [read, heading] of [
  ["details", "Synopsis"],
  ["credits", "Cast & crew"],
] as const) {
  test(`a lost Try again on the ${heading.toLowerCase()} ends failed too`, async ({
    page,
    tmdb,
  }) => {
    await artwork(page);
    await page.goto(await show(tmdb, { [read]: "fails once" }));
    const again = section(page, heading).getByRole("button", { name: "Try again" });
    await expect(again).toBeVisible(WAIT);
    await ready(again);
    let lost = 0;
    await onRetries(page, (route) => {
      lost += 1;
      return route.abort();
    });

    await again.click();
    await expect.poll(() => lost, WAIT).toBe(1);
    await expect(again).toBeVisible(WAIT);
    await expect(waiting(page, heading)).toHaveCount(0);
  });
}

test("the credit is on the page with the cast held back, failed and empty", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  const held = tmdb({ credits: "held" });
  const seeded = await seedFilm(userId, { tmdbId: held.tmdbId });
  await page.goto(`/titles/${seeded.libraryEntryId}`, { waitUntil: "commit" });
  await expect(waiting(page, "Cast & crew")).toBeVisible(WAIT);
  await expect(credit(page)).toBeVisible();
  await held.release("credits");
  await expect(member(page, "Meat Loaf")).toBeVisible(WAIT);
  await expect(credit(page)).toBeVisible();
  // Under the cast.
  expect(await layoutTop(credit(page))).toBeGreaterThan(await layoutTop(row(page)));

  await page.goto(await film(tmdb, { credits: "fails" }));
  await expect(section(page, "Cast & crew").getByRole("button", { name: "Try again" })).toBeVisible(
    WAIT,
  );
  await expect(credit(page)).toBeVisible();

  await page.goto(await film(tmdb, { cast: false, crew: false }));
  await expect(main(page).getByRole("heading", { name: "Cast", exact: true })).toBeVisible(WAIT);
  await expect(main(page).getByText("Nothing listed.")).toBeVisible();
  await expect(credit(page)).toBeVisible();

  // A title that isn't in the library has it too.
  await page.goto(`/catalogue/film/${tmdb({ cast: false }).tmdbId}`);
  await expect(main(page).getByText("David Fincher (Director)")).toBeVisible(WAIT);
  await expect(credit(page)).toBeVisible();
  await expect(service(page, "Netflix")).toBeVisible(WAIT);
});

test("the cast is headed Cast when there is no crew, and Cast & crew until that is known", async ({
  page,
  tmdb,
}) => {
  await artwork(page);
  const held = tmdb({ credits: "held", crew: false });
  const seeded = await seedFilm(userId, { tmdbId: held.tmdbId });
  await page.goto(`/titles/${seeded.libraryEntryId}`, { waitUntil: "commit" });
  await expect(waiting(page, "Cast & crew")).toBeVisible(WAIT);
  await held.release("credits");

  await expect(main(page).getByRole("heading", { name: "Cast", exact: true })).toBeVisible(WAIT);
  await expect(main(page).getByRole("heading", { name: "Cast & crew" })).toHaveCount(0);
  await expect(member(page, "Meat Loaf")).toBeVisible();
});
