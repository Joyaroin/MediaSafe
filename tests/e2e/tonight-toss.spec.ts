import { expect, test, type BrowserContext, type Locator, type Page, type Route } from "@playwright/test";

import { seedShowWithSeason, seedUnwatchedTitle, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * *The finished pick is tossed aside, and light runs along a finished season* (spec #638,
 * section 7; #648), played in a browser.
 *
 * Nothing here depends on how fast the machine is: the page's clock is stopped, so a hold
 * ends when a test says so, and the toss, the rise, the fade and the light are paused and
 * moved by hand. A tossed card is noted as it is added to the page, so *no toss* is a fact
 * about the whole test rather than about the moment it looked.
 *
 * Every test seeds its own account: each one marks its library away.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/** `HOLD_MS`, `up-next-card.tsx`. */
const HOLD_MS = 1_200;
/** `--dur-travel`: how long the next card takes to rise. */
const RISE_MS = 420;

interface Show {
  /** Episodes in its one season; the first is watched. Two leaves one press to finish it. */
  readonly episodes: number;
}
const LAST_ONE: Show = { episodes: 2 };
const MORE: Show = { episodes: 3 };

/**
 * A new account with these shows, the first the most recently watched and so featured (and
 * a film to watch, listed under them, with `film`), and Tonight open on it with its clock stopped and every movement held where it starts.
 */
async function tonight(
  page: Page,
  context: BrowserContext,
  shows: readonly Show[],
  { film = false }: { readonly film?: boolean } = {},
): Promise<SeededTitle[]> {
  const session = await seedFixtureSession();
  const seeded: SeededTitle[] = [];
  for (const [at, show] of shows.entries()) {
    seeded.push(
      await seedShowWithSeason(session.userId, {
        episodes: show.episodes,
        watched: [1],
        watchedAt: new Date(Date.now() - (at + 1) * 24 * 60 * 60 * 1000),
      }),
    );
  }
  if (film) await seedUnwatchedTitle(session.userId, "film");
  await context.addCookies(toStorageState(session).cookies as never);
  await countAnswers(page);

  await page.clock.install();
  await page.goto("/up-next");
  await expect(featured(page)).toContainText(seeded[0].titleName);
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
  await page.addStyleTag({
    content: `.toss-away, .toss-rise, .toss-fade, .season-light { animation-play-state: paused !important; }
      .poster-flight { transition-duration: 1000s !important; }`,
  });
  await page.evaluate(() => {
    const seen = window as unknown as { tossed: number; loading: number };
    seen.tossed = 0;
    seen.loading = 0;
    new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (node.matches("[data-tossed]")) seen.tossed += 1;
          const status = node.matches("[role=status]") ? node : node.querySelector("[role=status]");
          if (status?.textContent?.startsWith("Reading")) seen.loading += 1;
        }
      }
    }).observe(document.body, { childList: true, subtree: true });
  });
  return seeded;
}

const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const tossed = (page: Page) => page.locator("[data-tossed]");
/** The empty screen's sentence while it fades in after a toss, and how much of the heading
 *  shows. */
const emptied = (page: Page) => page.locator(".toss-fade", { hasText: "Nothing queued" });
const headingOpacity = async (page: Page) =>
  (await drawn(page.locator(":has(> h1)"))).opacity;
const timesTossed = (page: Page) =>
  page.evaluate(() => (window as unknown as { tossed: number }).tossed);
const timesLoading = (page: Page) =>
  page.evaluate(() => (window as unknown as { loading: number }).loading);
const row = (page: Page, show: SeededTitle) =>
  page.locator("li", { has: page.getByRole("link", { name: new RegExp(show.titleName) }) });
const markName = (show: SeededTitle, episode: number) =>
  `Mark ${show.titleName}, Season 1, Episode ${episode} — Fixture Episode ${episode}, watched`;
const mark = (scope: Locator, show: SeededTitle, episode = 2) =>
  scope.getByRole("button", { name: markName(show, episode) });
/** The shared message's *Undo*, once a save lands. */
const undo = (page: Page) =>
  page.locator("[data-undo-bar]").getByRole("button", { name: /^Undo marking/ });
/** The tick the card holds on. */
const heldTick = (page: Page) => featured(page).locator("[data-held-tick]");

/** Presses a button as a keyboard does. */
async function pressByKeyboard(button: Locator) {
  await button.focus();
  await button.press("Enter");
}

/** Where keyboard focus shows, or a pointer's press left nothing. */
async function expectKeyboardFocus(target: Locator) {
  await expect(target).toBeFocused();
  expect(await target.evaluate((element) => element.matches(":focus-visible"))).toBe(true);
}
const focusIsNowhere = (page: Page) =>
  page.evaluate(() => document.activeElement === document.body);

const isAction = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/** Counts the writes the page has had answered in full, by reading a copy of each answer to
 *  its end. Playwright's own `response.finished()` does not resolve for these. */
