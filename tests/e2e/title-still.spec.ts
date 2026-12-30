import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page, type Request, type Route } from "@playwright/test";

import { test, type Choices, type FakeTitle } from "./support/fake-title";
import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { settled } from "./support/view-transition";

/**
 * Issue #716 — once a title's page has replaced its loading screen, **nothing above the
 * synopsis moves**, however slowly each of the three reads arrives and whether or not it
 * fails; and the progress line follows every tick.
 *
 * It reads places, never time, once the entrances are over, because each part rises into
 * place as it arrives. The titles are the fixture's, and TMDB's answers about them are
 * `support/fake-tmdb.mjs`'s. Headless Chromium draws no scrollbar, so a shift that only a
 * scrollbar would make is not seen here.
 */

/** Only stops a hang. */
const WAIT = { timeout: 30_000 };

const AUTH = path.join(__dirname, ".auth", "title-still.json");
let userId: string;
/** Holds the titles the reader here hasn't added. */
let otherId: string;

test.use({ storageState: AUTH });
// Room for a `WAIT` inside a test, which the default limit is no longer than.
test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  mkdirSync(path.dirname(AUTH), { recursive: true });
  const session = await seedFixtureSession();
  userId = session.userId;
  writeFileSync(AUTH, JSON.stringify(toStorageState(session), null, 2));
  otherId = (await seedFixtureSession()).userId;
});

const DRAWN = `<svg xmlns="http://www.w3.org/2000/svg" width="185" height="278"><rect width="185" height="278" fill="#888"/></svg>`;

test.beforeEach(async ({ page }) => {
  await page.route("https://image.tmdb.org/**", (route) =>
    route.fulfill({ contentType: "image/svg+xml", body: DRAWN }),
  );
});

const SHORT = "Severance";
const LONG = "Dr. Strangelove or: How I Learned to Stop Worrying and Love the Bomb";

type Kind = "a show you have" | "a show you haven't added";
const KINDS: readonly Kind[] = ["a show you have", "a show you haven't added"];

/**
 * A show with five episodes in its first season, the first watched, and two in its second;
 * for one you haven't added it is in somebody else's library, so it is mirrored all the same.
 */
async function show(
  tmdb: (choices?: Choices) => FakeTitle,
  kind: Kind,
  name: string,
  choices?: Choices,
) {
  const title = tmdb(choices);
  const owned = kind === "a show you have";
  const seeded = await seedShowWithSeason(owned ? userId : otherId, {
    episodes: 5,
    watched: owned ? [1] : [],
    nextSeason: 2,
    tmdbId: title.tmdbId,
    name,
  });
  return {
    title,
    url: owned ? `/titles/${seeded.libraryEntryId}` : `/catalogue/show/${title.tmdbId}`,
  };
}

// In the page's `main`: while it streams, React holds a second, hidden copy outside it.
const main = (page: Page) => page.getByRole("main");
const whereLine = (page: Page) => main(page).getByRole("group", { name: "Where to watch" });
/** The synopsis's section, waiting, answered or failed: what holds its hidden name. */
const synopsisSection = (page: Page) =>
  main(page).getByText("Synopsis", { exact: true }).locator("xpath=..");
const synopsisText = (page: Page) => main(page).getByText("A show the fixture made up.");
const genres = (page: Page) => main(page).getByText("Drama, Crime", { exact: true });
const netflix = (page: Page) => whereLine(page).getByText("Netflix", { exact: true });
const castName = (page: Page) => main(page).getByText("Meat Loaf", { exact: true });
const castSection = (page: Page) =>
  main(page)
    .locator("div")
    .filter({ has: page.getByRole("heading", { name: "Cast & crew", exact: true }) })
    .last();
const tryAgain = (section: Locator) => section.getByRole("button", { name: "Try again" });
const waiting = (page: Page, words: string) =>
  main(page).getByRole("status").filter({ hasText: words });
/** The line under the progress bar. */
const progress = (page: Page) => main(page).getByText(/ in season \d/);

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Every entrance is over: no loading screen and no screen change, the fonts in, and no
 * animation on the page's clock that will ever end still running.
 */
async function still(page: Page): Promise<void> {
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible(WAIT);
  await settled(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (one) =>
          one.timeline !== document.timeline ||
          one.playState !== "running" ||
          one.effect?.getComputedTiming().endTime === Infinity,
      ),
  );
}

