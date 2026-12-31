import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";
import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedShowWithSeason, seedUnwatchedTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Tonight in its order — issue #766, spec #722 §1, §2, §6 and *Quick presses*: the parts top
 * to bottom with groups empty in turn, the pick in none of the lists, the loading screen's
 * heading, and marks, time choices, Not tonight, Undo and Bring back pressed at random,
 * ending as a reload shows.
 *
 * `TONIGHT_SEED=<n>` runs the random test on that seed alone. Its seed is printed.
 */

test.use({ storageState: { cookies: [], origins: [] } });

/** `HOLD_MS`, `up-next-card.tsx`. */
const HOLD_MS = 1_200;
const DAY = 24 * 60 * 60 * 1000;

interface Library {
  /** Shows with their first episode watched, most recently first: episodes in each. */
  readonly watching?: readonly number[];
  readonly films?: number;
  readonly notStarted?: number;
  /** An episode still to air, on the first watching show, for *Coming up*. */
  readonly coming?: boolean;
}

async function signIn(context: BrowserContext, library: Library) {
  const session = await seedFixtureSession();
  const shows = [];
  for (const [at, episodes] of (library.watching ?? []).entries()) {
    shows.push(
      await seedShowWithSeason(session.userId, {
        episodes,
        watched: [1],
        watchedAt: new Date(Date.now() - (at + 1) * DAY),
      }),
    );
  }
  for (let at = 0; at < (library.films ?? 0); at += 1) {
    await seedUnwatchedTitle(session.userId, "film");
  }
  for (let at = 0; at < (library.notStarted ?? 0); at += 1) {
    await seedShowWithSeason(session.userId, { episodes: 3, watched: [] });
  }
  if (library.coming === true) await seedNextWeek(shows[0].libraryEntryId);
  await context.addCookies(toStorageState(session).cookies as never);
  return shows;
}

async function seedNextWeek(libraryEntryId: string) {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });
  try {
    const entry = await db.query.libraryEntry.findFirst({
      where: (row, { eq }) => eq(row.id, libraryEntryId),
    });
    await db.insert(schema.episode).values({
      titleId: entry!.titleId,
      tmdbEpisodeId: Math.floor(Math.random() * 2_000_000_000),
      seasonNo: 2,
      episodeNo: 1,
      name: `Next week ${randomUUID()}`,
      airDate: new Date(Date.now() + 7 * DAY).toISOString().slice(0, 10),
    });
  } finally {
    await pool.end();
  }
}

/** Lengths either side of both timed choices, so a mark can outgrow one. */
async function giveLengths(shows: readonly { readonly libraryEntryId: string }[]) {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });
  try {
    for (const [at, { libraryEntryId }] of shows.entries()) {
      const entry = await db.query.libraryEntry.findFirst({
        where: (row, { eq }) => eq(row.id, libraryEntryId),
      });
      const episodes = await db.query.episode.findMany({
        where: (row, { eq }) => eq(row.titleId, entry!.titleId),
      });
      for (const episode of episodes) {
        await db
          .update(schema.episode)
          .set({ runtimeMins: [30, 50, 90][(episode.episodeNo + at) % 3] })
          .where(eq(schema.episode.id, episode.id));
      }
    }
  } finally {
    await pool.end();
  }
}

const CHOICES = ["Any length", "Half an hour", "An hour", "A film"];

/** Whether TMDB's episodes of this show have come in, as the title's row says it. */
async function arrived(libraryEntryId: string, yes: boolean) {
  const pool = createPool(requireDatabaseUrl());
  const db = drizzle(pool, { schema });
  try {
    const entry = await db.query.libraryEntry.findFirst({
      where: (row, { eq }) => eq(row.id, libraryEntryId),
    });
    await db
      .update(schema.title)
      .set({ episodesMirroredAt: yes ? new Date() : null })
      .where(eq(schema.title.id, entry!.titleId));
  } finally {
    await pool.end();
  }
}

const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const keepWatching = (page: Page) => page.getByRole("region", { name: "Keep watching" });

/** What is where: the card's title, then each list's heading over its rows' titles. A row
 *  on its way out is lifted out of its list, and isn't in a place any more. */
const places = (page: Page) =>
  page.evaluate(() => {
    /* React's hidden copy of a page still arriving has a `<main>` too. */
    const main = [...document.querySelectorAll("main")].find((one) => one.getClientRects().length > 0)!;
    const card = main.querySelector("[data-featured] h2")?.textContent ?? null;
    const lists = [...main.querySelectorAll("section:not([data-featured])")]
      .filter((section) => section.getClientRects().length > 0)
      .map((section) => ({
        heading: section.querySelector("h2")?.textContent ?? "",
        rows: [...section.querySelectorAll("li")]
          .filter((row) => getComputedStyle(row).position !== "absolute")
          .map((row) => row.querySelector("p")?.textContent ?? ""),
      }))
      .filter((list) => list.rows.length > 0);
    return { card, lists };
  });