const countAnswers = (page: Page) =>
  page.addInitScript(() => {
    const seen = window as unknown as { answered: number };
    seen.answered = 0;
    const send = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await send(input, init);
      if (new Headers(init?.headers).has("next-action")) {
        void response
          .clone()
          .text()
          .then(() => (seen.answered += 1));
      }
      return response;
    };
  });
const answered = (page: Page) =>
  page.evaluate(() => (window as unknown as { answered: number }).answered);

/** Waits for one more write to be answered than `before`, and for the page to take it in. */
async function answeredAfter(page: Page, before: number) {
  await expect.poll(() => answered(page)).toBeGreaterThan(before);
  /* A turn of the event loop behind whatever React queued for the answer. */
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => done();
        channel.port2.postMessage(null);
      }),
  );
}

/** Presses, and waits for the write it sends. */
async function written(page: Page, press: () => Promise<void>) {
  const before = await answered(page);
  await press();
  await answeredAfter(page, before);
}

const endHold = (page: Page) => page.clock.runFor(HOLD_MS);

/** Holds every write on the wire; `lose()` then fails them all. */
async function holdWrites(page: Page) {
  const held: Route[] = [];
  await page.route("**/*", (route) => {
    if (!isAction(route)) return route.fallback();
    held.push(route);
  });
  return {
    async land() {
      await expect.poll(() => held.length).toBeGreaterThan(0);
      const before = await answered(page);
      for (const route of held.splice(0)) await route.continue();
      await answeredAfter(page, before);
    },
    async lose(libraryEntryId?: string) {
      await expect.poll(() => held.length).toBeGreaterThan(0);
      if (libraryEntryId !== undefined) {
        expect(held).toHaveLength(1);
        expect(held[0].request().postData()).toContain(libraryEntryId);
      }
      for (const route of held.splice(0)) await route.abort();
    },
  };
}
const lostToast = (page: Page) => page.getByRole("alert").getByText("That did not save");

/** The element's one running movement, moved to a fraction of its own time (delay apart). */
const seek = (element: Locator, fraction: number) =>
  element.evaluate((node, fraction) => {
    const [movement] = node.getAnimations();
    const { delay, duration } = movement.effect!.getTiming();
    movement.currentTime = Number(delay) + Number(duration) * fraction;
  }, fraction);

const finish = (element: Locator) =>
  element.evaluate((node) => {
    for (const movement of node.getAnimations()) movement.finish();
  });

/** The names of the CSS movements an element is playing. */
const movements = (element: Locator) =>
  element.evaluate((node) =>
    node.getAnimations().map((one) => (one as CSSAnimation).animationName),
  );

const drawn = (element: Locator) =>
  element.evaluate((node) => {
    const style = getComputedStyle(node);
    const box = node.getBoundingClientRect();
    const matrix = new DOMMatrixReadOnly(style.transform);
    return {
      left: box.left,
      right: box.right,
      scale: matrix.a,
      turn: matrix.b,
      down: matrix.f,
      opacity: Number(style.opacity),
    };
  });

for (const [device, size] of [
  ["phone", { width: 390, height: 844 }],
  ["desktop", { width: 1280, height: 800 }],
] as const) {
  test(`on a ${device}, a finished title is tossed left and the next rises from behind it`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize(size);
    const [done, next] = await tonight(page, context, [LAST_ONE, MORE]);
    const before = await drawn(featured(page));

    await written(page, () => mark(featured(page), done).click());
    // Short of the hold, nothing has moved.
    await page.clock.runFor(HOLD_MS - 100);
    await expect(undo(page)).toBeVisible();
    await expect(heldTick(page)).toBeVisible();
    expect(await timesTossed(page)).toBe(0);
    await page.clock.runFor(100);

    await expect(tossed(page)).toContainText(done.titleName);
    await expect(featured(page)).toContainText(next.titleName);
    expect(await movements(tossed(page))).toEqual(["toss-away"]);
    expect(await movements(featured(page))).toEqual(["toss-rise"]);
    await expect(tossed(page)).toHaveCSS("animation-duration", "0.42s");
    await expect(featured(page)).toHaveCSS("animation-duration", "0.42s");

    // A picture and no more: not read out, not pressable, not focusable, over the next card.
    await expect.soft(tossed(page)).toHaveAttribute("aria-hidden", "true");
    await expect.soft(tossed(page)).toHaveJSProperty("inert", true);
    await expect.soft(tossed(page)).toHaveCSS("pointer-events", "none");
    await expect.soft(tossed(page)).toHaveCSS("z-index", "20");
    await expect.soft(page.locator("h1")).toHaveCount(1);
    const ids = await page.locator("[id]").evaluateAll((all) => all.map((one) => one.id));
    expect(ids.length).toBeGreaterThan(0);
    expect.soft(ids.filter((id, at) => ids.indexOf(id) !== at)).toEqual([]);

    // It starts where the card was, then goes left, turning and fading.
    const start = await drawn(tossed(page));
    expect(Math.abs(start.left - before.left)).toBeLessThan(1);
    expect(start.opacity).toBe(1);
    await seek(tossed(page), 0.5);
    const half = await drawn(tossed(page));
    expect(half.left).toBeLessThan(start.left);
    expect(half.turn).toBeLessThan(0);
    expect(half.opacity).toBeGreaterThan(0);
    expect(half.opacity).toBeLessThan(1);

    // The next card starts lower and smaller, and ends at rest.
    const low = await drawn(featured(page));
    expect(low.scale).toBeCloseTo(0.92, 2);
    expect(low.down).toBeGreaterThan(0);
    await finish(featured(page));
    expect(await drawn(featured(page))).toMatchObject({ scale: 1, down: 0 });

    await finish(tossed(page));
    await expect(tossed(page)).toHaveCount(0);
  });
}