/** Where everything above the synopsis is, and where the synopsis starts, at the top. */
async function places(page: Page, kind: Kind): Promise<Record<string, Box>> {
  await still(page);
  // Not put there: a page that scrolled itself while it loaded has moved.
  expect(await page.evaluate(() => scrollY), "scrolled").toBe(0);
  const owned = kind === "a show you have";
  const parts: Record<string, Locator> = {
    back: main(page).getByRole("link", { name: /^Back to/ }),
    poster: main(page).locator(".hero-recede-poster"),
    name: main(page).getByRole("heading", { level: 1 }),
    line: main(page).getByText(/^Series · /),
    button: owned
      ? main(page).getByRole("button", { name: /^Mark Season 1, Episode 2/ }).first()
      : main(page).getByRole("button", { name: /^Add .* to your library$/ }),
    list: main(page).getByRole("button", { name: /^List: add/ }),
    where: whereLine(page),
    synopsis: synopsisSection(page),
    ...(owned
      ? { state: main(page).getByText("Watching", { exact: true }), progress: progress(page) }
      : {}),
  };
  const found: Record<string, Box> = {};
  for (const [part, locator] of Object.entries(parts)) {
    const box = await locator.boundingBox();
    expect(box, part).not.toBeNull();
    found[part] = box!;
  }
  return found;
}

/** Every part is where it was, to 1px. Of the synopsis only its start: it may grow. */
async function unmoved(page: Page, kind: Kind, before: Record<string, Box>, after: string) {
  const now = await places(page, kind);
  const moved: string[] = [];
  for (const [part, was] of Object.entries(before)) {
    const sides = part === "synopsis" ? (["x", "y"] as const) : (["x", "y", "width", "height"] as const);
    for (const side of sides) {
      const by = now[part]![side] - was[side];
      if (Math.abs(by) > 1) moved.push(`${part}.${side} by ${by.toFixed(1)}`);
    }
  }
  expect(moved, after).toEqual([]);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
    `sideways ${after}`,
  ).toBeLessThanOrEqual(0);
}

/** The synopsis while it loads is as high as three lines of the synopsis. */
const heightOf = (locator: Locator) => locator.evaluate((el: HTMLElement) => el.offsetHeight);
const threeLines = (page: Page) =>
  synopsisText(page).evaluate((p) => 3 * parseFloat(getComputedStyle(p).lineHeight));

const SIZES = [
  { width: 390, height: 844, name: SHORT },
  { width: 390, height: 844, name: LONG },
  { width: 1024, height: 768, name: LONG },
  { width: 1280, height: 800, name: LONG },
  { width: 1360, height: 900, name: SHORT },
] as const;

for (const { width, height, name } of SIZES) {
  for (const kind of KINDS) {
    const what = `${kind}, ${width} wide, ${name === LONG ? "a long name" : "a short name"}`;

    test(`${what}: nothing above the synopsis moves as each held read is answered`, async ({
      page,
      tmdb,
    }) => {
      await page.setViewportSize({ width, height });
      const { title, url } = await show(tmdb, kind, name, {
        details: "held",
        credits: "held",
        providers: "held",
      });
      // Not the load event: a page with a held read never finishes loading.
      await page.goto(url, { waitUntil: "commit" });
      for (const words of ["Synopsis", "Cast & crew", "Where to watch"]) {
        await expect(waiting(page, words)).toBeVisible(WAIT);
      }
      const before = await places(page, kind);
      const holding = await heightOf(synopsisSection(page));

      await title.release("providers");
      await expect(netflix(page)).toBeVisible(WAIT);
      await unmoved(page, kind, before, "after where to watch");

      await title.release("credits");
      await expect(castName(page)).toBeVisible(WAIT);
      await unmoved(page, kind, before, "after the cast");

      await title.release("details");
      await expect(synopsisText(page)).toBeVisible(WAIT);
      await expect(genres(page)).toBeVisible();
      await unmoved(page, kind, before, "after the synopsis");
      expect(Math.abs(holding - (await threeLines(page)))).toBeLessThanOrEqual(1);
    });

    test(`${what}: nothing above the synopsis moves as each held read fails`, async ({
      page,
      tmdb,
    }) => {
      await page.setViewportSize({ width, height });
      const { title, url } = await show(tmdb, kind, name, {
        details: "held then fails",
        credits: "held then fails",
        providers: "held then fails",
      });
      await page.goto(url, { waitUntil: "commit" });
      for (const words of ["Synopsis", "Cast & crew", "Where to watch"]) {
        await expect(waiting(page, words)).toBeVisible(WAIT);
      }
      const before = await places(page, kind);

      await title.release("providers");
      await expect(tryAgain(whereLine(page))).toBeVisible(WAIT);
      await unmoved(page, kind, before, "after where to watch failed");

      await title.release("credits");
      await expect(tryAgain(castSection(page))).toBeVisible(WAIT);
      await unmoved(page, kind, before, "after the cast failed");

      await title.release("details");
      await expect(tryAgain(synopsisSection(page))).toBeVisible(WAIT);
      await unmoved(page, kind, before, "after the synopsis failed");
      // A failed read says so, and is never read as no synopsis or no genres.
      await expect(synopsisSection(page)).toContainText("This did not load");
      await expect(synopsisText(page)).toHaveCount(0);
      await expect(genres(page)).toHaveCount(0);
    });
  }
}

