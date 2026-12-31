import { execFileSync } from "node:child_process";
import path from "node:path";

import { expect, test, type BrowserContext, type Locator, type Page, type Route } from "@playwright/test";

import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * The season's progress on Tonight's card, as a browser draws it. It follows the card's
 * position as a mark lands (#364), and a season too long for segments on the row it has is
 * one bar (#674; the rule itself is swept in `tests/season-bar.test.ts`).
 *
 * Nothing here depends on how fast the machine is: the page's clock is stopped, so a hold
 * ends when a test says so, and a movement is slowed until it cannot end, then moved by hand.
 * Every test seeds its own account: each one marks its library.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/** `HOLD_MS`, `up-next-card.tsx`. */
const HOLD_MS = 1_200;

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1360, height: 900 };

/** The longest season segments are drawn for on a row this wide: each at least 4px, 4px apart. */
const longestFor = (row: number) => Math.floor((row + 4) / 8);

/** Signs the browser in as a new account with one show of `episodes`, `watched` of them. */
async function account(
  context: BrowserContext,
  episodes: number,
  watched: number,
  nextSeason = 0,
): Promise<SeededTitle> {
  const session = await seedFixtureSession();
  const show = await seedShowWithSeason(session.userId, {
    episodes,
    watched: Array.from({ length: watched }, (_, index) => index + 1),
    nextSeason,
  });
  await context.clearCookies();
  await context.addCookies(toStorageState(session).cookies as never);
  return show;
}

const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
/** The row itself: its accessible name is the count in words. */
const row = (page: Page) =>
  featured(page).getByRole("img", { name: /episodes this season watched/ });
const fill = (page: Page) => featured(page).locator("[data-season-fill]");
const button = (page: Page, name: RegExp) => featured(page).getByRole("button", { name });
const mark = (page: Page) => button(page, /^Mark .* watched$/);
/** The shared message's *Undo*, once a save lands. */
const undo = (page: Page) =>
  page.locator("[data-undo-bar]").getByRole("button", { name: /^Undo marking/ });
/** The tick the card holds on. */
const heldTick = (page: Page) => featured(page).locator("[data-held-tick]");
const light = (page: Page) => featured(page).locator(".season-light");
const lostToast = (page: Page) => page.getByRole("alert").getByText("That did not save");

/**
 * What each row draws: segments or one bar, and how many px of it are coral and how many
 * the rest, as far as they are inside the row.
 */
const measure = (rows: Element[]) =>
  rows.map((node) => {
    const wide = (element: Element) => element.getBoundingClientRect().width;
    const shown = (element: Element) => getComputedStyle(element).display !== "none";
    const paint = (element: Element | undefined) =>
      element === undefined ? "" : getComputedStyle(element).backgroundColor;
    const segments = [...node.querySelectorAll(":scope > span")].filter(shown);
    const watched = segments.filter((one) => one.hasAttribute("data-watched"));
    const rest = segments.filter((one) => !one.hasAttribute("data-watched"));
    const track = node.querySelector(":scope > [data-season-bar]")!;
    const bar = shown(track);
    const inner = track.firstElementChild!;
    const box = node.getBoundingClientRect();
    const sum = (all: Element[]) => all.reduce((total, one) => total + wide(one), 0);
    const inside = bar
      ? Math.max(
          0,
          Math.min(inner.getBoundingClientRect().right, box.right) -
            Math.max(inner.getBoundingClientRect().left, box.left),
        )
      : sum(watched);
    return {
      episodes: Number(node.getAttribute("data-episodes")),
      watched: Number(node.getAttribute("aria-label")!.split(" ")[0]),
      bar,
      segments: segments.length,
      narrowest: Math.min(...segments.map(wide)),
      width: box.width,
      height: box.height,
      barWidth: bar ? wide(track) : 0,
      fillWidth: bar ? wide(inner) : 0,
      coral: inside,
      rest: bar ? box.width - inside : sum(rest),
      coralPaint: bar ? paint(inner) : paint(watched[0]),
      restPaint: bar ? paint(track) : paint(rest[0]),
    };
  });
const drawing = async (page: Page) => (await row(page).evaluateAll(measure))[0];

/** Coral on a bar this wide: watched ÷ aired, with at least 4px of each colour there is. */
function barCoral(width: number, watched: number, episodes: number): number {
  if (watched === 0) return 0;
  if (watched === episodes) return width;
  return Math.min(width - 4, Math.max(4, (width * watched) / episodes));
}

/** Opens Tonight with its clock stopped, so a hold lasts until a test ends it. */
async function open(page: Page, size = PHONE) {
  await page.setViewportSize(size);
  await countAnswers(page);
  await page.clock.install();
  await page.goto("/up-next");
  await expect(mark(page)).toBeEnabled();
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

/** From here the bar's own movement cannot end by itself. */
const slowTheBar = (page: Page) =>
  page.addStyleTag({ content: `[data-season-fill] { transition-duration: 1000s !important; }` });

/** What is moving on the fill. */
const moving = (page: Page) =>
  fill(page).evaluate((node) =>
    node.getAnimations().map((one) => (one as CSSTransition).transitionProperty),
  );

/** Runs the stopped clock far enough for the button to have narrowed into the tick, short of
 *  the hold's end: until then the tick is still over *Undo*. */
const narrow = (page: Page) => page.clock.runFor(500);

const seek = (element: Locator, fraction: number) =>
  element.evaluate((node, fraction) => {
    const [movement] = node.getAnimations();
    const { delay, duration } = movement.effect!.getTiming();
    movement.pause();
    movement.currentTime = Number(delay) + Number(duration) * fraction;
  }, fraction);

const land = (page: Page) =>
  fill(page).evaluate((node) => {
    for (const movement of node.getAnimations()) movement.finish();
  });

/** The bar goes from `from` watched to `to` by `transform`, at its full width throughout. */
async function expectBarToMove(page: Page, episodes: number, from: number, to: number) {
  await expect.poll(() => moving(page)).toEqual(["transform"]);
  const at = async () => drawing(page);
  await seek(fill(page), 0);
  const start = await at();
  expect(start.coral).toBeCloseTo(barCoral(start.width, from, episodes), 0);
  await seek(fill(page), 0.5);
  const half = await at();
  expect(half.coral).toBeGreaterThan(Math.min(start.coral, barCoral(start.width, to, episodes)));
  expect(half.coral).toBeLessThan(Math.max(start.coral, barCoral(start.width, to, episodes)));
  expect(half.fillWidth).toBeCloseTo(half.barWidth, 1);
  await land(page);
  expect((await at()).coral).toBeCloseTo(barCoral(start.width, to, episodes), 0);
}

/** The bar stands at `watched`, with the count in words beside it. */
async function expectBarAt(page: Page, watched: number, episodes: number) {
  await expect(featured(page)).toContainText(`${watched} of ${episodes}`);
  await expect(row(page)).toHaveAttribute(
    "aria-label",
    `${watched} of ${episodes} episodes this season watched`,
  );
  await expect
    .poll(async () => {
      const now = await drawing(page);
      return Math.abs(now.coral - barCoral(now.width, watched, episodes));
    })
    .toBeLessThan(0.5);
}

const isAction = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

/** Counts the writes the page has had answered in full (`tonight-toss.spec.ts`'s way). */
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

async function written(page: Page, press: () => Promise<void>) {
  const before = await answered(page);
  await press();
  await answeredAfter(page, before);
}

/** Holds every write on the wire until the test says what becomes of it. */
async function holdWrites(page: Page) {
  const held: Route[] = [];
  await page.route("**/*", (route) => {
    if (!isAction(route)) return route.fallback();
    held.push(route);
  });
  const take = async () => {
    await expect.poll(() => held.length).toBeGreaterThan(0);
    return held.splice(0);
  };
  return {
    async land() {
      const routes = await take();
      const before = await answered(page);
      for (const route of routes) await route.continue();
      await answeredAfter(page, before);
    },
    async drop() {
      for (const route of await take()) await route.abort();
    },
    async refuse() {
      for (const route of await take()) await route.fulfill({ status: 500, body: "no" });
    },
  };
}

test("the season bar advances on a mark and returns on Undo", async ({ page, context }) => {
  // Four aired episodes, the first watched: segments, at one in four.
  await account(context, 4, 1);
  await page.goto("/up-next");
  const filled = () =>
    row(page).evaluate((segments) => {
      const all = segments.querySelectorAll(":scope > span");
      const watched = segments.querySelectorAll(":scope > span[data-watched]");
      return Math.round((watched.length / all.length) * 100);
    });
  await expect.poll(filled).toBe(25);

  await mark(page).click();
  await expect.poll(filled).toBe(50);

  await undo(page).click();
  await expect.poll(filled).toBe(25);
});

test("every season from 1 to 200 shows its progress at both widths, drawn by the rule", async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await account(context, 4, 1);
  await page.goto("/up-next");
  await expect(mark(page)).toBeEnabled();

  const lengths = Array.from({ length: 200 }, (_, index) => index + 1);
  /* One watched and one left of every length, which is where a share is smallest. */
  const seasons = lengths.flatMap((released) =>
    [...new Set([Math.min(1, released - 1), 1, released - 1])].map((watched) => ({
      watched,
      released,
    })),
  );
  const markup: string[] = JSON.parse(
    execFileSync(
      "npx",
      ["tsx", path.join(__dirname, "support/season-rows.tsx"), JSON.stringify(seasons)],
      { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    ),
  );
  /* The rows go under the card's own, so each is as wide as that one; and again on rows made
     exactly as wide as their segments need, and a quarter of a pixel narrower. */
  const needs = (episodes: number) => 8 * episodes - 4;
  const exact = seasons.flatMap((season, at) =>
    season.watched !== 1 ? [] : [needs(season.released), needs(season.released) - 0.25].map(
      (width) => `<div data-exact="" style="width: ${width}px">${markup[at]}</div>`,
    ),
  );
  await row(page).evaluate(
    (node, [loose, fixed]) => {
      const holder = document.createElement("div");
      holder.innerHTML = `<div data-loose="">${loose}</div>${fixed}`;
      node.parentElement!.after(holder);
    },
    [markup.join(""), exact.join("")],
  );

  for (const size of [PHONE, DESKTOP]) {
    await page.setViewportSize(size);
    const own = await drawing(page);
    const loose = await page.locator("[data-loose] [role=img]").evaluateAll(measure);
    expect(loose).toHaveLength(seasons.length);

    const wrong: string[] = [];
    for (const one of loose) {
      const name = `${one.watched} of ${one.episodes} on ${one.width}px`;
      const short = one.episodes <= longestFor(own.width);
      if (one.width !== own.width) wrong.push(`${name}: not the card's row`);
      if (one.height !== 4) wrong.push(`${name}: ${one.height}px high`);
      if (one.bar === short) wrong.push(`${name}: ${one.bar ? "a bar" : "segments"}`);
      if (short && (one.segments !== one.episodes || one.narrowest < 4 - 1 / 32)) {
        wrong.push(`${name}: ${one.segments} segments, narrowest ${one.narrowest}`);
      }
      if (!short && (one.segments !== 0 || one.barWidth !== own.width)) {
        wrong.push(`${name}: a bar ${one.barWidth}px wide beside ${one.segments} segments`);
      }
      // Something to see: at least 4px of each colour there is.
      if (one.watched > 0 && one.coral < 4 - 1 / 32) wrong.push(`${name}: ${one.coral}px coral`);
      if (one.watched < one.episodes && one.rest < 4 - 1 / 32) {
        wrong.push(`${name}: ${one.rest}px of the rest`);
      }
      if (!short && Math.abs(one.coral - barCoral(one.width, one.watched, one.episodes)) > 0.1) {
        wrong.push(`${name}: ${one.coral}px coral is not its share`);
      }
      if (one.watched > 0 && one.coralPaint !== own.coralPaint) wrong.push(`${name}: coral`);
      if (one.watched < one.episodes && one.restPaint !== own.restPaint) wrong.push(`${name}: rest`);
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    // Both drawings were seen, so neither half of the rule passed for want of rows.
    expect(loose.some((one) => one.bar)).toBe(true);
    expect(loose.some((one) => !one.bar)).toBe(true);

    // A row exactly as wide as the segments need draws them, each 4px; any narrower, the bar.
    const fixed = await page.locator("[data-exact] [role=img]").evaluateAll(measure);
    expect(fixed).toHaveLength(2 * lengths.length);
    const off = fixed.filter((one) =>
      one.width === needs(one.episodes)
        ? one.bar || one.segments !== one.episodes || one.narrowest !== 4
        : !one.bar || one.segments !== 0,
    );
    expect(off.slice(0, 5)).toEqual([]);
    expect(fixed.filter((one) => one.bar)).toHaveLength(lengths.length);
  }
});

for (const [device, size] of [
  ["phone", PHONE],
  ["desktop", DESKTOP],
] as const) {
  test(`on a ${device}, the first paint draws each side of the limit, and 90 episodes`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize(size);
    await account(context, 4, 1);
    await page.goto("/up-next");
    /* The page streams: `goto` can be done before the card is in it. */
    await expect(row(page)).toBeVisible();
    const { width } = await drawing(page);
    const longest = longestFor(width);
    expect(longest).toBeLessThan(90);

    /* No script of the app's from here, so nothing is hydrated and no effect runs: what is
       drawn is the server's markup under the stylesheet, which is the first paint. */
    let refused = 0;
    await page.route("**/_next/static/**/*.js*", (route) => {
      refused += 1;
      return route.abort();
    });
    for (const [episodes, bar] of [
      [longest, false],
      [longest + 1, true],
      [90, true],
    ] as const) {
      await account(context, episodes, 1);
      await page.goto("/up-next");
      await expect(row(page)).toBeVisible();
      const first = await drawing(page);
      expect({ episodes, width: first.width, bar: first.bar }).toEqual({ episodes, width, bar });
      expect(first.segments).toBe(bar ? 0 : episodes);
      expect(first.height).toBe(4);
      expect(first.coral).toBeGreaterThanOrEqual(4 - 1 / 32);
      expect(first.rest).toBeGreaterThanOrEqual(4);
      await expect(featured(page)).toContainText(`1 of ${episodes}`);
    }
    expect(refused).toBeGreaterThan(0);
  });
}

test("turning the phone redraws by the rule, at rest and in the hold, and moves nothing else", async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    // A fixture poster that TMDB does not have is not the app's error.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      errors.push(message.text());
    }
  });
  // Too long for a 390 phone, short enough for the desktop's words, the left 60% of its card.
  const episodes = 43;
  await account(context, episodes, 20);
  await open(page);
  const around = async () => {
    const bar = (await row(page).boundingBox())!;
    const count = (await featured(page).locator("[data-pick-line]").boundingBox())!;
    const action = (await featured(page)
      .locator("[data-card-action], [data-held-tick]")
      .first()
      .boundingBox())!;
    return {
      above: bar.y - (count.y + count.height),
      below: action.y - (bar.y + bar.height),
    };
  };
  const check = async (watched: number, size: typeof PHONE) => {
    await page.setViewportSize(size);
    const now = await drawing(page);
    const short = episodes <= longestFor(now.width);
    expect(short).toBe(size === DESKTOP);
    expect(now.bar).toBe(!short);
    expect(now.segments).toBe(short ? episodes : 0);
    expect(now.height).toBe(4);
    await expectBarOrSegmentsAt(watched);
    // Nothing is left moving by the change.
    expect(await moving(page)).toEqual([]);
  };
  const expectBarOrSegmentsAt = async (watched: number) => {
    const now = await drawing(page);
    if (now.bar) await expectBarAt(page, watched, episodes);
    else expect(now.coral).toBeCloseTo(watched * now.narrowest, 0);
  };

  await check(20, PHONE);
  const resting = await around();
  await check(20, DESKTOP);
  expect(await around()).toEqual(resting);
  await check(20, PHONE);
  expect(await around()).toEqual(resting);

  await written(page, () => mark(page).click());
  await expect(undo(page)).toBeVisible();
  await narrow(page);
  await check(21, DESKTOP);
  await check(21, PHONE);
  await check(21, DESKTOP);
  await page.clock.runFor(HOLD_MS);
  await expect(mark(page)).toBeEnabled();
  await check(21, PHONE);
  expect(errors).toEqual([]);
});