test("with nothing left, the card is tossed and the empty screen fades in after it", async ({
  page,
  context,
}) => {
  const [done] = await tonight(page, context, [LAST_ONE]);

  await written(page, () => mark(featured(page), done).click());
  await endHold(page);

  await expect(tossed(page)).toContainText(done.titleName);
  await expect(featured(page)).toHaveCount(0);
  await expect(page.locator("h1")).toHaveCount(1);
  const empty = page.locator(".toss-fade", { hasText: "Nothing queued for tonight" });
  await expect(empty).toHaveCount(1);
  // Held before its delay: not there until the toss's own time is up.
  await expect(empty).toHaveCSS("animation-delay", "0.42s");
  await expect(empty).toHaveCSS("opacity", "0");
  await finish(empty);
  await expect(page.getByText("Nothing queued for tonight")).toBeVisible();
  await expect(page.locator(".toss-fade", { hasText: "Nothing queued" })).toHaveCount(0);
});

test("a slow write with nothing left brings no loading screen over the toss", async ({
  page,
  context,
}) => {
  const [done] = await tonight(page, context, [LAST_ONE]);
  const writes = await holdWrites(page);

  await mark(featured(page), done).click();
  await expect(heldTick(page)).toBeVisible();
  await page.clock.runFor(HOLD_MS);
  await expect(tossed(page)).toHaveCount(1);
  // The write is answered with the card still in the air, and the server's render with it.
  await writes.land();
  await page.clock.runFor(100);

  // Whichever the render brought, the empty screen or the loading one.
  const empty = page.getByText("Nothing queued for tonight");
  await expect
    .poll(async () => (await timesLoading(page)) + (await empty.count()))
    .toBeGreaterThan(0);
  expect(await timesLoading(page)).toBe(0);
  await expect(empty).toBeAttached();
  await expect(tossed(page)).toHaveCount(1);
  // The sentence that came with it still waits for the toss, and the heading stays.
  await expect(emptied(page)).toHaveCSS("opacity", "0");
  expect(await headingOpacity(page)).toBe(1);
});

test("the empty screen arriving after the toss keeps the heading, and the keyboard on it", async ({
  page,
  context,
}) => {
  const [done] = await tonight(page, context, [LAST_ONE]);
  const writes = await holdWrites(page);

  await pressByKeyboard(mark(featured(page), done));
  await expect(heldTick(page)).toBeVisible();
  await page.clock.runFor(HOLD_MS);
  await finish(tossed(page));
  await expect(tossed(page)).toHaveCount(0);
  const heading = page.getByRole("heading", { level: 1, name: "Tonight" });
  await expectKeyboardFocus(heading);

  await writes.land();
  await page.clock.runFor(100);

  await expect(page.getByText("Nothing queued for tonight")).toBeAttached();
  expect(await headingOpacity(page)).toBe(1);
  await expectKeyboardFocus(heading);
});

const FILM_MARK = /^Mark E2E Fixture Unwatched film .* watched$/;

test("a film rises as the next pick, is marked from its card, and is tossed", async ({
  page,
  context,
}) => {
  const [done] = await tonight(page, context, [LAST_ONE], { film: true });

  await written(page, () => pressByKeyboard(mark(featured(page), done)));
  await endHold(page);

  await expect(featured(page)).toContainText("Ready to watch");
  const filmMark = featured(page).getByRole("button", { name: FILM_MARK });
  await expectKeyboardFocus(filmMark);
  await finish(featured(page));

  await written(page, () => pressByKeyboard(filmMark));
  await page.clock.runFor(HOLD_MS - 100);
  await expect(heldTick(page)).toBeVisible();
  expect(await timesTossed(page)).toBe(1);
  await page.clock.runFor(100);
  await expect(tossed(page).last()).toContainText("E2E Fixture Unwatched film");
  expect(await timesTossed(page)).toBe(2);
  await expect(featured(page)).toHaveCount(0);
  await expect(page.getByText("Nothing queued for tonight")).toBeAttached();
});