for (const [name, size, library, headings] of [
  [
    "every part",
    { width: 1280, height: 900 },
    { watching: Array<number>(14).fill(4), films: 2, notStarted: 2, coming: true },
    ["Keep watching", "Been a while 2", "Start something new", "Coming up"],
  ],
  [
    "no Keep watching but the pick",
    { width: 390, height: 844 },
    { watching: [4], films: 1, notStarted: 1 },
    ["Start something new"],
  ],
  [
    "no Been a while and no films",
    { width: 390, height: 844 },
    { watching: [4, 4], notStarted: 1 },
    ["Keep watching", "Start something new"],
  ],
  [
    "films only",
    { width: 390, height: 844 },
    { films: 2 },
    ["Start something new"],
  ],
] as const) {
  test(`with ${name}, the parts come in order and the pick is listed nowhere else`, async ({
    page,
    context,
  }) => {
    await context.clearCookies();
    await signIn(context, library);
    await page.setViewportSize(size);
    await page.goto("/up-next");
    const card = featured(page);
    await expect(card).toHaveCount(1);

    /* *Been a while* lists nothing until its heading opens it (#778). */
    const beenAWhile = page.getByRole("button", { name: /^Been a while/ });
    if (headings.some((heading) => heading.startsWith("Been a while"))) {
      expect((await places(page)).lists.map((list) => list.heading)).not.toContainEqual(
        expect.stringMatching(/^Been a while/),
      );
      await beenAWhile.click();
      await expect(beenAWhile).toHaveAttribute("aria-expanded", "true");
    }

    const at = await places(page);
    expect(at.lists.map((list) => list.heading.replace(/(\D)(\d)/, "$1 $2").replace("  ", " "))).toEqual(
      headings,
    );
    const listed = at.lists.filter((list) => list.heading !== "Coming up").flatMap((list) => list.rows);
    expect(listed).not.toContain(at.card);
    expect(new Set(listed).size).toBe(listed.length);

    /* The heading and date are above the card. From `xl:` Coming up is beside it. */
    const heading = (await page.getByRole("heading", { level: 1, name: "Tonight" }).boundingBox())!;
    const box = (await card.boundingBox())!;
    expect(heading.y + heading.height).toBeLessThan(box.y);
    if (headings.includes("Coming up" as never)) {
      const coming = (await page.getByRole("region", { name: "Coming up" }).boundingBox())!;
      const keep = (await page.getByRole("region", { name: "Keep watching" }).boundingBox())!;
      expect(coming.x).toBeGreaterThanOrEqual(box.x + box.width);
      expect(keep.y).toBeGreaterThanOrEqual(box.y + box.height);
    }
  });
}

test("Keep watching goes with its one row, a show still arriving that becomes the pick", async ({
  page,
  context,
}) => {
  const [show] = await signIn(context, { watching: [3], films: 2 });
  await arrived(show.libraryEntryId, false);
  await page.goto("/up-next");
  // The setup: a film is the pick, and the arriving show is all there is to keep watching.
  await expect(keepWatching(page).locator("li")).toHaveCount(1);
  await expect(keepWatching(page)).toContainText(show.titleName);

  await arrived(show.libraryEntryId, true);
  await featured(page).getByRole("button", { name: /^Mark / }).click();

  await expect(featured(page)).toContainText(show.titleName);
  await expect(keepWatching(page)).toHaveCount(0);
});

test("Keep watching stays while its last row closes and its poster flies", async ({
  page,
  context,
}) => {
  const [, last] = await signIn(context, { watching: [4, 2] });
  await page.clock.install();
  await page.goto("/up-next");
  await expect(keepWatching(page).locator("li")).toHaveCount(1);
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

  await keepWatching(page).getByRole("button", { name: /^Mark / }).click();
  await expect(keepWatching(page).locator('[role="img"][data-row-action]')).toBeVisible();
  await page.clock.runFor(HOLD_MS);
  await expect(page.locator(".poster-flight")).toHaveCount(1);
  await expect(keepWatching(page).locator("li")).toContainText(last.titleName);

  await page.clock.runFor(HOLD_MS);
  await expect(keepWatching(page)).toHaveCount(0);
});

test("the empty screen has the heading and the date", async ({ page, context }) => {
  await signIn(context, {});
  await page.goto("/up-next");

  await expect(page.getByRole("heading", { name: "Nothing queued for tonight" })).toBeVisible();
  await expect(page.locator("main h1 + p").filter({ visible: true })).toHaveText(/^\w+day \d{1,2} \w+$/);
});