test("a mark slides a long season's bar along, and Undo slides it back", async ({
  page,
  context,
}) => {
  await account(context, 90, 30);
  await open(page);
  expect((await drawing(page)).bar).toBe(true);
  await expectBarAt(page, 30, 90);
  await expect(fill(page)).toHaveCSS("transition-duration", "0.28s");
  await slowTheBar(page);
  expect(await moving(page)).toEqual([]);

  await written(page, () => mark(page).click());
  await expectBarToMove(page, 90, 30, 31);
  await expectBarAt(page, 31, 90);

  await narrow(page);
  await written(page, () => undo(page).click());
  await expectBarToMove(page, 90, 31, 30);
  await expectBarAt(page, 30, 90);
  await page.clock.runFor(HOLD_MS);
  await expectBarAt(page, 30, 90);
});

for (const [how, lose] of [
  ["dropped", "drop"],
  ["refused", "refuse"],
] as const) {
  test(`a write ${how} in the hold puts the bar back`, async ({ page, context }) => {
    await account(context, 90, 30);
    await open(page);
    const writes = await holdWrites(page);

    await mark(page).click();
    await expectBarAt(page, 31, 90);
    await writes[lose]();
    await expect(lostToast(page)).toBeVisible();
    await expectBarAt(page, 30, 90);
    await page.clock.runFor(HOLD_MS * 2);
    await expectBarAt(page, 30, 90);
  });
}