test("the next pick takes the keyboard on its main button after a film", async ({
  page,
  context,
}) => {
  /* A film is the newest added of two, so it is the pick; the other is next. */
  const session = await seedFixtureSession();
  await seedUnwatchedTitle(session.userId, "film");
  const newest = await seedUnwatchedTitle(session.userId, "film");
  await context.addCookies(toStorageState(session).cookies as never);
  await countAnswers(page);
  await page.clock.install();
  await page.goto("/up-next");
  await expect(featured(page)).toContainText(newest.titleName);
  await page.waitForLoadState("networkidle");

  await written(page, () => pressByKeyboard(featured(page).getByRole("button", { name: FILM_MARK })));
  await endHold(page);

  await expect(featured(page)).not.toContainText(newest.titleName);
  await expectKeyboardFocus(featured(page).getByRole("button", { name: FILM_MARK }));
});

test("a finished card stays while a row's mark is held, and is tossed when that hold ends", async ({
  page,
  context,
}) => {
  const [done, other] = await tonight(page, context, [LAST_ONE, MORE]);

  await written(page, () => pressByKeyboard(mark(featured(page), done)));
  await page.clock.runFor(600);
  /* A press that takes no focus, so the keyboard stays on the card. */
  await written(page, () => mark(row(page, other), other).dispatchEvent("click"));
  // The card's own hold is up; the row's has 600 ms left.
  await page.clock.runFor(600);

  await expect(featured(page)).toContainText(done.titleName);
  await expect(featured(page).getByText("Watched", { exact: true })).toBeVisible();
  await expect(mark(featured(page), done)).toHaveCount(0);
  expect(await timesTossed(page)).toBe(0);
  // The keyboard stays on the card's tick while it waits.
  await expectKeyboardFocus(heldTick(page));

  await page.clock.runFor(600);
  await expect(tossed(page)).toContainText(done.titleName);
  await expect(featured(page)).toContainText(other.titleName);
  expect(await timesTossed(page)).toBe(1);
  await expectKeyboardFocus(mark(featured(page), other, 3));
});

test("the same show moving on an episode is not tossed: its line rolls", async ({
  page,
  context,
}) => {
  const [show] = await tonight(page, context, [MORE, MORE]);

  await written(page, () => mark(featured(page), show).click());
  await endHold(page);

  await expect(mark(featured(page), show, 3)).toBeVisible();
  await expect(featured(page).locator(".roll-in", { hasText: "Fixture Episode 3" })).toHaveCount(1);
  expect(await timesTossed(page)).toBe(0);
  expect(await movements(featured(page))).toEqual([]);
});

test("another show taking over is not tossed", async ({ page, context }) => {
  const [first, second] = await tonight(page, context, [MORE, MORE]);

  await written(page, () => mark(row(page, second), second).click());
  await endHold(page);

  await expect(featured(page)).toContainText(second.titleName);
  await expect(featured(page)).not.toContainText(first.titleName);
  expect(await timesTossed(page)).toBe(0);
  expect(await movements(featured(page))).toEqual([]);
});

test("a finished season's segments join, then light runs once along the bar", async ({
  page,
  context,
}) => {
  const [done] = await tonight(page, context, [LAST_ONE, MORE]);
  const bar = featured(page).getByRole("img", { name: /episodes this season watched/ });
  const segments = bar.locator("span");
  const gap = async () =>
    (await drawn(segments.nth(1))).left - (await drawn(segments.nth(0))).right;
  expect(await gap()).toBeCloseTo(4, 0);
  await expect(featured(page).locator(".season-light")).toHaveCount(0);

  await mark(featured(page), done).click();
  await expect(featured(page).locator("[data-joined]")).toHaveCount(1);
  // Part-way through --dur-travel the gap is closing; once it is up, the bar is one.
  await page.clock.runFor(150);
  expect(await gap()).toBeGreaterThan(0.5);
  await page.clock.runFor(400);
  await expect.poll(gap).toBeLessThan(0.5);
  // The light is beside the segments, not one of them.
  await expect(segments).toHaveCount(2);

  const light = featured(page).locator(".season-light");
  await expect(light).toHaveCSS("animation-delay", "0.42s");
  await expect(light).toHaveCSS("animation-duration", "0.7s");
  await expect(light).toHaveCSS("animation-iteration-count", "1");
  const track = await drawn(featured(page).locator(".season-light-track"));
  // Wholly left of the bar, then across it, then wholly right of it.
  await seek(light, 0);
  expect((await drawn(light)).right).toBeLessThanOrEqual(track.left + 1);
  await seek(light, 0.5);
  expect(Math.abs((await drawn(light)).left - track.left)).toBeLessThan(2);
  await seek(light, 0.999);
  expect((await drawn(light)).left).toBeGreaterThanOrEqual(track.right - 2);
});