/** A press before React has the button is lost. */
const ready = (button: Locator) =>
  expect
    .poll(
      () => button.evaluate((el) => Object.keys(el).some((key) => key.startsWith("__reactProps"))),
      WAIT,
    )
    .toBe(true);

const isAction = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/**
 * A save, by what it sends: an object naming the library entry. A read that is a server action
 * sends no such name, so holding saves never holds one.
 */
const isSave = (request: Request) =>
  request.headers()["next-action"] !== undefined &&
  (request.postData() ?? "").includes('"libraryEntryId"');

/** The page's server actions that `which` names, from here on, each held until it is let
 *  through or lost. */
async function holdActions(page: Page, which: (request: Request) => boolean = () => true) {
  const held: Route[] = [];
  await page.route("**/*", (route) => {
    if (!isAction(route) || !which(route.request())) return route.fallback();
    held.push(route);
  });
  const next = async () => {
    await expect.poll(() => held.length, WAIT).toBeGreaterThan(0);
    return held.shift()!;
  };
  return {
    /** Lets the oldest one reach the server, and waits for the server's answer. */
    land: async () => {
      const route = await next();
      const answered = page.waitForResponse((one) => one.request() === route.request(), WAIT);
      await route.fallback();
      await answered;
    },
    /** Drops the oldest one: no answer ever comes. */
    lose: async () => (await next()).abort(),
    /** Waits until one is held, so the page is waiting on it. */
    asked: () => expect.poll(() => held.length, WAIT).toBeGreaterThan(0),
  };
}

for (const { width, height } of [
  { width: 390, height: 844 },
  { width: 1360, height: 900 },
]) {
  for (const kind of KINDS) {
    test(`${kind}, ${width} wide: nothing above moves through a lost Try again and a good one`, async ({
      page,
      tmdb,
    }) => {
      await page.setViewportSize({ width, height });
      const { url } = await show(tmdb, kind, SHORT, {
        details: "fails once",
        credits: "fails once",
        providers: "fails once",
      });
      await page.goto(url);
      const sections = [
        { section: whereLine(page), words: "Where to watch", answer: netflix(page) },
        { section: synopsisSection(page), words: "Synopsis", answer: synopsisText(page) },
        { section: castSection(page), words: "Cast & crew", answer: castName(page) },
      ];
      for (const { section } of sections) {
        await expect(tryAgain(section)).toBeVisible(WAIT);
        await ready(tryAgain(section));
      }
      const before = await places(page, kind);
      const actions = await holdActions(page);
      // A press scrolls its button into view; the places are read from the top.
      const toTop = () => page.evaluate(() => scrollTo(0, 0));

      for (const { section, words, answer } of sections) {
        await tryAgain(section).click();
        await actions.asked();
        await expect(waiting(page, words)).toBeVisible();
        await toTop();
        await unmoved(page, kind, before, `while ${words} is tried again`);
        const holding = words === "Synopsis" ? await heightOf(synopsisSection(page)) : null;
        await actions.lose();
        await expect(tryAgain(section)).toBeVisible(WAIT);
        await toTop();
        await unmoved(page, kind, before, `after the ${words} retry was lost`);

        await tryAgain(section).click();
        await actions.land();
        await expect(answer).toBeVisible(WAIT);
        await toTop();
        await unmoved(page, kind, before, `after ${words} answered`);
        if (holding !== null) {
          expect(Math.abs(holding - (await threeLines(page)))).toBeLessThanOrEqual(1);
        }
      }
    });
  }
}

test("a synopsis TMDB never answers fails at the app's own limit, and nothing above moves", async ({
  page,
  tmdb,
}) => {
  const kind = "a show you have";
  const { url } = await show(tmdb, kind, SHORT, { details: "never" });
  await page.goto(url, { waitUntil: "commit" });
  await expect(netflix(page)).toBeVisible(WAIT);
  const before = await places(page, kind);
  await expect(tryAgain(synopsisSection(page))).toBeVisible(WAIT);
  await unmoved(page, kind, before, "after the synopsis ran out of time");
});