test("a write lost after the hold puts the bar back, and a reload agrees", async ({
  page,
  context,
}) => {
  await account(context, 90, 30);
  await open(page);
  const writes = await holdWrites(page);

  await mark(page).click();
  await expect(heldTick(page)).toBeVisible();
  await page.clock.runFor(HOLD_MS);
  await expect(mark(page)).toBeVisible();
  await expectBarAt(page, 31, 90);
  await writes.drop();
  await expect(lostToast(page)).toBeVisible();
  await expectBarAt(page, 30, 90);

  await page.clock.resume();
  await page.reload();
  await expectBarAt(page, 30, 90);
});

test("a write still on its way keeps the bar where the mark put it, and after it lands", async ({
  page,
  context,
}) => {
  await account(context, 90, 30);
  await open(page);
  const writes = await holdWrites(page);

  await mark(page).click();
  await expect(heldTick(page)).toBeVisible();
  await page.clock.runFor(HOLD_MS * 3);
  await expectBarAt(page, 31, 90);
  await writes.land();
  await expectBarAt(page, 31, 90);

  await page.clock.resume();
  await page.reload();
  await expectBarAt(page, 31, 90);
});

test("a lost Undo leaves the bar on the watch the server still has", async ({ page, context }) => {
  await account(context, 90, 30);
  await open(page);
  await written(page, () => mark(page).click());
  await expectBarAt(page, 31, 90);

  const writes = await holdWrites(page);
  await narrow(page);
  await undo(page).click();
  await writes.drop();
  await expect(lostToast(page)).toBeVisible();
  await expectBarAt(page, 31, 90);
  await page.clock.runFor(HOLD_MS * 2);
  await page.clock.resume();
  await page.reload();
  await expectBarAt(page, 31, 90);
});