test("Undo in the hold cancels the join, the light and the toss: the card stays", async ({
  page,
  context,
}) => {
  const [done] = await tonight(page, context, [LAST_ONE, MORE]);

  await written(page, () => mark(featured(page), done).click());
  await expect(featured(page).locator(".season-light")).toHaveCount(1);
  await written(page, () => undo(page).click());
  await expect(featured(page).locator("[data-joined]")).toHaveCount(0);
  await expect(featured(page).locator(".season-light")).toHaveCount(0);
  await endHold(page);

  await expect(mark(featured(page), done)).toBeEnabled();
  expect(await timesTossed(page)).toBe(0);
});

test("a write lost in the hold leaves the card where it is", async ({ page, context }) => {
  const [done] = await tonight(page, context, [LAST_ONE, MORE]);
  const writes = await holdWrites(page);

  await mark(featured(page), done).click();
  await expect(featured(page).locator(".season-light")).toHaveCount(1);
  await writes.lose();
  await expect(lostToast(page)).toBeVisible();
  await expect(featured(page).locator(".season-light")).toHaveCount(0);
  await page.clock.runFor(HOLD_MS * 2);

  await expect(mark(featured(page), done)).toBeVisible();
  expect(await timesTossed(page)).toBe(0);
});

test("a write lost after the hold brings the card back without a toss", async ({
  page,
  context,
}) => {
  const [done, next] = await tonight(page, context, [LAST_ONE, MORE]);
  const writes = await holdWrites(page);

  await mark(featured(page), done).click();
  await expect(heldTick(page)).toBeVisible();
  await page.clock.runFor(HOLD_MS);
  await expect(featured(page)).toContainText(next.titleName);
  await expect(tossed(page)).toHaveCount(1);

  // Lost with the card still in the air.
  await writes.lose();
  await expect(lostToast(page)).toBeVisible();
  await expect(featured(page)).toContainText(done.titleName);
  await expect(tossed(page)).toHaveCount(0);
  expect(await movements(featured(page))).toEqual([]);
  expect(await timesTossed(page)).toBe(1);
});

for (const first of ["the row", "the card"] as const) {
  test(`with ${first} pressed first, both wait for the last hold, and the flight wins over the toss`, async ({
    page,
    context,
  }) => {
    // A third row stays behind: the list's last row goes with the list.
    const [done, leaving, next] = await tonight(page, context, [LAST_ONE, LAST_ONE, MORE, MORE]);
    const card = () => written(page, () => mark(featured(page), done).click());
    const onRow = () => written(page, () => mark(row(page, leaving), leaving).click());

    await (first === "the row" ? onRow() : card());
    await page.clock.runFor(300);
    await (first === "the row" ? card() : onRow());
    // The first hold is up and the second isn't: nothing has left.
    await page.clock.runFor(HOLD_MS - 300);
    await expect(featured(page)).toContainText(done.titleName);
    await expect(row(page, leaving)).toHaveCount(1);
    await expect(page.locator(".poster-flight")).toHaveCount(0);
    expect(await timesTossed(page)).toBe(0);
    await page.clock.runFor(300);

    // One thing travels at a time: the poster flies, and the card just changes.
    await expect(featured(page)).toContainText(next.titleName);
    await expect(page.locator(".poster-flight")).toHaveCount(1);
    await expect(tossed(page)).toHaveCount(0);
    expect(await drawn(featured(page))).toMatchObject({ scale: 1, down: 0 });
  });
}

test("a row's title pressed mid-toss: its poster flies, and no copy of either kind is left", async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 390, height: 844 });
  const [done, , pressed] = await tonight(page, context, [LAST_ONE, MORE, MORE]);

  await written(page, () => mark(featured(page), done).click());
  await endHold(page);
  await expect(tossed(page)).toContainText(done.titleName);
  await seek(tossed(page), 0.5);
  /* The poster's flight runs on the page's frames, which a stopped clock holds. */
  await page.clock.resume();

  await page.evaluate(() => {
    const seen = window as unknown as {
      flight?: Animation;
      tossAtPress?: boolean;
      tossUnderFlight?: boolean;
    };
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args: Parameters<typeof animate>) {
      const animation = animate.apply(this, args);
      if (this.matches(".poster-grow")) {
        /* Not `pause()`: the flight is given its start time next, which would set it going. */
        animation.playbackRate = 0;
        seen.flight = animation;
      }
      return animation;
    };
    document.addEventListener(
      "click",
      () => (seen.tossAtPress = document.querySelector("[data-tossed]") !== null),
      { capture: true, once: true },
    );
    /* Watches from after the toss began, so it is told of the copy after the toss is. */
    new MutationObserver((_, observer) => {
      if (document.querySelector("body > .poster-grow") === null) return;
      seen.tossUnderFlight = document.querySelector("[data-tossed]") !== null;
      observer.disconnect();
    }).observe(document.body, { childList: true });
  });

  await row(page, pressed)
    .getByRole("link", { name: new RegExp(pressed.titleName) })
    .click();

  await page.waitForFunction(() => (window as unknown as { flight?: Animation }).flight);
  expect(await page.evaluate(() => (window as unknown as { tossAtPress: boolean }).tossAtPress)).toBe(
    true,
  );
  expect(
    await page.evaluate(() => (window as unknown as { tossUnderFlight: boolean }).tossUnderFlight),
  ).toBe(false);
  await expect(page).toHaveURL(`/titles/${pressed.libraryEntryId}`);
  await expect(page.locator("h1", { hasText: pressed.titleName })).toBeVisible();
  await expect(page.locator("body > .poster-grow")).toHaveCount(1);

  await page.evaluate(() => {
    (window as unknown as { flight: Animation }).flight.playbackRate = 1;
  });
  await expect(page.locator(".poster-flight")).toHaveCount(0);
  await expect(page.locator("html[data-poster-growing]")).toHaveCount(0);
  await expect(tossed(page)).toHaveCount(0);

  await page.goBack();
  await expect(featured(page)).toBeVisible();
  await expect(tossed(page)).toHaveCount(0);
  await expect(page.locator(".poster-flight")).toHaveCount(0);
  expect(await timesTossed(page)).toBe(1);
  expect(errors).toEqual([]);
});

