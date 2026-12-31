import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";
import sharp from "sharp";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFilm } from "./support/fixture-film";
import {
  seedShowWithSeason,
  seedUnwatchedTitle,
  type SeededTitle,
} from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import {
  duration,
  freezeTransition,
  recordTransitions,
  releaseTransition,
  runningTransition,
  settled,
  transitions,
  waitForFrozen,
} from "./support/view-transition";

/**
 * Issue #647: a pressed poster grows into its place on the title page, as a copy flown by
 * `app/poster-flight.ts`.
 *
 * On a phone (#699) that is the only movement: the title has one place on its loading screen
 * and its page, no view transition runs under the copy, and the copy moves by `transform`
 * and `opacity` alone. From `lg:` the screen still fades under it.
 *
 * Nothing here times a flight. It is paused the moment it is made, stepped to the points being
 * looked at, and let go when the test says, so a slow machine sees the same positions as a
 * fast one. The tests that let it run while its target moves look only at the order of
 * things. Beside that, every frame from the press on counts how many pictures of the pressed
 * title are showing: it is always one.
 */

declare global {
  interface Window {
    __grow?: Animation[];
    __inside?: Animation[];
    __copies?: number;
    /** Set by a test that lets the flight run by itself. */
    __free?: boolean;
    __flown?: Promise<{ frames: Flown[]; landed: boolean }>;
    __pressed?: Box | null;
    __shown?: number[];
  }
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One frame of a flight that runs by itself: what is drawn, and the flight's own time. */
interface Frame {
  copy: Pick<Box, "x" | "y" | "width">;
  target: Pick<Box, "x" | "y" | "width">;
  clock: number;
  corner: number;
}

/** One frame of a flight whose target moves from the first: `target` is where the copy was last
 *  aimed, and `inside` the time of the initials' own animation. */
interface Flown extends Omit<Frame, "corner"> {
  inside: number | null;
}

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true };
const DESKTOP = { viewport: { width: 1360, height: 900 }, hasTouch: false, isMobile: false };
/** A limit that only stops a hang. */
const PATIENCE = { timeout: 30_000 };
const DAY = 24 * 60 * 60 * 1000;

/** Library's: titles not started. The second in the row has no artwork. */
let library: SeededTitle[];
let bare: SeededTitle;
/** Tonight's featured show, a show in a row under it, and a film on the shelf. */
let featured: SeededTitle;
let row: SeededTitle;
let readyFilm: SeededTitle;
/** A show one episode from its end, whose row flies to a tab when it is marked. */
let finishing: SeededTitle;
let watchedFilm: SeededTitle;
/** Coming up's: a show with an episode on the way, and a film. */
let awaitedShow: SeededTitle;
let awaitedFilm: SeededTitle;
/** A watched film with no artwork: You's, so its link has the loading screen fetched. */
let bareFilm: SeededTitle;
/** Deleted by the test that opens it. */
let gone: SeededTitle;
/** A dropped film: Library draws its poster at half opacity. */
let dropped: SeededTitle;
let listId: string;

test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  const session = await seedFixtureSession();
  const user = session.userId;

  library = [];
  for (let i = 0; i < 3; i += 1) library.push(await seedUnwatchedTitle(user, "show"));
  bare = await seedUnwatchedTitle(user, "show");
  gone = await seedUnwatchedTitle(user, "show");
  row = await seedShowWithSeason(user, {
    episodes: 3,
    watched: [1],
    watchedAt: new Date(Date.now() - 2 * DAY),
  });
  awaitedShow = await seedShowWithSeason(user, {
    episodes: 2,
    watched: [1, 2],
    watchedAt: new Date(Date.now() - 3 * DAY),
  });
  featured = await seedShowWithSeason(user, { episodes: 3, watched: [1] });
  readyFilm = await seedFilm(user);
  finishing = await seedShowWithSeason(user, {
    episodes: 2,
    watched: [1],
    watchedAt: new Date(Date.now() - 4 * DAY),
  });
  watchedFilm = await seedFilm(user, { watched: true });
  awaitedFilm = await seedFilm(user, { released: false });
  bareFilm = await seedFilm(user, { watched: true });
  dropped = await seedFilm(user, { abandoned: true });

  const pool = createPool(requireDatabaseUrl());
  try {
    const db = drizzle(pool, { schema });
    const entries = await db
      .select({ id: schema.libraryEntry.id, titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(
        inArray(
          schema.libraryEntry.id,
          [bare, bareFilm, awaitedShow, library[0]!].map((one) => one.libraryEntryId),
        ),
      );
    const titleOf = (seeded: SeededTitle) =>
      entries.find((entry) => entry.id === seeded.libraryEntryId)!.titleId;

    await db
      .update(schema.title)
      .set({ posterPath: null })
      .where(inArray(schema.title.id, [titleOf(bare), titleOf(bareFilm)]));
    await db.insert(schema.episode).values({
      titleId: titleOf(awaitedShow),
      tmdbEpisodeId: Math.floor(Math.random() * 2_000_000_000),
      seasonNo: 1,
      episodeNo: 3,
      name: "Still to come",
      airDate: new Date(Date.now() + 5 * DAY).toISOString().slice(0, 10),
    });

    const [list] = await db
      .insert(schema.list)
      .values({ userId: user, name: "Fade list" })
      .returning({ id: schema.list.id });
    listId = list!.id;
    await db
      .insert(schema.listMembership)
      .values({ listId, titleId: titleOf(library[0]!), userId: user, position: 0 });
  } finally {
    await pool.end();
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(
    path.join(authDir, "poster-grow-session.json"),
    JSON.stringify(toStorageState(session), null, 2),
  );
});

test.use({ storageState: path.join(__dirname, ".auth", "poster-grow-session.json") });

test.beforeEach(async ({ page }) => {
  await drawArtwork(page);
  await recordTransitions(page);
  await page.addInitScript(() => {
    window.__grow = [];
    window.__inside = [];
    window.__copies = 0;
    new MutationObserver((changes) => {
      for (const change of changes) {
        for (const node of change.addedNodes) {
          if (node instanceof HTMLElement && node.classList.contains("poster-grow")) {
            window.__copies! += 1;
          }
        }
      }
    }).observe(document, { childList: true, subtree: true });
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<typeof animate>) {
      const animation = animate.apply(this, args);
      /* The copy's flight, and whatever moves inside it with the flight. */
      if (this.closest(".poster-grow") !== null) {
        if (!window.__free) {
          /* Once the flight has been given its start time, which would set it going again. */
          queueMicrotask(() => {
            animation.pause();
            animation.currentTime = 0;
          });
        }
        (this.classList.contains("poster-grow") ? window.__grow! : window.__inside!).push(animation);
      }
      return animation;
    };
    /* Where the pressed poster is drawn, frame by frame from the press for as long as it is
       on the page: the last of these is where the copy has to leave from. It is still
       shrunk from the press when the click lands, and springs back after. */
    document.addEventListener(
      "click",
      (event) => {
        const poster = (event.target as Element).closest("a, button")?.querySelector(".poster");
        window.__pressed = null;
        const watch = () => {
          if (!poster?.isConnected) return;
          const box = poster.getBoundingClientRect();
          window.__pressed = { x: box.x, y: box.y, width: box.width, height: box.height };
          requestAnimationFrame(watch);
        };
        watch();
      },
      true,
    );
  });
});