test("finishing a long season fills the bar, then light runs along it, inside the hold", async ({
  page,
  context,
}) => {
  // A bar on the phone, segments on the desktop.
  const episodes = 43;
  await account(context, episodes, episodes - 1);
  await open(page);
  // One left of 43 is under 8px of this row, and is drawn as its own share.
  const before = await drawing(page);
  expect((before.width * 1) / episodes).toBeLessThan(8);
  expect(before.rest).toBeCloseTo(before.width / episodes, 0);
  await expect(light(page)).toHaveCount(0);
  await slowTheBar(page);
  await page.addStyleTag({ content: `.season-light { animation-play-state: paused !important; }` });

  await written(page, () => mark(page).click());
  await narrow(page);
  await expect(row(page)).toHaveAttribute("data-joined", "");
  await expectBarToMove(page, episodes, episodes - 1, episodes);
  const whole = await drawing(page);
  expect(whole.bar).toBe(true);
  expect(whole.rest).toBeCloseTo(0, 1);
  // Squared as the joined segments are, and already one piece: nothing closes up.
  await expect(featured(page).locator("[data-season-bar]")).toHaveCSS("border-radius", "0px");
  await expect(fill(page)).toHaveCSS("border-radius", "0px");

  // The light's time is the segments' own: after the join's 420ms, for 700ms, once.
  await expect(light(page)).toHaveCSS("animation-delay", "0.42s");
  await expect(light(page)).toHaveCSS("animation-duration", "0.7s");
  await expect(light(page)).toHaveCSS("animation-iteration-count", "1");
  const track = featured(page).locator(".season-light-track");
  const box = async (element: Locator) => (await element.boundingBox())!;
  const along = await box(track);
  expect(along).toEqual(await box(row(page)));
  await seek(light(page), 0);
  expect((await box(light(page))).x + along.width).toBeLessThanOrEqual(along.x + 1);
  await seek(light(page), 0.5);
  expect(Math.abs((await box(light(page))).x - along.x)).toBeLessThan(2);
  await seek(light(page), 0.999);
  expect((await box(light(page))).x).toBeGreaterThanOrEqual(along.x + along.width - 2);

  // Turned while it holds: the segments are there, joined, and the bar is there again after.
  await page.setViewportSize(DESKTOP);
  const wide = await drawing(page);
  expect(wide.bar).toBe(false);
  expect(wide.segments).toBe(episodes);
  await expect(row(page)).toHaveAttribute("data-joined", "");
  expect(wide.coral).toBeCloseTo(wide.width, 0);
  await expect(light(page)).toHaveCount(1);
  await page.setViewportSize(PHONE);
  expect((await drawing(page)).bar).toBe(true);
  await expect(light(page)).toHaveCount(1);

  await written(page, () => undo(page).click());
  await expect(light(page)).toHaveCount(0);
  await expect(row(page)).not.toHaveAttribute("data-joined", "");
  await land(page);
  await expectBarAt(page, episodes - 1, episodes);
});