test("a press on the next card during the toss marks that card", async ({ page, context }) => {
  const [done, next] = await tonight(page, context, [LAST_ONE, MORE]);

  await written(page, () => mark(featured(page), done).click());
  await endHold(page);
  await expect(tossed(page)).toHaveCount(1);

  // Through the card in the air, which is over the button.
  await written(page, () => mark(featured(page), next).click());
  await expect(undo(page)).toBeVisible();
  await expect(featured(page)).toContainText(next.titleName);
  await expect(tossed(page)).toHaveCount(1);
  await endHold(page);
  await expect(mark(featured(page), next, 3)).toBeVisible();

  await page.clock.resume();
  await page.reload();
  await expect(mark(featured(page), next, 3)).toBeVisible();
  await expect(page.getByText(done.titleName)).toHaveCount(0);
});

test("leaving Tonight mid-toss takes the card with the screen", async ({ page, context }) => {
  const [done, next] = await tonight(page, context, [LAST_ONE, MORE]);

  await written(page, () => mark(featured(page), done).click());
  await endHold(page);
  await expect(tossed(page)).toHaveCount(1);

  await page.clock.resume();
  await page.getByRole("link", { name: "Library", exact: true }).click();
  await page.waitForURL("**/library");
  await expect(tossed(page)).toHaveCount(0);

  await page.getByRole("link", { name: "Tonight", exact: true }).click();
  await page.waitForURL("**/up-next");
  await expect(featured(page)).toContainText(next.titleName);
  await expect(tossed(page)).toHaveCount(0);
  expect(await movements(featured(page))).toEqual([]);
});

test("with reduced motion the next card and the joined bar show at once", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const [done, next] = await tonight(page, context, [LAST_ONE, LAST_ONE]);
  const segments = () =>
    featured(page).getByRole("img", { name: /episodes this season watched/ }).locator("span");
  const gap = async () =>
    (await drawn(segments().nth(1))).left - (await drawn(segments().nth(0))).right;

  await written(page, () => mark(featured(page), done).click());
  await expect(featured(page).locator("[data-joined]")).toHaveCount(1);
  // One frame or so, far short of --dur-travel: the bar is already whole.
  await page.clock.runFor(50);
  expect(await gap()).toBeLessThan(0.5);
  await expect.soft(featured(page).locator(".season-light")).toBeHidden();
  await endHold(page);

  await expect(featured(page)).toContainText(next.titleName);
  expect.soft(await timesTossed(page)).toBe(0);
  expect.soft(await movements(featured(page))).toEqual([]);

  await written(page, () => mark(featured(page), next).click());
  await endHold(page);
  await expect(page.getByText("Nothing queued for tonight")).toBeVisible();
  await expect(page.locator(".toss-fade")).toHaveCount(0);
  expect(await timesTossed(page)).toBe(0);
});

test("keyboard focus stays on the held tick, then on the next Mark watched, then on the heading", async ({
  page,
  context,
}) => {
  const [first, second] = await tonight(page, context, [MORE, LAST_ONE]);

  // The same show moves on.
  await written(page, () => pressByKeyboard(mark(featured(page), first)));
  await expectKeyboardFocus(heldTick(page));
  await endHold(page);
  await expectKeyboardFocus(mark(featured(page), first, 3));

  // It finishes, and another is next.
  await written(page, () => mark(featured(page), first, 3).press("Enter"));
  await expectKeyboardFocus(heldTick(page));
  await endHold(page);
  await expect(tossed(page)).toHaveCount(1);
  await expectKeyboardFocus(mark(featured(page), second));

  // That one finishes, and nothing is left.
  await written(page, () => mark(featured(page), second).press("Enter"));
  await expectKeyboardFocus(heldTick(page));
  await endHold(page);
  await expect(featured(page)).toHaveCount(0);
  await expect(page.getByText("Nothing queued for tonight")).toBeAttached();
  await expectKeyboardFocus(page.getByRole("heading", { level: 1, name: "Tonight" }));
});