/** The fixtures' posters are not on TMDB, so each is drawn here: a colour of its own. */
async function drawArtwork(page: Page): Promise<void> {
  await page.route("https://image.tmdb.org/**", async (route) => {
    const name = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    const hue = [...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) % 360;
    await route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="hsl(${hue} 60% 45%)"/><circle cx="100" cy="110" r="60" fill="white"/></svg>`,
    });
  });
}

/** Counts, on every frame, the pictures of this title that are showing. */
async function countPosters(page: Page, title: SeededTitle): Promise<void> {
  await page.evaluate((file) => {
    window.__shown = [];
    const count = () => {
      window.__shown!.push(
        [...document.querySelectorAll(".poster")].filter(
          (poster) =>
            /* Coming up draws a title's poster again in its day of the 7: that one never
               travels, and goes with the screen (#775). */
            poster.closest('ol[aria-label="The next 7 days"]') === null &&
            poster.querySelector(`img[src$="${file}"]`) !== null &&
            getComputedStyle(poster).visibility === "visible" &&
            poster.getClientRects().length > 0,
        ).length,
      );
      requestAnimationFrame(count);
    };
    count();
  }, title.posterPath);
}

async function alwaysOnePoster(page: Page): Promise<void> {
  await nextFrames(page);
  const shown = await page.evaluate(() => window.__shown ?? []);
  expect(shown.length).toBeGreaterThan(2);
  expect(shown.filter((count) => count !== 1)).toEqual([]);
}

async function nextFrames(page: Page): Promise<void> {
  await page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
}

const flying = (page: Page) => page.locator("body > .poster-grow");

/** A poster's corner as it is drawn: its radius, scaled with its box. */
const cornerOf = (poster: Locator): Promise<number> =>
  poster.evaluate((one) => {
    const box = one as HTMLElement;
    const scale = box.getBoundingClientRect().width / box.offsetWidth;
    return parseFloat(getComputedStyle(box).borderTopLeftRadius) * scale;
  });

/** What the latest flight animates. */
const flightProperties = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    const frames = (window.__grow!.at(-1)!.effect as KeyframeEffect).getKeyframes();
    const timing = ["offset", "computedOffset", "easing", "composite"];
    return [...new Set(frames.flatMap((frame) => Object.keys(frame)))]
      .filter((key) => !timing.includes(key))
      .sort();
  });

/** The initials of a poster with no artwork, as drawn: the letters' centre and width, and as
 *  `height` their type size. Not the height of the letters' box, which the font rounds. */
const initialsOf = (poster: Locator): Promise<Box> =>
  poster.locator(":scope > span").evaluate((span) => {
    const letters = document.createRange();
    letters.selectNodeContents(span);
    const box = letters.getBoundingClientRect();
    /* The tile's scale and the letters' own, together: the span fills the tile. */
    const scale = span.getBoundingClientRect().width / parseFloat(getComputedStyle(span).width);
    return {
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
      width: box.width,
      height: parseFloat(getComputedStyle(span).fontSize) * scale,
    };
  });

/** The title page's poster, or its loading screen's. */
const titlePoster = (page: Page, title: SeededTitle) =>
  page.locator(`[data-title-poster="${title.libraryEntryId}"] .poster`);

async function flightStarted(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__grow!.length > 0, undefined, PATIENCE);
}

/** Holds the copy at `fraction` of its flight and answers where it is drawn. */
async function copyAt(page: Page, fraction: number): Promise<Box> {
  await page.evaluate((at) => {
    const inside = window.__inside!.filter(
      (one) => (one.effect as KeyframeEffect).target?.isConnected,
    );
    for (const moving of [window.__grow!.at(-1)!, ...inside]) {
      /* `freezeTransition` finishes it, and a finished one would run on from a new time. */
      moving.pause();
      moving.currentTime = at * Number(moving.effect!.getTiming().duration);
    }
  }, fraction);
  await nextFrames(page);
  return (await flying(page).boundingBox())!;
}

const opacityOf = (element: Locator): Promise<number> =>
  element.evaluate((one) => Number(getComputedStyle(one).opacity));

/** Waits out the CSS transitions on the copy and inside it, which `copyAt` does not step. */
async function fadesDone(page: Page): Promise<void> {
  await flying(page).evaluate((copy) =>
    Promise.all(
      copy
        .getAnimations({ subtree: true })
        .filter((one) => one instanceof CSSTransition)
        .map((one) => one.finished),
    ),
  );
}

function near(actual: Box, expected: Box, within: number): void {
  for (const side of ["x", "y", "width", "height"] as const) {
    expect(
      Math.abs(actual[side] - expected[side]),
      `${side}: ${JSON.stringify(actual)} against ${JSON.stringify(expected)}`,
    ).toBeLessThanOrEqual(within);
  }
}

/** Lets the copy land, and checks that nothing of the flight is left. */
async function land(page: Page, title: SeededTitle): Promise<void> {
  await page.evaluate(() => window.__grow!.at(-1)!.play());
  await expect(flying(page)).toHaveCount(0, PATIENCE);
  await nothingLeft(page);
  await expect(titlePoster(page, title)).toBeVisible();
  await expect(titlePoster(page, title)).not.toHaveCSS("box-shadow", "none");
}

async function nothingLeft(page: Page): Promise<void> {
  await expect(page.locator(".poster-grow")).toHaveCount(0);
  await expect(page.locator("html[data-poster-growing]")).toHaveCount(0);
  /* A phone's flight takes view transitions away from the document (#699): given back. */
  await expect
    .poll(() => page.evaluate(() => Object.hasOwn(document, "startViewTransition")), PATIENCE)
    .toBe(false);
}

/** The whole of one flight: start, the way there, the landing, and the page beneath.
 *  `before` is how many view transitions had run when the poster was pressed, and `corner`
 *  the pressed poster's radius. */
async function followsItsPoster(
  page: Page,
  title: SeededTitle,
  { before, corner }: { readonly before: number; readonly corner: number },
): Promise<void> {
  const phone = page.viewportSize()!.width < 1024;
  await flightStarted(page);
  await expect(page).toHaveURL(`/titles/${title.libraryEntryId}`, PATIENCE);
  const pressed = (await page.evaluate(() => window.__pressed))!;

  const start = await copyAt(page, 0);
  near(start, pressed, 1);
  /* Its corner is still the pressed poster's as it sets off. */
  expect(Math.abs((await cornerOf(flying(page))) - corner)).toBeLessThanOrEqual(0.5);
  await expect(titlePoster(page, title)).toBeHidden();
  await expect(titlePoster(page, title)).toHaveCSS("box-shadow", "none");

  /* The real page, not only its loading screen: the copy follows its poster there. */
  await expect(page.locator("h1", { hasText: title.titleName })).toBeVisible(PATIENCE);
  await nextFrames(page);
  /* The flight is held, so every change of screen so far has been under the copy. */
  if (phone) {
    expect((await transitions(page)).length).toBe(before);
    expect(await flightProperties(page)).toEqual(["opacity", "transform"]);
  } else {
    expect((await transitions(page)).length).toBeGreaterThan(before);
  }
  const quarter = await copyAt(page, 0.25);
  const half = await copyAt(page, 0.5);
  const halfCorner = await cornerOf(flying(page));
  const end = await copyAt(page, 1);
  const target = (await titlePoster(page, title).boundingBox())!;
  near(end, target, 1);
  await expect(titlePoster(page, title)).toBeHidden();
  const landed = await cornerOf(titlePoster(page, title));
  expect(Math.abs((await cornerOf(flying(page))) - landed)).toBeLessThanOrEqual(0.5);
  /* And on a phone it goes from the one to the other, not past either. */
  if (phone) {
    expect(halfCorner).toBeGreaterThanOrEqual(Math.min(corner, landed) - 0.5);
    expect(halfCorner).toBeLessThanOrEqual(Math.max(corner, landed) + 0.5);
  }

  /* On its way: each step is nearer than the last, and none has arrived early. */
  const left = (box: Box) =>
    Math.hypot(box.x - target.x, box.y - target.y, box.width - target.width);
  expect(left(start)).toBeGreaterThan(20);
  expect(left(quarter)).toBeLessThan(left(start));
  expect(left(half)).toBeLessThan(left(quarter));
  expect(left(half)).toBeGreaterThan(1);

  await land(page, title);
  near((await titlePoster(page, title).boundingBox())!, end, 1);
  await alwaysOnePoster(page);
}

/** The screen, settled: its posters in view have been asked for and its links fetched. */
async function open(page: Page, url: string): Promise<void> {
  await page.goto(url);
  await page.waitForLoadState("networkidle");
}

/** The screen, with `title`'s loading screen already fetched by its link, so that it shows
 *  while the read is still being answered. */
async function openFetched(page: Page, url: string, title: SeededTitle): Promise<void> {
  const fetched = page.waitForResponse(
    (response) => response.url().includes(`/titles/${title.libraryEntryId}`),
    PATIENCE,
  );
  await open(page, url);
  await linkTo(page, title).scrollIntoViewIfNeeded();
  await fetched;
  await page.waitForLoadState("networkidle");
}

/** A lazy poster is only fetched once it is near the screen, so this asks after scrolling. */
async function drawn(pressed: Locator): Promise<void> {
  await expect
    .poll(
      () => pressed.locator(".poster img").evaluate((img) => (img as HTMLImageElement).complete),
      PATIENCE,
    )
    .toBe(true);
}

const linkTo = (page: Page, title: SeededTitle) =>
  page.locator(`main a[href="/titles/${title.libraryEntryId}"]`).filter({
    has: page.locator(".poster"),
  });

const libraryCell = (page: Page, title: SeededTitle) =>
  page.getByRole("button", { name: title.titleName });

const sourcePoster = (page: Page, title: SeededTitle) =>
  page.locator(`main .poster:has(img[src$="${title.posterPath}"])`);

/** Holds the answer to every navigation into a title until `answer` is called. The loading
 *  screen a link has fetched beforehand is let through, so it can show. */
async function holdTitles(page: Page) {
  const held: Route[] = [];
  let open = false;
  await page.route("**/titles/**", async (route) => {
    const headers = route.request().headers();
    const navigation =
      headers["rsc"] === "1" &&
      !headers["next-router-prefetch"] &&
      !headers["next-router-segment-prefetch"];
    if (!navigation || open) return route.fallback();
    held.push(route);
  });
  return {
    asked: () => expect.poll(() => held.length, PATIENCE).toBeGreaterThan(0),
    async answer() {
      open = true;
      /* A request the router has since given up on cannot be continued. */
      await Promise.all(held.splice(0).map((route) => route.continue().catch(() => {})));
    },
  };
}

const PLACES: readonly {
  readonly name: string;
  readonly url: string;
  readonly title: () => SeededTitle;
  readonly press: (page: Page, title: SeededTitle) => ReturnType<typeof linkTo>;
}[] = [
  { name: "Library", url: "/library", title: () => library[2]!, press: libraryCell },
  { name: "You", url: "/you", title: () => watchedFilm, press: linkTo },
  { name: "Coming up, a show's row", url: "/coming-up", title: () => awaitedShow, press: linkTo },
  { name: "Coming up, a film", url: "/coming-up", title: () => awaitedFilm, press: linkTo },
  { name: "Tonight, a show's row", url: "/up-next", title: () => row, press: linkTo },
  { name: "Tonight, a film on the shelf", url: "/up-next", title: () => readyFilm, press: linkTo },
];

for (const [width, device] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test.describe(width, () => {
    test.use(device);

    for (const place of PLACES) {
      test(`from ${place.name}, the copy starts on the pressed poster and lands on the title's`, async ({
        page,
      }) => {
        const title = place.title();
        await open(page, place.url);
        const pressed = place.press(page, title);
        await pressed.scrollIntoViewIfNeeded();
        await drawn(pressed);
        await countPosters(page, title);
        await settled(page);
        const before = (await transitions(page)).length;
        const corner = await pressed
          .locator(".poster")
          .evaluate((one) => parseFloat(getComputedStyle(one).borderTopLeftRadius));

        await (device.hasTouch ? pressed.tap() : pressed.click());

        await followsItsPoster(page, title, { before, corner });
      });
    }

    test("with no artwork, the initials end the size and place of the title page's", async ({
      page,
    }) => {
      await open(page, "/library");
      const cell = libraryCell(page, bare);
      await cell.scrollIntoViewIfNeeded();
      await (device.hasTouch ? cell.tap() : cell.click());
      await flightStarted(page);
      await expect(page.locator("h1", { hasText: bare.titleName })).toBeVisible(PATIENCE);
      await expect(flying(page)).toHaveText("EFU");
      await expect(titlePoster(page, bare)).toBeHidden();

      await copyAt(page, 0);
      const start = await initialsOf(flying(page));
      await copyAt(page, 0.5);
      const half = await initialsOf(flying(page));
      const landing = await copyAt(page, 1);
      const end = await initialsOf(flying(page));
      const own = await initialsOf(titlePoster(page, bare));
      near(landing, (await titlePoster(page, bare).boundingBox())!, 1);
      near(end, own, 1);

      /* There was a size to change, and it changes on the way. */
      expect(end.height - start.height).toBeGreaterThan(2);
      expect(half.height).toBeGreaterThan(start.height);
      expect(half.height).toBeLessThan(end.height);

      /* The initials are the picture here, so they don't fade with what is drawn over one. */
      await fadesDone(page);
      await expect(flying(page).locator("[data-initials]")).toHaveCSS("opacity", "1");

      await land(page, bare);
      near(await initialsOf(titlePoster(page, bare)), end, 1);
    });

    test("a finished title's tick fades on the way and is gone at the landing", async ({
      page,
    }) => {
      await open(page, "/library?view=film");
      const cell = libraryCell(page, watchedFilm);
      await cell.scrollIntoViewIfNeeded();
      await drawn(cell);
      /* Held, so the copy sits on the pressed poster and has not set off. */
      const titles = await holdTitles(page);
      await (device.hasTouch ? cell.tap() : cell.click());
      await titles.asked();
      const tick = flying(page).locator('[aria-label="Finished"]');
      await expect(tick).toHaveCSS("opacity", "1");
      expect(await page.evaluate(() => window.__grow!.length)).toBe(0);

      await titles.answer();
      await flightStarted(page);
      await expect(page.locator("h1", { hasText: watchedFilm.titleName })).toBeVisible(PATIENCE);
      /* The title's larger picture, which `sharpen` adds over the copy's own. */
      await expect(flying(page).locator("img[data-sharp]")).toHaveCount(1, PATIENCE);
      await copyAt(page, 1);
      await fadesDone(page);

      await expect(tick).toHaveCSS("opacity", "0");
      const pictures = flying(page).locator("img");
      await expect(pictures).toHaveCount(2);
      for (const picture of await pictures.all()) {
        await expect(picture).toHaveCSS("opacity", "1");
      }
      await land(page, watchedFilm);
    });

    test("a dropped title's poster flies from its own opacity to the title poster's", async ({
      page,
    }) => {
      await open(page, "/library?view=film");
      /* Its section is closed on every visit. */
      await page.getByRole("button", { name: "Dropped", exact: true }).click();
      const cell = libraryCell(page, dropped);
      await cell.scrollIntoViewIfNeeded();
      await drawn(cell);
      await (device.hasTouch ? cell.tap() : cell.click());
      await flightStarted(page);
      await expect(page.locator("h1", { hasText: dropped.titleName })).toBeVisible(PATIENCE);
      await nextFrames(page);

      await copyAt(page, 0);
      expect(await opacityOf(flying(page))).toBe(0.5);
      const halfBox = await copyAt(page, 0.5);
      const half = await opacityOf(flying(page));
      const halfCorner = await cornerOf(flying(page));
      expect(half).toBeGreaterThan(0.5);
      expect(half).toBeLessThan(1);

      /* The title's poster moves. The same flight carries on from where the copy is drawn,
         at the same point of its time: no jump, and no start over. */
      await page
        .locator(`[data-title-poster="${dropped.libraryEntryId}"]`)
        .evaluate((box) => (box.style.translate = "0 60px"));
      await nextFrames(page);
      const travel = await duration(page, "--dur-travel");
      expect(
        await page.evaluate(() => [
          window.__grow!.length,
          window.__grow![0]!.currentTime,
          window.__grow![0]!.effect!.getTiming().duration,
        ]),
      ).toEqual([1, travel / 2, travel]);
      near((await flying(page).boundingBox())!, halfBox, 1);
      expect(await opacityOf(flying(page))).toBeCloseTo(half, 2);
      expect(Math.abs((await cornerOf(flying(page))) - halfCorner)).toBeLessThanOrEqual(0.5);
      const retargeted = await copyAt(page, 0.75);
      /* On to where the poster is now. */
      const moved = (await titlePoster(page, dropped).boundingBox())!;
      expect(Math.abs(retargeted.y - moved.y)).toBeLessThan(Math.abs(halfBox.y - moved.y) - 10);
      expect(await opacityOf(flying(page))).toBeGreaterThan(half);

      const end = await copyAt(page, 1);
      near(end, (await titlePoster(page, dropped).boundingBox())!, 1);
      const own = await opacityOf(titlePoster(page, dropped));
      expect(own).toBeGreaterThan(0.5);
      expect(await opacityOf(flying(page))).toBe(own);
      const landed = await cornerOf(titlePoster(page, dropped));
      expect(Math.abs((await cornerOf(flying(page))) - landed)).toBeLessThanOrEqual(0.5);
      await land(page, dropped);
    });
  });
}