test("the heading doesn't move when the page arrives over the loading screen", async ({
  page,
  context,
}) => {
  await signIn(context, { watching: [4, 4] });
  for (const size of [
    { width: 390, height: 844 },
    { width: 1280, height: 900 },
  ]) {
    await page.setViewportSize(size);
    await page.goto("/library");
    await page.waitForLoadState("networkidle");
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/up-next*", async (route) => {
      const headers = route.request().headers();
      if (headers.rsc === undefined || headers["next-router-prefetch"] !== undefined) {
        return route.fallback();
      }
      await held;
      await route.continue();
    });

    await page
      .getByRole("navigation", { name: "Primary" })
      .filter({ visible: true })
      .getByRole("link", { name: "Tonight" })
      .click();
    const heading = page.getByRole("heading", { level: 1, name: "Tonight" });
    await expect(page.locator(".pending-card")).toBeVisible();
    const waiting = () =>
      heading.evaluate((element) => ({
        left: element.getBoundingClientRect().left,
        top: element.getBoundingClientRect().top + window.scrollY,
      }));
    await page.evaluate(() =>
      Promise.all(document.getAnimations().filter((one) => one.effect!.getTiming().iterations !== Infinity).map((one) => one.finished)),
    );
    const before = await waiting();
    const cardBefore = await page.locator(".pending-card").boundingBox();

    release();
    await expect(featured(page)).toBeVisible();
    await expect(page.locator(".pending-card")).toHaveCount(0);
    await page.evaluate(() =>
      Promise.all(document.getAnimations().filter((one) => one.effect!.getTiming().iterations !== Infinity).map((one) => one.finished)),
    );
    expect(await waiting()).toEqual(before);
    expect((await featured(page).boundingBox())!.y).toBeCloseTo(cardBefore!.y, 0);
    await page.unroute("**/up-next*");
  }
});

// ── Pressed at random ────────────────────────────────────────────────────────────────

/** The same numbers for the same seed on every machine. */
function drawFrom(seed: number) {
  let next = Math.imul(seed, 2654435761) >>> 0;
  return (count: number) => {
    next = (Math.imul(next, 1664525) + 1013904223) >>> 0;
    return Math.floor((next / 2 ** 32) * count);
  };
}

const isAction = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

const STEPS = 100;
const SEEDS = process.env.TONIGHT_SEED === undefined ? [2, 8] : [Number(process.env.TONIGHT_SEED)];