test("keyboard focus goes back to Mark watched after Undo", async ({ page, context }) => {
  const [done] = await tonight(page, context, [LAST_ONE, MORE]);

  await written(page, () => pressByKeyboard(mark(featured(page), done)));
  await expectKeyboardFocus(heldTick(page));
  // *Undo* is in the message: from there the keyboard goes to the page, as everywhere.
  await written(page, () => undo(page).press("Enter"));

  await expect(mark(featured(page), done)).toBeEnabled();
  await expect(page.getByRole("main")).toBeFocused();
  await expect(undo(page)).toHaveCount(0);
});

test("keyboard focus goes back to Mark watched when the write is lost in the hold", async ({
  page,
  context,
}) => {
  const [done] = await tonight(page, context, [LAST_ONE, MORE]);
  const writes = await holdWrites(page);

  await pressByKeyboard(mark(featured(page), done));
  await expectKeyboardFocus(heldTick(page));
  await writes.lose();

  await expect(lostToast(page)).toBeVisible();
  await expectKeyboardFocus(mark(featured(page), done));
});

test("keyboard focus follows the card that comes back when the write is lost after the hold", async ({
  page,
  context,
}) => {
  const [done, next] = await tonight(page, context, [LAST_ONE, MORE]);
  const writes = await holdWrites(page);

  await pressByKeyboard(mark(featured(page), done));
  await expectKeyboardFocus(heldTick(page));
  await page.clock.runFor(HOLD_MS);
  await expectKeyboardFocus(mark(featured(page), next));
  await writes.lose();

  await expect(lostToast(page)).toBeVisible();
  await expectKeyboardFocus(mark(featured(page), done));
});

test("focus the reader has moved elsewhere stays there when the hold ends", async ({
  page,
  context,
}) => {
  const [done, next, third] = await tonight(page, context, [LAST_ONE, MORE, MORE]);

  await written(page, () => pressByKeyboard(mark(featured(page), done)));
  await expectKeyboardFocus(heldTick(page));
  const elsewhere = row(page, third).getByRole("link");
  for (let presses = 0; presses < 12; presses += 1) {
    if (await elsewhere.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press("Tab");
  }
  await expect(elsewhere).toBeFocused();
  await endHold(page);

  await expect(featured(page)).toContainText(next.titleName);
  await expect(elsewhere).toBeFocused();
});

test("a pointer's press moves no focus, in the hold or after it", async ({ page, context }) => {
  const [first, second] = await tonight(page, context, [LAST_ONE, MORE]);

  await written(page, () => mark(featured(page), first).click());
  await expect(undo(page)).toBeVisible();
  expect(await focusIsNowhere(page)).toBe(true);
  await endHold(page);
  await expect(featured(page)).toContainText(second.titleName);
  expect(await focusIsNowhere(page)).toBe(true);

  await written(page, () => mark(featured(page), second).click());
  await written(page, () => undo(page).click());
  await expect(mark(featured(page), second)).toBeEnabled();
  await expect(page.getByRole("main")).toBeFocused();
});

test("a title opened from the card by keyboard owes no focus on the way back", async ({
  page,
  context,
}) => {
  const [first] = await tonight(page, context, [MORE]);
  await page.clock.resume();

  await featured(page).getByRole("link", { name: new RegExp(first.titleName) }).focus();
  await page.keyboard.press("Enter");
  await page.waitForURL(`**/titles/${first.libraryEntryId}`);
  await page.getByRole("link", { name: "Tonight", exact: true }).click();
  await page.waitForURL("**/up-next");

  await expect(mark(featured(page), first)).toBeVisible();
  await expect(mark(featured(page), first)).not.toBeFocused();
});

/**
 * *Not tonight* pressed twice, 100 ms apart, where the pointer already is. One title is put
 * away, and the wait is over once a rise's time is up, whatever became of the rise itself.
 */
for (const how of [
  "as the next card rises",
  "with the rise held back, as in a hidden tab",
  "with the rise cancelled",
  "with reduced motion",
  "with a poster in flight",
] as const) {
  test(`Not tonight ignores a second press ${how}, and takes one after the wait`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    if (how === "with reduced motion") await page.emulateMedia({ reducedMotion: "reduce" });
    const [first, second, third, , leaving] = await tonight(page, context, [
      MORE,
      MORE,
      MORE,
      MORE,
      LAST_ONE,
    ]);
    const moves = how !== "with reduced motion" && how !== "with a poster in flight";
    const skip = featured(page).getByRole("button", { name: "Not tonight", exact: true });
    const message = page.locator("[data-undo-bar]");
    if (how === "with a poster in flight") {
      await written(page, () => mark(row(page, leaving), leaving).press("Enter"));
      await endHold(page);
      await expect(page.locator(".poster-flight")).toHaveCount(1);
      /* The mark's own message goes first. It was placed while the page was scrolled. */
      await page.clock.runFor(6_000);
      await expect(message).toHaveCount(0);
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    }
    await expect(skip).toBeEnabled();
    const box = (await skip.boundingBox())!;
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.click(x, y);
    await expect(message).toContainText(first.titleName);
    await expect(featured(page)).toContainText(second.titleName);
    await expect(tossed(page)).toHaveCount(moves ? 1 : 0);
    expect(await movements(featured(page))).toEqual(moves ? ["toss-rise"] : []);
    if (how === "with the rise cancelled") {
      await featured(page).evaluate((node) => {
        for (const movement of node.getAnimations()) movement.cancel();
      });
    }
    if (how === "as the next card rises") await seek(featured(page), 0.25);

    await page.clock.runFor(100);
    expect(
      await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest("button")?.textContent,
        { x, y },
      ),
    ).toBe("Not tonight");
    await page.mouse.click(x, y);
    await expect(page.getByText("1 put away until tomorrow")).toBeVisible();
    await expect(featured(page)).toContainText(second.titleName);
    await expect(message).toContainText(first.titleName);

    /* Every movement here is stopped, and the page's clock alone goes on. */
    await page.clock.runFor(RISE_MS - 100);
    await expect(skip).toBeEnabled();
    await pressByKeyboard(skip);
    await expect(message).toContainText(second.titleName);
    await expect(featured(page)).toContainText(third.titleName);
    await expect(page.getByText("2 put away until tomorrow")).toBeVisible();
  });
}