test.describe("a title that only fades", () => {
  test.use(DESKTOP);

  async function fades(page: Page, title: SeededTitle): Promise<void> {
    await expect(page.locator("h1", { hasText: title.titleName })).toBeVisible(PATIENCE);
    await nextFrames(page);
    expect(await page.evaluate(() => window.__copies)).toBe(0);
    await nothingLeft(page);
    await expect(titlePoster(page, title)).toBeVisible();
  }

  test("from a list", async ({ page }) => {
    await open(page, `/lists/${listId}`);
    await linkTo(page, library[0]!).first().click();
    await fades(page, library[0]!);
  });

  test("from Search", async ({ page }) => {
    await open(page, "/search");
    /* The last title added is the first of Recently added. */
    await linkTo(page, awaitedFilm).first().click();
    await fades(page, awaitedFilm);
  });

  test("from Tonight's featured card", async ({ page }) => {
    await open(page, "/up-next");
    /* Its picture is not a poster, so `linkTo` would not find it. */
    await page.locator(`main a[href="/titles/${featured.libraryEntryId}"]`).first().click();
    await fades(page, featured);
  });

  test("with reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await open(page, "/you");
    await linkTo(page, watchedFilm).click();
    await fades(page, watchedFilm);
  });

  test("a modified press flies nothing", async ({ page, context }) => {
    await open(page, "/you");
    for (const modifier of ["ControlOrMeta", "Shift"] as const) {
      const [other] = await Promise.all([
        context.waitForEvent("page"),
        linkTo(page, watchedFilm).click({ modifiers: [modifier] }),
      ]);
      await other.close();
    }
    await linkTo(page, watchedFilm).click({ button: "middle" });
    await nextFrames(page);
    await expect(page).toHaveURL("/you");
    expect(await page.evaluate(() => window.__copies)).toBe(0);
    await nothingLeft(page);
    await expect(sourcePoster(page, watchedFilm)).toBeVisible();
  });

  test("selecting in Library flies nothing", async ({ page }) => {
    await open(page, "/library");
    await page.getByRole("link", { name: /in Not started, see all/ }).click();
    await expect(page).toHaveURL(/section=/, PATIENCE);
    await page.waitForLoadState("networkidle");
    const first = libraryCell(page, library[0]!);
    const second = libraryCell(page, library[1]!);
    await first.hover();
    await page.mouse.down();
    await expect(first).toHaveAttribute("aria-pressed", "true", PATIENCE);
    await page.mouse.up();
    await second.click();
    await expect(second).toHaveAttribute("aria-pressed", "true");
    await nextFrames(page);
    expect(await page.evaluate(() => window.__copies)).toBe(0);
    await nothingLeft(page);
  });
});