test.describe("the progress line follows every tick", () => {
  // Tall enough that the whole season is on screen at once: a stroke is drawn over rows the
  // reader can see.
  test.use({ viewport: { width: 1280, height: 1800 }, contextOptions: { reducedMotion: "reduce" } });

  const START = "1 of 5 in season 1, 6 episodes left in all";

  const tick = (page: Page, episode: number) =>
    main(page).getByRole("region", { name: "Episodes" }).getByRole("button", {
      name: `Mark Season 1, Episode ${episode} — Fixture Episode ${episode} watched`,
    });
  const mainButton = (page: Page, episode: number) =>
    main(page).getByRole("button", { name: `Mark Season 1, Episode ${episode}` }).first();
  const undo = (page: Page) => page.getByRole("button", { name: /^Undo/ });
  const lost = (page: Page) => page.getByRole("alert").filter({ hasText: "That did not save" });

  async function open(page: Page, tmdb: (choices?: Choices) => FakeTitle) {
    const { url } = await show(tmdb, "a show you have", SHORT);
    await page.goto(url);
    await still(page);
    await expect(progress(page)).toHaveText(START);
    await ready(tick(page, 2));
    return url;
  }

  test("a mark and its Undo: on their way, answered, and the Undo lost once", async ({
    page,
    tmdb,
  }) => {
    await open(page, tmdb);
    const actions = await holdActions(page, isSave);
    const marked = "2 of 5 in season 1, 5 episodes left in all";

    await tick(page, 2).click();
    await actions.asked();
    await expect(progress(page)).toHaveText(marked);
    await actions.land();
    await expect(tick(page, 2)).toHaveCount(0);
    await expect(progress(page)).toHaveText(marked);

    await undo(page).click();
    await actions.asked();
    await expect(progress(page)).toHaveText(START);
    // Lost, the mark is still saved, so the words go back to counting it.
    await actions.lose();
    await expect(lost(page)).toBeVisible(WAIT);
    await expect(progress(page)).toHaveText(marked);

    await lost(page).getByRole("button", { name: "Try again" }).click();
    await actions.asked();
    await expect(progress(page)).toHaveText(START);
    await actions.land();
    await expect(lost(page)).toHaveCount(0, WAIT);
    await expect(tick(page, 2)).toBeEnabled();
    await expect(progress(page)).toHaveText(START);
    await page.reload();
    await expect(progress(page)).toHaveText(START, WAIT);
  });

  test("a stroke and its Undo move the season and the count", async ({ page, tmdb }) => {
    const url = await open(page, tmdb);
    // The stroke's write and its Undo's, answered.
    let answered = 0;
    page.on("response", (one) => {
      if (isSave(one.request())) answered += 1;
    });
    const start = (await tick(page, 2).boundingBox())!;
    const last = (await tick(page, 5).boundingBox())!;
    await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
    await page.mouse.down();
    await expect(tick(page, 2)).toHaveAttribute("data-painting", "", WAIT);
    await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, { steps: 16 });
    await expect(tick(page, 5).locator(".bg-text")).toBeVisible();
    await page.mouse.up();

    // Season 1 is done, so the season shown is the next episode's, as *Up next* has it.
    const painted = "0 of 2 in season 2, 2 episodes left in all";
    await expect(progress(page)).toHaveText(painted);
    await undo(page).click();
    await expect(progress(page)).toHaveText(START);
    await expect.poll(() => answered, WAIT).toBe(2);
    await expect(tick(page, 2)).toBeEnabled(WAIT);
    await expect(progress(page)).toHaveText(START);
    await page.goto(url);
    await expect(progress(page)).toHaveText(START, WAIT);
  });

  test("a lost save puts the words back, and its retry moves them again", async ({
    page,
    tmdb,
  }) => {
    await open(page, tmdb);
    const actions = await holdActions(page, isSave);
    const marked = "2 of 5 in season 1, 5 episodes left in all";

    await mainButton(page, 2).click();
    await actions.asked();
    await expect(progress(page)).toHaveText(marked);
    await actions.lose();
    await expect(lost(page)).toBeVisible(WAIT);
    await expect(progress(page)).toHaveText(START);

    await lost(page).getByRole("button", { name: "Try again" }).click();
    await actions.land();
    await expect(lost(page)).toHaveCount(0, WAIT);
    await expect(progress(page)).toHaveText(marked);
    await page.reload();
    await expect(progress(page)).toHaveText(marked, WAIT);
  });

  test("two marks at once, one of them lost: the words count the one that saved", async ({
    page,
    tmdb,
  }) => {
    await open(page, tmdb);
    const actions = await holdActions(page, isSave);

    await tick(page, 3).click();
    await tick(page, 4).click();
    await expect(progress(page)).toHaveText("3 of 5 in season 1, 4 episodes left in all");
    await actions.lose();
    await actions.land();
    await expect(lost(page)).toBeVisible(WAIT);
    const saved = "2 of 5 in season 1, 5 episodes left in all";
    await expect(progress(page)).toHaveText(saved);
    await expect(tick(page, 4)).toHaveCount(0);
    await page.reload();
    await expect(progress(page)).toHaveText(saved, WAIT);
  });
});