test("the last title put away and brought straight back can be put away again", async ({
  page,
  context,
}) => {
  const [only] = await tonight(page, context, [MORE]);
  const skip = featured(page).getByRole("button", { name: "Not tonight", exact: true });
  await skip.press("Enter");
  await expect(page.getByRole("heading", { name: "That's everything for tonight" })).toBeAttached();
  await page.getByRole("button", { name: "Bring back", exact: true }).press("Enter");
  await expect(featured(page)).toContainText(only.titleName);
  await page.clock.runFor(RISE_MS);
  await expect(skip).toBeEnabled();
  await skip.press("Enter");
  await expect(page.getByText("1 put away until tomorrow")).toBeAttached();
});

test("a pending save can be lost after the title on the next episode is put away", async ({
  page,
  context,
}) => {
  const [first, second] = await tonight(page, context, [MORE, MORE]);
  const writes = await holdWrites(page);
  await mark(featured(page), first).press("Enter");
  await expect(heldTick(page)).toBeVisible();
  await expect(featured(page).getByRole("button", { name: "Not tonight" })).toHaveCount(0);
  await endHold(page);
  await expect(mark(featured(page), first, 3)).toBeVisible();

  await featured(page).getByRole("button", { name: "Not tonight" }).press("Enter");
  await expect(featured(page)).toContainText(second.titleName);
  const message = page.locator("[data-undo-bar]");
  await expect(message).toContainText(first.titleName);
  await writes.lose(first.libraryEntryId);
  await expect(lostToast(page)).toBeVisible();
  await expect(featured(page)).toContainText(second.titleName);
  await expect(message).toContainText("Put away until tomorrow.");
  await expect(page.getByRole("main").getByRole("link", { name: new RegExp(first.titleName) })).toHaveCount(0);
});

test("Not tonight and a time choice wait for a row, even after that row's save lands", async ({
  page,
  context,
}) => {
  const [pick, other] = await tonight(page, context, [MORE, MORE], { film: true });
  const writes = await holdWrites(page);
  await mark(row(page, other), other).press("Enter");
  await expect(row(page, other)).toHaveClass(/watch-hold/);
  const skip = featured(page).getByRole("button", { name: "Not tonight", exact: true });
  await skip.press("Enter");
  await expect(skip).toBeDisabled();
  const message = page.locator("[data-undo-bar]");
  await expect(message).toContainText(pick.titleName);
  await page.getByRole("button", { name: "A film", exact: true }).press("Enter");
  await expect(featured(page)).toContainText(pick.titleName);
  await expect(page.getByText("1 put away until tomorrow")).toHaveCount(0);

  await writes.land();
  await expect(row(page, other)).toHaveClass(/watch-hold/);
  await expect(featured(page)).toContainText(pick.titleName);
  await expect(message).toContainText("Put away until tomorrow.");

  await endHold(page);
  await expect(tossed(page)).toContainText(pick.titleName);
  await expect(featured(page)).toContainText("Ready to watch");
  await expect(page.getByText("1 put away until tomorrow")).toBeVisible();
});