test.describe("the arriving page fades in under the poster, not over it", () => {
  test.use(PHONE);

  /** The title's poster is one flat colour, so any of the page drawn over it shows. */
  async function paintMagenta(page: Page, title: SeededTitle): Promise<void> {
    await page.route(
      (url) => url.host === "image.tmdb.org" && url.pathname.endsWith(title.posterPath!),
      (route) =>
        route.fulfill({
          contentType: "image/svg+xml",
          body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#f0f"/></svg>',
        }),
    );
  }

  /**
   * How far from the poster's own colour the most changed pixel on screen is, over the whole
   * of `box` but its rounded edges. The page draws nothing in places, so one pixel would not do.
   */
  async function offMagenta(page: Page, box: Box): Promise<number> {
    const inset = 8;
    const { data, info } = await sharp(
      await page.screenshot({
        clip: {
          x: box.x + inset,
          y: box.y + inset,
          width: box.width - 2 * inset,
          height: box.height - 2 * inset,
        },
      }),
    )
      .raw()
      .toBuffer({ resolveWithObject: true });
    let furthest = 0;
    for (let at = 0; at < data.length; at += info.channels) {
      furthest = Math.max(furthest, 255 - data[at], data[at + 1], 255 - data[at + 2]);
    }
    return furthest;
  }

  /** You, a press on `title` with its read held, and the change to the loading screen over. */
  async function openOnLoadingScreen(page: Page, title: SeededTitle) {
    await paintMagenta(page, title);
    await openFetched(page, "/you", title);
    const titles = await holdTitles(page);
    await linkTo(page, title).click();
    await flightStarted(page);
    await titles.asked();
    await settled(page, { loading: true });
    await expect(page.locator("h1")).toHaveCount(0);
    return titles;
  }

  /** Answers the read and stops the loading screen's change to the page late in its fade. */
  async function stopThePageFadingIn(
    page: Page,
    title: SeededTitle,
    titles: Awaited<ReturnType<typeof holdTitles>>,
  ): Promise<void> {
    await freezeTransition(page, { atMs: 150, arriving: title.titleName });
    await titles.answer();
    await waitForFrozen(page);
    /* It is the screen's own fade that was stopped. */
    expect(await runningTransition(page)).toContain(
      `nav-rise:${await duration(page, "--dur-quick")}`,
    );
    await nextFrames(page);
  }

  test("from `lg:`, over the copy in the air", async ({ page }) => {
    await page.setViewportSize(DESKTOP.viewport);
    const titles = await openOnLoadingScreen(page, watchedFilm);
    await stopThePageFadingIn(page, watchedFilm, titles);

    /* The words beside the arriving page's poster, which would show if they were drawn on
       top of the copy. */
    const words = (await page.locator("main h1").locator("xpath=../..").boundingBox())!;
    const overlap = (box: Box): number =>
      Math.min(
        Math.min(box.x + box.width, words.x + words.width) - Math.max(box.x, words.x),
        Math.min(box.y + box.height, words.y + words.height) - Math.max(box.y, words.y),
      );
    /* The first point of the flight where the copy lies across them. */
    let box = await copyAt(page, 0.5);
    for (const at of [0.45, 0.4, 0.35, 0.3, 0.25]) {
      if (overlap(box) > 12) break;
      box = await copyAt(page, at);
    }
    expect(overlap(box)).toBeGreaterThan(12);
    const pressed = (await page.evaluate(() => window.__pressed))!;
    const target = (await titlePoster(page, watchedFilm).boundingBox())!;
    /* In the air: neither where it left from nor where it lands. */
    expect(Math.abs(box.y - pressed.y)).toBeGreaterThan(20);
    expect(Math.abs(box.y - target.y)).toBeGreaterThan(20);
    await expect(titlePoster(page, watchedFilm)).toBeHidden();

    expect(await offMagenta(page, box)).toBeLessThanOrEqual(3);
  });

  test("over the poster the copy has landed on", async ({ page }) => {
    const titles = await openOnLoadingScreen(page, watchedFilm);
    await land(page, watchedFilm);
    await stopThePageFadingIn(page, watchedFilm, titles);

    await nothingLeft(page);
    const box = (await titlePoster(page, watchedFilm).boundingBox())!;
    expect(await offMagenta(page, box)).toBeLessThanOrEqual(3);
  });

  /* Issue #813: the flight asks which change is running, of the browser or of React. */
  for (const { browser, hasApi, end } of [
    {
      browser: "",
      hasApi: true,
      end: releaseTransition,
    },
    {
      browser: ", in a browser with no `activeViewTransition`, where the fade is skipped",
      hasApi: false,
      end: (page: Page) =>
        page.evaluate(() =>
          (
            document as { __reactViewTransition?: ViewTransition }
          ).__reactViewTransition!.skipTransition(),
        ),
    },
  ]) {
    test(`from \`lg:\`, a landed copy waits for the screen's fade to be over${browser}`, async ({
      page,
    }) => {
      if (!hasApi) {
        await page.addInitScript(() => {
          delete (Document.prototype as { activeViewTransition?: unknown }).activeViewTransition;
        });
      }
      await page.setViewportSize(DESKTOP.viewport);
      const titles = await openOnLoadingScreen(page, watchedFilm);
      expect(await page.evaluate(() => "activeViewTransition" in document)).toBe(hasApi);
      /* Not `stopThePageFadingIn`: a copy taken away early takes the fade with it, and that
         would fail there, before the copy was looked at. This one finishes the flight. */
      await freezeTransition(page, { atMs: 150, arriving: watchedFilm.titleName });
      await titles.answer();
      await waitForFrozen(page);
      await nextFrames(page);
      await nextFrames(page);
      expect(await flying(page).count(), "the copy went before the screen's fade was over").toBe(1);
      /* The setup: the flight is over, and only the screen's fade is left. */
      expect(await page.evaluate(() => window.__grow!.at(-1)!.playState)).toBe("finished");
      expect(await runningTransition(page)).toContain(
        `nav-rise:${await duration(page, "--dur-quick")}`,
      );

      await end(page);
      await expect(flying(page)).toHaveCount(0, PATIENCE);
      await nothingLeft(page);
    });
  }
});