test("a card moving on into a long season changes its segments for a bar", async ({
  page,
  context,
}) => {
  await account(context, 5, 4, 90);
  await open(page);
  expect(await drawing(page)).toMatchObject({ bar: false, segments: 5 });

  await written(page, () => mark(page).click());
  await expect(row(page)).toHaveAttribute("data-joined", "");
  await page.clock.runFor(HOLD_MS);

  await expectBarAt(page, 0, 90);
  expect(await drawing(page)).toMatchObject({ bar: true, segments: 0, height: 4, coral: 0 });
  await expect(row(page)).not.toHaveAttribute("data-joined", "");
});

test("with reduced motion the bar shows each result at once, and runs no light", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const episodes = 90;
  await account(context, episodes, episodes - 2);
  await open(page);
  await slowTheBar(page);
  await expect(fill(page)).toHaveCSS("transition-property", "none");

  const whereItStands = async (watched: number) => {
    expect(await moving(page)).toEqual([]);
    const now = await drawing(page);
    expect(now.coral).toBeCloseTo(barCoral(now.width, watched, episodes), 0);
  };
  await written(page, () => mark(page).click());
  await whereItStands(episodes - 1);
  await narrow(page);
  await written(page, () => undo(page).click());
  await whereItStands(episodes - 2);

  await written(page, () => mark(page).click());
  await page.clock.runFor(HOLD_MS);
  await written(page, () => mark(page).click());
  await whereItStands(episodes);
  await expect(light(page)).toBeHidden();
});