for (const seed of SEEDS) {
  test(`random marks, time choices, Not tonight, Undo and Bring back from seed ${seed} end as a reload shows`, async ({
    page,
    context,
  }) => {
    test.setTimeout(180_000); // A limit that only stops a hang.
    console.log(`TONIGHT_SEED=${seed}`);
    const draw = drawFrom(seed);
    await giveLengths(await signIn(context, { watching: [2, 4, 2, 6], films: 2, notStarted: 2 }));

    /* Counts the writes the page has had answered or refused. */
    await page.addInitScript(() => {
      const seen = window as unknown as { answered: number };
      seen.answered = 0;
      const send = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        if (!new Headers(init?.headers).has("next-action")) return send(input, init);
        try {
          const response = await send(input, init);
          void response
            .clone()
            .text()
            .then(() => (seen.answered += 1));
          return response;
        } catch (error) {
          seen.answered += 1;
          throw error;
        }
      };
    });
    const answered = () =>
      page.evaluate(() => (window as unknown as { answered: number }).answered);
    const held: Route[] = [];
    await page.route("**/*", (route) => {
      if (!isAction(route)) return route.fallback();
      held.push(route);
    });

    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.clock.install();
    await page.goto("/up-next");
    await expect(featured(page)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);

    const main = page.getByRole("main");
    const ticks = main.locator('button[aria-label^="Mark "]:enabled');
    const notTonight = featured(page).getByRole("button", { name: "Not tonight", exact: true });
    const bringBack = main.getByRole("button", { name: "Bring back", exact: true });
    const message = page.locator("[data-undo-bar]");
    const undos = message.getByRole("button", { name: /^Undo/ });
    /* A row's hold washes it; the card's shows its tick. */
    const holds = () =>
      page.evaluate(
        () =>
          document.querySelectorAll("main li.watch-hold").length +
          document.querySelectorAll("main [data-featured] [data-held-tick]").length,
      );
    /* A turn of the event loop behind whatever React queued. */
    const turn = () =>
      page.evaluate(
        () =>
          new Promise<void>((done) => {
            const channel = new MessageChannel();
            channel.port1.onmessage = () => done();
            channel.port2.postMessage(null);
          }),
      );
    const answer = async (landed: boolean) => {
      const route = held.shift()!;
      const before = await answered();
      if (landed) await route.continue();
      else await route.abort();
      await expect.poll(answered).toBeGreaterThan(before);
      await turn();
    };

    const choice = (name: string) =>
      page.getByRole("group", { name: "How long have you got?" }).getByRole("button", { name, exact: true });
    let chosen = CHOICES[0]!;
    let chosenUnderHold = 0;
    const log: string[] = [];
    let overlaps = 0;
    let lost = 0;
    let undone = 0;
    let putAway = 0;
    let broughtBack = 0;
    let undidPutAway = 0;
    for (let step = 0; step < STEPS; step += 1) {
      const before = await places(page);
      const beforeHolds = await holds();
      const kind = draw(15);
      if (kind === 12 && await notTonight.count() && await notTonight.isEnabled()) {
        log.push(`not tonight ${before.card}`);
        await notTonight.press("Enter");
        await expect(message).toContainText("Put away until tomorrow.");
        putAway += 1;
      } else if (kind === 13 && await bringBack.count()) {
        log.push("bring back");
        await bringBack.press("Enter");
        broughtBack += 1;
        await expect(message.filter({ hasText: "Put away until tomorrow." })).toHaveCount(0);
      } else if (kind === 10) {
        chosen = CHOICES[draw(CHOICES.length)]!;
        log.push(`choose ${chosen}`);
        if ((await holds()) > 0) chosenUnderHold += 1;
        await choice(chosen).press("Enter");
      } else if (kind < 4) {
        const count = await ticks.count();
        if (count === 0) continue;
        const tick = ticks.nth(draw(count));
        log.push((await tick.getAttribute("aria-label"))!.replace(/E2E Fixture /, ""));
        if ((await holds()) > 0) overlaps += 1;
        await tick.press("Enter");
      } else if (kind === 4 || kind === 8) {
        if ((await undos.count()) === 0) continue;
        log.push("undo");
        if (await message.textContent().then((text) => text?.includes("Put away until tomorrow."))) {
          undidPutAway += 1;
        }
        undone += 1;
        await undos.press("Enter");
      } else if (kind < 8) {
        const ms = 200 + draw(8) * 100;
        log.push(`wait ${ms}`);
        await page.clock.runFor(ms);
      } else {
        if (held.length === 0) continue;
        const landed = draw(4) > 0;
        log.push(landed ? "answer" : "lose");
        if (!landed) lost += 1;
        await answer(landed);
      }
      await turn();

      expect(await page.locator("[data-undo-bar]").count(), "two messages").toBeLessThan(2);
      const after = await places(page);
      const titles = [after.card, ...after.lists
        .filter(({ heading }) => heading !== "Coming up")
        .flatMap(({ rows }) => rows)].filter(Boolean);
      expect(new Set(titles).size, `seed ${seed}: ${log.join(", ")}`).toBe(titles.length);
      /* While a hold is on, everything is where it was. */
      if ((await holds()) > 0 && (beforeHolds > 0 || kind < 4)) {
        expect(after, `seed ${seed}: ${log.join(", ")}`).toEqual(before);
      }
    }
    console.log(JSON.stringify({ seed, overlaps, lost, undone, putAway, broughtBack, undidPutAway, chosenUnderHold }));
    if (process.env.TONIGHT_SEED === undefined) {
      expect(overlaps, "no two holds overlapped").toBeGreaterThan(0);
      expect(lost, "no save was lost").toBeGreaterThan(0);
      expect(undone, "no Undo was pressed").toBeGreaterThan(0);
      expect(putAway, "no pick was put away").toBeGreaterThan(0);
      expect(broughtBack, "Bring back was never pressed").toBeGreaterThan(0);
      if (seed === 2) expect(undidPutAway, "no Not tonight was undone").toBeGreaterThan(0);
      expect(chosenUnderHold, "no choice was made during a hold").toBeGreaterThan(0);
    }

    /* Every save answered, every hold over, the last render taken up. */
    await expect(async () => {
      while (held.length > 0) await answer(true);
      await page.clock.runFor(HOLD_MS * 3);
      expect(await holds()).toBe(0);
      expect(held).toHaveLength(0);
    }).toPass({ timeout: 60_000 });
    await page.unroute("**/*");
    await page.clock.resume();
    await page.waitForLoadState("networkidle");
    await expect(page.locator("li[style*='position: absolute']")).toHaveCount(0);
    const settled = await places(page);

    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Tonight" })).toBeVisible();
    await page.waitForLoadState("networkidle");
    /* A fresh load is *Any length*, so the last choice is made again. */
    await expect(choice("Any length")).toHaveAttribute("aria-pressed", "true");
    await choice(chosen).press("Enter");

    await expect.poll(() => places(page), `seed ${seed}: ${log.join(", ")}`).toEqual(settled);
  });
}