test.describe("on a phone, one movement: the copy's, to one place", () => {
  /** An account of its own: a title of each shape, on Tonight and in Library. */
  let short: SeededTitle;
  let long: SeededTitle;
  let watching: SeededTitle;

  test.beforeAll(async () => {
    const session = await seedFixtureSession();
    const user = session.userId;
    short = await seedFilm(user);
    long = await seedFilm(user);
    watching = await seedShowWithSeason(user, {
      episodes: 3,
      watched: [1],
      watchedAt: new Date(Date.now() - 2 * DAY),
    });
    /* Watched more recently, so this one is Tonight's featured card and that one a row. */
    await seedShowWithSeason(user, { episodes: 3, watched: [1] });

    const pool = createPool(requireDatabaseUrl());
    try {
      const db = drizzle(pool, { schema });
      for (const [seeded, name] of [
        [short, "Up"],
        [long, "The Assassination of Jesse James by the Coward Robert Ford"],
        [watching, "The Marvelous Mrs. Maisel"],
      ] as const) {
        const [entry] = await db
          .select({ titleId: schema.libraryEntry.titleId })
          .from(schema.libraryEntry)
          .where(eq(schema.libraryEntry.id, seeded.libraryEntryId));
        await db.update(schema.title).set({ name }).where(eq(schema.title.id, entry!.titleId));
      }
    } finally {
      await pool.end();
    }

    writeFileSync(
      path.join(__dirname, ".auth", "poster-grow-phone-session.json"),
      JSON.stringify(toStorageState(session), null, 2),
    );
  });

  test.use({
    ...PHONE,
    storageState: path.join(__dirname, ".auth", "poster-grow-phone-session.json"),
  });

  /** A Library cell by its picture: a short name is part of other names. */
  const cellOf = (page: Page, title: SeededTitle) =>
    page.getByRole("button").filter({ has: page.locator(`img[src$="${title.posterPath}"]`) });

  /**
   * The press, stopped on the title's loading screen with its read held. Tonight's link
   * has fetched that screen; Library's cell is pressed after Tonight, so that it has too.
   */
  async function pressToLoading(page: Page, surface: string, title: SeededTitle) {
    await openFetched(page, "/up-next", title);
    let pressed = linkTo(page, title);
    if (surface === "Library") {
      await page.locator("nav.phone-tab-bar").getByRole("link", { name: "Library" }).tap();
      await expect(page).toHaveURL("/library", PATIENCE);
      /* Films have a view of their own. */
      if (title !== watching) {
        await page.getByLabel("What to show").getByText("Films").tap();
      }
      pressed = cellOf(page, title);
    }
    await pressed.scrollIntoViewIfNeeded();
    await drawn(pressed);
    await settled(page);
    const before = (await transitions(page)).length;
    const titles = await holdTitles(page);
    await pressed.tap();
    await flightStarted(page);
    await titles.asked();
    await expect(titlePoster(page, title)).toHaveCount(1);
    await expect(page.locator("h1")).toHaveCount(0);
    return { titles, before };
  }

  for (const surface of ["Tonight", "Library"]) {
    for (const [shape, titleOf] of [
      ["a short name", () => short],
      ["a name cut at three lines", () => long],
      ["a show with progress", () => watching],
    ] as const) {
      test(`from ${surface}, ${shape}: one place, and the copy never goes back`, async ({
        page,
      }) => {
        const title = titleOf();
        const { titles, before } = await pressToLoading(page, surface, title);
        const loading = (await titlePoster(page, title).boundingBox())!;

        /* Frame by frame: half the way over the loading screen, half over the page. */
        const frames: Box[] = [];
        for (let step = 0; step <= 10; step += 1) frames.push(await copyAt(page, step / 20));
        await titles.answer();
        const name = page.locator("main h1");
        await expect(name).toBeVisible(PATIENCE);
        await nextFrames(page);
        for (let step = 10; step <= 20; step += 1) frames.push(await copyAt(page, step / 20));

        const final = (await titlePoster(page, title).boundingBox())!;
        /* The page is the shape the test names. */
        const lines = await name.evaluate((h1) =>
          Math.round(h1.clientHeight / parseFloat(getComputedStyle(h1).lineHeight)),
        );
        /* A phone's name takes three lines at most (#709). */
        expect(lines).toBe(shape === "a short name" ? 1 : 3);
        if (shape === "a show with progress") {
          await expect(page.locator("main")).toContainText("1 of 3 in season 1, 2 episodes left in all");
        }

        const left = frames.map((box) =>
          Math.hypot(box.x - final.x, box.y - final.y, box.width - final.width),
        );
        expect(left[0]).toBeGreaterThan(20);
        expect(left.at(-1)).toBeLessThanOrEqual(1);
        const grew = left.flatMap((far, at) => (at > 0 && far > left[at - 1] + 0.5 ? [at] : []));
        expect(grew, `distance to the landing, frame by frame: ${left.map(Math.round)}`).toEqual(
          [],
        );
        near(loading, final, 1);

        /* Both changes of screen were under the held copy, and neither was a transition. */
        expect((await transitions(page)).length).toBe(before);
        await land(page, title);
      });
    }
  }

  test("the page scrolling on every frame: the copy keeps going, and lands meanwhile", async ({
    page,
  }) => {
    const { titles } = await pressToLoading(page, "Tonight", watching);
    await titles.answer();
    await expect(page.locator("main h1")).toBeVisible(PATIENCE);
    await nextFrames(page);
    const leaves = await cornerOf(flying(page));
    const lands = await cornerOf(titlePoster(page, watching));
    const travel = await duration(page, "--dur-travel");

    /* Let go, with the page scrolled a little on each frame, down and back up. That goes on
       for several times the flight's own length, so the copy has to land while it does. */
    const { frames, landed } = await page.evaluate(
      (limit) =>
        new Promise<{ frames: Frame[]; landed: boolean }>((done) => {
          window.__free = true;
          window.__grow!.at(-1)!.play();
          const frames: Frame[] = [];
          const began = performance.now();
          const drawn = (box: DOMRect) => ({ x: box.x, y: box.y, width: box.width });
          let step = 3;
          const frame = () => {
            const copy = document.querySelector<HTMLElement>("body > .poster-grow");
            const late = performance.now() - began > limit;
            if (copy === null || late) return done({ frames, landed: copy === null });
            const box = copy.getBoundingClientRect();
            const poster = document.querySelector("[data-title-poster] .poster")!;
            frames.push({
              copy: drawn(box),
              target: drawn(poster.getBoundingClientRect()),
              clock: Number(window.__grow!.at(-1)!.currentTime),
              corner:
                (parseFloat(getComputedStyle(copy).borderTopLeftRadius) * box.width) /
                copy.offsetWidth,
            });
            if (window.scrollY >= 60) step = -3;
            if (window.scrollY <= 3) step = 3;
            window.scrollBy({ top: step, behavior: "instant" });
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        }),
      5 * travel,
    );

    const steps = frames.slice(1).map((now, at) => ({ now, before: frames[at]! }));
    expect(steps.length).toBeGreaterThan(3);
    /* Its target did move under it, on every frame. */
    expect(steps.filter(({ now, before }) => now.target.y === before.target.y)).toEqual([]);

    const far = (from: Frame["copy"], to: Frame["copy"]) =>
      Math.hypot(from.x - to.x, from.y - to.y, from.width - to.width);

    /* One flight's clock, which only runs on: one started again on each frame would land
       late, or never. It stands at 0 only while the copy has yet to leave. */
    const clock = frames.map((one) => one.clock);
    expect(
      steps.filter(
        ({ now, before }) =>
          now.clock <= before.clock && !(now.clock === 0 && far(now.copy, frames[0]!.copy) < 1),
      ),
      `the clock, frame by frame: ${clock.map(Math.round)}`,
    ).toEqual([]);
    expect(landed, `the clock, frame by frame: ${clock.map(Math.round)}`).toBe(true);

    /* Each frame brings the copy nearer to where its target was on the frame before, which is
       what it was aimed at: the target itself moves, and shrinks as the page scrolls. */
    const whole = far(frames[0]!.copy, frames[0]!.target);
    const stuck = steps.filter(({ now, before }) => {
      const left = far(before.copy, before.target);
      const next = far(now.copy, before.target);
      /* It starts and ends slowly: only between the two must it move on every frame. */
      return next > left + 1 || (left > 0.1 * whole && left < 0.9 * whole && next >= left);
    });
    expect(stuck).toEqual([]);

    /* Its corner goes from the one poster's to the other's, however often it is aimed. */
    const corners = frames.map((one) => one.corner);
    expect(Math.min(...corners)).toBeGreaterThan(Math.min(leaves, lands) - 1);
    expect(Math.max(...corners)).toBeLessThan(Math.max(leaves, lands) + 1);

    await nothingLeft(page);
    await expect(titlePoster(page, watching)).toBeVisible();
  });

  test("the next screen change after a landing has its view transition again", async ({
    page,
  }) => {
    const { titles, before } = await pressToLoading(page, "Tonight", long);
    await titles.answer();
    await expect(page.locator("main h1")).toBeVisible(PATIENCE);
    await land(page, long);
    expect((await transitions(page)).length).toBe(before);

    await page.locator("nav.phone-tab-bar").getByRole("link", { name: "Library" }).tap();
    await expect(page).toHaveURL("/library", PATIENCE);
    await expect.poll(async () => (await transitions(page)).length, PATIENCE).toBeGreaterThan(before);
  });
});

test.describe("on a phone, the title's poster moving from the flight's first frame", () => {
  test.use(PHONE);

  for (const [what, titleOf] of [
    ["the copy", () => watchedFilm],
    ["the copy and its initials", () => bareFilm],
  ] as const) {
    test(`${what} set off at once, and land while it still moves`, async ({ page }) => {
      const title = titleOf();
      await openFetched(page, "/you", title);
      const titles = await holdTitles(page);
      const travel = await duration(page, "--dur-travel");

      /* Begun before the press, so each frame reads what is drawn, then moves the target, and
         only then is the copy aimed. The target goes up and down for several times the
         flight's own length, so the copy has to land while it does. */
      await page.evaluate((limit) => {
        window.__free = true;
        window.__flown = new Promise((done) => {
          const frames: Flown[] = [];
          const drawn = (box: DOMRect) => ({ x: box.x, y: box.y, width: box.width });
          let began: number | null = null;
          let at = 0;
          let step = 2;
          const frame = () => {
            const target = document.querySelector<HTMLElement>("[data-title-poster]");
            const flight = window.__grow!.at(-1);
            if (flight !== undefined) {
              began ??= performance.now();
              const copy = document.querySelector("body > .poster-grow");
              const late = performance.now() - began > limit;
              if (copy === null || late) return done({ frames, landed: copy === null });
              const inside = window.__inside!.at(-1);
              frames.push({
                copy: drawn(copy.getBoundingClientRect()),
                target: drawn(target!.querySelector(".poster")!.getBoundingClientRect()),
                clock: Number(flight.currentTime),
                inside: inside === undefined ? null : Number(inside.currentTime),
              });
            }
            if (target !== null) {
              if (at >= 60) step = -2;
              if (at <= 0) step = 2;
              at += step;
              target.style.translate = `0 ${at}px`;
            }
            requestAnimationFrame(frame);
          };
          requestAnimationFrame(frame);
        });
      }, 5 * travel);
      /* A phone's pace. At full speed this small page is drawn within the frame, and Chromium
         has started the animation before the target's next move could hold it back. */
      const devtools = await page.context().newCDPSession(page);
      await devtools.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      await linkTo(page, title).tap();
      await flightStarted(page);
      const { frames, landed } = await page.evaluate(() => window.__flown!);

      const steps = frames.slice(1).map((now, at) => ({ now, before: frames[at]! }));
      expect(steps.length).toBeGreaterThan(3);
      expect(steps.filter(({ now, before }) => now.target.y === before.target.y)).toEqual([]);

      /* The clock runs from the first frame on, and never stands still. */
      const clock = `the clock, frame by frame: ${frames.map((one) => Math.round(one.clock))}`;
      expect(steps.filter(({ now, before }) => now.clock <= before.clock), clock).toEqual([]);
      expect(landed, clock).toBe(true);

      /* And with it the copy: each frame brings it nearer to where it was aimed. */
      const far = (from: Flown["copy"], to: Flown["copy"]) =>
        Math.hypot(from.x - to.x, from.y - to.y, from.width - to.width);
      const whole = far(frames[0]!.copy, frames[0]!.target);
      expect(whole).toBeGreaterThan(20);
      const stuck = steps.filter(({ now, before }) => {
        const left = far(before.copy, now.target);
        const next = far(now.copy, now.target);
        /* It starts and ends slowly: only between the two must it move on every frame. */
        return next > left + 1 || (left > 0.1 * whole && left < 0.9 * whole && next >= left);
      });
      expect(stuck).toEqual([]);

      /* The initials keep the copy's time. */
      if (title === bareFilm) {
        expect(
          frames.filter((one) => one.inside === null || Math.abs(one.inside - one.clock) > 0.1),
        ).toEqual([]);
      }

      await nothingLeft(page);
      await expect(titlePoster(page, title)).toBeVisible();
      await titles.answer();
    });
  }
});

test.describe("on a phone, the graphics chip can carry the flight", () => {
  test.use(PHONE);

  test("Chrome composites the copy and its initials", async ({ page, browser }) => {
    /* Left to run: a held animation is never handed to the compositor. */
    await page.addInitScript(() => (window.__free = true));
    await open(page, "/library");
    const cell = libraryCell(page, bare);
    await cell.scrollIntoViewIfNeeded();
    await browser.startTracing(page, { categories: ["blink.animations", "devtools.timeline"] });

    await cell.tap();
    await flightStarted(page);
    await expect(flying(page)).toHaveCount(0, PATIENCE);

    const trace = JSON.parse((await browser.stopTracing()).toString()) as {
      traceEvents: {
        name: string;
        id?: string;
        id2?: { local?: string };
        args?: {
          data?: {
            nodeName?: string;
            compositeFailed?: number;
            unsupportedProperties?: string[];
          };
        };
      }[];
    };
    const animations = new Map<string, { node: string; failed: string[]; answered: boolean }>();
    for (const event of trace.traceEvents) {
      if (event.name !== "Animation") continue;
      const id = event.id2?.local ?? event.id ?? "";
      const one = animations.get(id) ?? { node: "", failed: [], answered: false };
      const data = event.args?.data;
      if (data?.nodeName) one.node = data.nodeName;
      if (data?.compositeFailed !== undefined) {
        one.answered = true;
        if (data.compositeFailed !== 0) {
          one.failed.push(`${data.compositeFailed} ${data.unsupportedProperties}`);
        }
      }
      animations.set(id, one);
    }
    /* The copy, and the initials inside it: nothing else wears either class. */
    const flight = [...animations.values()].filter(
      (one) => one.node.includes("poster-grow") || one.node.startsWith("SPAN"),
    );
    expect(flight.filter((one) => one.answered).length).toBeGreaterThanOrEqual(2);
    expect(flight.filter((one) => one.failed.length > 0)).toEqual([]);
    await nothingLeft(page);
  });
});

test.describe("however it ends, the page's poster shows and no copy is left", () => {
  test.use(PHONE);

  test("a slow read: the copy lands on the loading screen's poster", async ({ page }) => {
    await openFetched(page, "/you", watchedFilm);
    const titles = await holdTitles(page);
    await countPosters(page, watchedFilm);
    await linkTo(page, watchedFilm).tap();
    await flightStarted(page);
    await titles.asked();

    await expect(titlePoster(page, watchedFilm)).toBeHidden();
    const end = await copyAt(page, 1);
    near(end, (await titlePoster(page, watchedFilm).boundingBox())!, 1);
    await expect(page.locator("h1")).toHaveCount(0);

    await land(page, watchedFilm);
    await titles.answer();
    await expect(page.locator("h1", { hasText: watchedFilm.titleName })).toBeVisible(PATIENCE);
    await expect(titlePoster(page, watchedFilm)).toBeVisible();
    await nothingLeft(page);
    await alwaysOnePoster(page);
  });

  test("no answer: the copy stays on the pressed poster until another press", async ({
    page,
  }) => {
    const title = library[2]!;
    await open(page, "/library");
    const titles = await holdTitles(page);
    await countPosters(page, title);
    await libraryCell(page, title).tap();
    await titles.asked();

    await expect(flying(page)).toHaveCount(1);
    await expect(sourcePoster(page, title)).toBeHidden();
    await expect(flying(page)).toHaveCSS(
      "border-top-left-radius",
      await sourcePoster(page, title).evaluate((one) => getComputedStyle(one).borderTopLeftRadius),
    );
    /* It follows the poster it sits on, here through a scroll of its row. */
    await page.locator("main .stagger-rise").first().evaluate((track) => (track.scrollLeft = 60));
    /* A frame behind it while it is still springing back from the press. */
    await expect(async () => {
      near((await flying(page).boundingBox())!, (await sourcePoster(page, title).boundingBox())!, 1);
    }).toPass(PATIENCE);
    await alwaysOnePoster(page);
    expect(await page.evaluate(() => window.__grow!.length)).toBe(0);

    const before = (await transitions(page)).length;
    await page.getByRole("link", { name: "Tonight" }).tap();
    await expect(page).toHaveURL("/up-next", PATIENCE);
    await nothingLeft(page);
    /* That press's own change of screen moves as it always does. */
    await expect.poll(async () => (await transitions(page)).length, PATIENCE).toBeGreaterThan(before);
    await titles.answer();
    await nextFrames(page);
    await nothingLeft(page);
  });

  test("back mid-flight, before the answer and after it", async ({ page }) => {
    await openFetched(page, "/you", watchedFilm);
    const titles = await holdTitles(page);
    await linkTo(page, watchedFilm).tap();
    await flightStarted(page);
    await titles.asked();
    await copyAt(page, 0.5);

    await page.goBack();
    await expect(page).toHaveURL("/you", PATIENCE);
    await nothingLeft(page);
    await expect(sourcePoster(page, watchedFilm)).toBeVisible();
    await titles.answer();
    await nextFrames(page);
    await nothingLeft(page);
    await expect(sourcePoster(page, watchedFilm)).toBeVisible();

    await linkTo(page, watchedFilm).tap();
    await expect(page.locator("h1", { hasText: watchedFilm.titleName })).toBeVisible(PATIENCE);
    await page.waitForFunction(() => window.__grow!.length === 2, undefined, PATIENCE);
    await copyAt(page, 0.5);
    await page.goBack();
    await expect(page).toHaveURL("/you", PATIENCE);
    await nothingLeft(page);
    await expect(sourcePoster(page, watchedFilm)).toBeVisible();
  });

  test("a second press: the first copy goes at once, and only the last flies", async ({
    page,
  }) => {
    const [first, , last] = library as [SeededTitle, SeededTitle, SeededTitle];
    await open(page, "/library");
    const titles = await holdTitles(page);
    await libraryCell(page, first).tap();
    await titles.asked();
    await expect(sourcePoster(page, first)).toBeHidden();

    await libraryCell(page, last).tap();
    await expect(flying(page)).toHaveCount(1);
    await expect(flying(page).locator("img").first()).toHaveAttribute(
      "src",
      new RegExp(last.posterPath),
    );
    await expect(sourcePoster(page, first)).toBeVisible();
    await expect(sourcePoster(page, last)).toBeHidden();

    await titles.answer();
    await flightStarted(page);
    await expect(page).toHaveURL(`/titles/${last.libraryEntryId}`, PATIENCE);
    await expect(flying(page)).toHaveCount(1);
    await land(page, last);
    expect(await page.evaluate(() => window.__grow!.length)).toBe(1);
  });

  /* A title that isn't there is a read that throws (`getTitleDetail`), so this is the
     failed read's path too: `titles/[entryId]/error.tsx`, which draws no poster. */
  test("a failed read, of a title that is no longer there", async ({ page }) => {
    await open(page, "/library");
    const pool = createPool(requireDatabaseUrl());
    try {
      await drizzle(pool, { schema })
        .delete(schema.libraryEntry)
        .where(eq(schema.libraryEntry.id, gone.libraryEntryId));
    } finally {
      await pool.end();
    }

    await libraryCell(page, gone).tap();

    await expect(page.getByRole("button", { name: "Try again" })).toBeVisible(PATIENCE);
    await nextFrames(page);
    expect(await page.evaluate(() => window.__copies)).toBe(1);
    await nothingLeft(page);
  });

  test("a dropped request: the router loads the page whole", async ({ page }) => {
    const title = library[2]!;
    await open(page, "/library");
    let dropped = 0;
    await page.route("**/titles/**", (route) => {
      if (route.request().headers()["rsc"] !== "1") return route.fallback();
      dropped += 1;
      return route.abort("failed");
    });

    await libraryCell(page, title).tap();

    await expect(page.locator("h1", { hasText: title.titleName })).toBeVisible(PATIENCE);
    expect(dropped).toBeGreaterThan(0);
    await nothingLeft(page);
    await expect(titlePoster(page, title)).toBeVisible();
  });

  test("no artwork, a slow read: the initials keep their size onto the page", async ({
    page,
  }) => {
    await openFetched(page, "/you", bareFilm);
    const titles = await holdTitles(page);
    await linkTo(page, bareFilm).tap();
    await flightStarted(page);
    await titles.asked();

    await copyAt(page, 1);
    /* The loading screen's tile, which has no initials of its own to copy. */
    await expect(titlePoster(page, bareFilm)).toHaveText("");
    await expect(page.locator("h1")).toHaveCount(0);
    const onLoading = await initialsOf(flying(page));

    await titles.answer();
    await expect(titlePoster(page, bareFilm)).toHaveText("EFF", PATIENCE);
    await nextFrames(page);
    const own = await initialsOf(titlePoster(page, bareFilm));
    near(onLoading, own, 1);
    near(await initialsOf(flying(page)), own, 1);
    await land(page, bareFilm);
  });

  test("a finished row's poster on its way to a tab gives way to a title", async ({ page }) => {
    await open(page, "/up-next");
    /* The real flight, held in the air by stretching its time. */
    await page.evaluate(() => {
      new MutationObserver((changes) => {
        for (const change of changes) {
          for (const node of change.addedNodes) {
            if (node instanceof HTMLElement && node.classList.contains("poster-flight")) {
              if (!node.classList.contains("poster-grow")) {
                node.style.transitionDuration = "1000s";
              }
            }
          }
        }
      }).observe(document.body, { childList: true });
    });
    const tabFlight = page.locator("body > .poster-flight:not(.poster-grow)");
    await page
      .getByRole("button", { name: new RegExp(`^Mark ${finishing.titleName}, .* watched$`) })
      .tap();
    await expect(tabFlight).toHaveCount(1, PATIENCE);

    await linkTo(page, row).tap();

    await expect(tabFlight).toHaveCount(0);
    await expect(flying(page)).toHaveCount(1);
  });
});
