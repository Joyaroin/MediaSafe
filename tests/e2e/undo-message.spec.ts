import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  devices,
  expect,
  test,
  webkit,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { LEAST } from "@/app/(signed-in)/library/undo-place";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { standInForPictures } from "./support/where-to-watch";

/**
 * The *Undo* message as a browser draws it (#857, `design/undo/`): one row with the poster, what
 * happened and a coral button. Where it stands is `tonight-undo.spec.ts`'s.
 *
 * With `MESSAGE_SHEET` set to an external directory, the last test saves every kind of message
 * there, in WebKit on a phone and in Chromium on a computer, light and dark.
 */

test.use({ storageState: { cookies: [], origins: [] } });

const DAY = 24 * 60 * 60 * 1000;
const LONG_TITLE = "W".repeat(96);
/** The longest a list's name can be (`LIST_NAME_MAX_LENGTH`). */
const LONG_LIST = "M".repeat(60);

/** The message that is up. One on its way out is `[data-leaving]`. */
const bar = (page: Page) => page.locator("[data-undo-bar]:not([data-leaving])");
const leaving = (page: Page) => page.locator("[data-undo-bar][data-leaving]");
const undo = (page: Page) => bar(page).getByRole("button", { name: /^Undo/ });
const featured = (page: Page) => page.locator("[data-featured]").filter({ visible: true });
const markCard = (page: Page) => featured(page).getByRole("button", { name: /^Mark / });
const notTonight = (page: Page) =>
  featured(page).getByRole("button", { name: "Not tonight", exact: true });
const markRow = (page: Page, show: SeededTitle) =>
  page
    .locator("li", { has: page.getByRole("link", { name: new RegExp(show.titleName) }) })
    .getByRole("button", { name: /^Mark / });
const episode = (page: Page, number: number) =>
  page
    .getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: new RegExp(`^Mark Season 1, Episode ${number} —`) });

async function account(context: BrowserContext): Promise<string> {
  const session = await seedFixtureSession();
  await context.addCookies(toStorageState(session).cookies as never);
  return session.userId;
}

/** A show with its first episode watched, `daysAgo` ago: the fewer, the nearer the pick. */
const show = (userId: string, name: string, daysAgo: number, episodes = 8) =>
  seedShowWithSeason(userId, {
    name,
    episodes,
    watched: [1],
    watchedAt: new Date(Date.now() - daysAgo * DAY),
  });

async function withDb<T>(run: (db: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>) {
  const pool = createPool(requireDatabaseUrl());
  try {
    return await run(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

/** A list of one title; its address. */
async function listOf(userId: string, name: string, title: SeededTitle): Promise<string> {
  return withDb(async (db) => {
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, title.libraryEntryId));
    const [list] = await db.insert(schema.list).values({ userId, name }).returning();
    await db
      .insert(schema.listMembership)
      .values({ userId, listId: list!.id, titleId: entry!.titleId, position: 1 });
    return `/lists/${list!.id}`;
  });
}

async function setPoster(title: SeededTitle, posterPath: string | null): Promise<void> {
  await withDb(async (db) => {
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, title.libraryEntryId));
    await db.update(schema.title).set({ posterPath }).where(eq(schema.title.id, entry!.titleId));
  });
}

async function open(page: Page, url: string) {
  await standInForPictures(page);
  await page.goto(url);
  await page.waitForLoadState("networkidle");
}

/** Opened with the page's clock stopped, so the message stays until the test says so. */
async function openStopped(page: Page, url: string) {
  await page.clock.install();
  await open(page, url);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
}

/** Holds a stroke from the Up next episode's tick down to `through`, and lets go (#408). */
async function paint(page: Page, from: number, through: number) {
  const row = (number: number) =>
    page.getByRole("region", { name: "Episodes" }).locator("li", { hasText: `Fixture Episode ${number}` });
  await row(through).scrollIntoViewIfNeeded();
  const tick = episode(page, from);
  await tick.click({ trial: true });
  const start = (await tick.boundingBox())!;
  const last = (await row(through).boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await expect(tick).toHaveAttribute("data-painting", "");
  await page.mouse.move(start.x + start.width / 2, last.y + last.height / 2, { steps: 16 });
  await expect(episode(page, through).locator(".bg-text")).toBeVisible();
  await page.mouse.up();
}

interface Said {
  readonly title: string;
  readonly line: string;
  readonly poster: string | null;
  readonly spoken: string;
}

/** Every message the app raises, each raised the way a reader raises it. */
async function everyMessage(context: BrowserContext) {
  const userId = await account(context);
  const pick = await show(userId, "The Bear", 1);
  const next = await show(userId, "Severance", 2);
  const row = await show(userId, "Slow Horses", 3);
  const gaps = await show(userId, "Shrinking", 4);
  const painted = await show(userId, "Silo", 5);
  const film = await seedFilm(userId);
  const bare = await seedFilm(userId, { watched: true });
  await setPoster(bare, null);
  const list = await listOf(userId, "Halloween", row);

  const marked = (title: SeededTitle, number: number): Said => ({
    title: title.titleName,
    line: `Watched · S1 E${number}`,
    poster: title.posterPath,
    spoken: `${title.titleName}. Season 1, Episode ${number} — Fixture Episode ${number}. Watched. You can undo this.`,
  });
  const plain = (title: SeededTitle, line: string, poster: string | null): Said => ({
    title: title.titleName,
    line,
    poster,
    spoken: `${title.titleName}. ${line}. You can undo this.`,
  });

  return [
    {
      kind: "not-tonight",
      async raise(page: Page): Promise<Said> {
        await open(page, "/up-next");
        await expect(featured(page)).toContainText(pick.titleName);
        await notTonight(page).press("Enter");
        return plain(pick, "Put away until tomorrow", pick.posterPath);
      },
    },
    {
      kind: "tonight-pick",
      async raise(page: Page): Promise<Said> {
        await open(page, "/up-next");
        await expect(featured(page)).toContainText(next.titleName);
        await markCard(page).press("Enter");
        return marked(next, 2);
      },
    },
    {
      kind: "tonight-row",
      async raise(page: Page): Promise<Said> {
        await open(page, "/up-next");
        await markRow(page, row).press("Enter");
        return marked(row, 2);
      },
    },
    {
      kind: "film",
      async raise(page: Page): Promise<Said> {
        await open(page, "/up-next");
        await page
          .getByRole("group", { name: "How long have you got?" })
          .getByRole("button", { name: "A film", exact: true })
          .press("Enter");
        await expect(featured(page)).toContainText(film.titleName);
        await markCard(page).press("Enter");
        return plain(film, "Watched", film.posterPath);
      },
    },
    {
      kind: "no-poster",
      async raise(page: Page): Promise<Said> {
        await open(page, `/titles/${bare.libraryEntryId}`);
        await page.getByRole("button", { name: `Record another watch of ${bare.titleName}` }).press("Enter");
        return plain(bare, "Watched", null);
      },
    },
    {
      kind: "title-button",
      async raise(page: Page): Promise<Said> {
        await open(page, `/titles/${gaps.libraryEntryId}`);
        await page.getByRole("button", { name: /^Mark Season 1, Episode 2 —/ }).first().press("Enter");
        return marked(gaps, 2);
      },
    },
    {
      kind: "title-row-with-earlier",
      async raise(page: Page): Promise<Said> {
        await open(page, `/titles/${gaps.libraryEntryId}`);
        await episode(page, 6).press("Enter");
        return marked(gaps, 6);
      },
    },
    {
      kind: "painted-stroke",
      async raise(page: Page): Promise<Said> {
        const before = page.viewportSize()!;
        await page.setViewportSize({ width: before.width, height: 1_800 });
        await open(page, `/titles/${painted.libraryEntryId}`);
        await paint(page, 2, 4);
        await expect(bar(page)).toHaveCount(1);
        await page.setViewportSize(before);
        return plain(painted, "3 episodes marked", painted.posterPath);
      },
    },
    {
      kind: "taken-off-a-list",
      async raise(page: Page): Promise<Said> {
        await open(page, list);
        await page.getByRole("button", { name: `Take ${row.titleName} off this list` }).press("Enter");
        return plain(row, "Taken off Halloween", row.posterPath);
      },
    },
  ];
}

test("every message says its words, with its title's poster or none", async ({ page, context }) => {
  test.setTimeout(240_000); // A limit that only stops a hang.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const message of await everyMessage(context)) {
    const said = await message.raise(page);

    await expect(bar(page).locator("p"), message.kind).toHaveText([said.title, said.line]);
    await expect(
      page.getByRole("status").filter({ hasText: "You can undo this." }),
      message.kind,
    ).toHaveText(said.spoken);
    if (said.poster === null) {
      await expect(bar(page).locator("img"), message.kind).toHaveCount(0);
      /* The words start at the left. */
      const card = (await bar(page).boundingBox())!;
      const words = (await bar(page).locator("p").first().boundingBox())!;
      expect(words.x - card.x, message.kind).toBeCloseTo(18, 0);
    } else {
      await expect(bar(page).locator("img"), message.kind).toHaveAttribute(
        "src",
        `https://image.tmdb.org/t/p/w92${said.poster}`,
      );
    }
    await expect(undo(page), message.kind).toBeVisible();
  }
});

/** The message against the tabs and the pick's two buttons. */
const standing = (page: Page) =>
  page.evaluate(() => {
    const message = document.querySelector<HTMLElement>("[data-undo-bar]:not([data-leaving])")!;
    const box = message.getBoundingClientRect();
    const buttons = [...document.querySelectorAll("[data-featured] [data-pick-actions] button")];
    return {
      at: message.dataset.at ?? "shared",
      height: box.height,
      top: box.top,
      overTabs: document.querySelector("nav.phone-tab-bar")!.getBoundingClientRect().top - box.bottom,
      buttons: buttons.length,
      covered: buttons.filter((button) => {
        const other = button.getBoundingClientRect();
        return (
          box.left < other.right && other.left < box.right &&
          box.top < other.bottom && other.top < box.bottom
        );
      }).length,
    };
  });

for (const press of ["a mark", "Not tonight"] as const) {
  test(`after ${press} on Tonight as it opens, it covers neither of the pick's buttons`, async ({
    page,
    context,
  }) => {
    const userId = await account(context);
    for (const [at, name] of ["The Bear", "Severance", "Silo", "Shrinking"].entries()) {
      await show(userId, name, at + 1);
    }
    await page.emulateMedia({ reducedMotion: "reduce" });

    for (const height of [844, 664]) {
      await page.setViewportSize({ width: 390, height });
      await openStopped(page, "/up-next");
      await (press === "a mark" ? markCard(page) : notTonight(page)).click();
      await expect(bar(page)).toHaveCount(1);
      /* The hold, and the next card's rise, which has the buttons where they stay. */
      await page.clock.runFor(2_000);

      await expect
        .poll(() => standing(page))
        .toMatchObject(
          height === 844
            ? { at: "shared", buttons: 2, covered: 0, height: LEAST }
            : { at: "top", buttons: 2, covered: 0, height: LEAST, top: 12 },
        );
      if (height === 844) expect((await standing(page)).overTabs).toBeCloseTo(12, 0);
    }
  });
}

/** The two lines and the two buttons, measured. */
const measured = (page: Page) =>
  bar(page).evaluate((box) => {
    const card = box.firstElementChild!;
    const [title, line] = [...card.querySelectorAll("p")];
    const [undoButton, also] = [...card.querySelectorAll("button")];
    const lines = (element: Element) =>
      Math.round(element.getBoundingClientRect().height / parseFloat(getComputedStyle(element).lineHeight));
    const around = card.getBoundingClientRect();
    const own = undoButton!.getBoundingClientRect();
    const words = title!.parentElement!.getBoundingClientRect();
    return {
      lines: [lines(title!), lines(line!)],
      cut: [title!.scrollWidth > title!.clientWidth, line!.scrollWidth > line!.clientWidth],
      words: words.width,
      picture: (card.querySelector("img")?.parentElement?.getClientRects().length ?? 0) > 0,
      undo: {
        whole:
          undoButton!.scrollWidth <= undoButton!.clientWidth &&
          own.left >= around.left && own.right <= around.right &&
          own.top >= around.top && own.bottom <= around.bottom,
        high: own.height,
      },
      also: also
        ? {
            under: also.getBoundingClientRect().top >= words.bottom,
            high: also.getBoundingClientRect().height,
          }
        : null,
      sideways: [
        card.scrollWidth - card.clientWidth,
        document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ],
    };
  });

for (const width of [320, 390, 720, 1360]) {
  test(`at ${width} wide the longest words are cut, and both buttons stay whole`, async ({
    page,
    context,
  }) => {
    const userId = await account(context);
    const long = await show(userId, LONG_TITLE, 1);
    const list = await listOf(userId, LONG_LIST, long);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.setViewportSize({ width, height: 800 });

    await openStopped(page, `/titles/${long.libraryEntryId}`);
    await episode(page, 6).press("Enter");
    await expect(bar(page).getByRole("button", { name: "Also mark 4 earlier" })).toBeVisible();
    const marked = await measured(page);
    expect.soft(marked.lines).toEqual([1, 1]);
    /* The setup: the title is longer than its line. */
    expect.soft(marked.cut[0]).toBe(true);
    expect.soft(marked.undo.whole).toBe(true);
    expect.soft(marked.undo.high).toBeGreaterThanOrEqual(44);
    expect.soft(marked.undo.high).toBeLessThan(48);
    expect.soft(marked.also).toMatchObject({ under: true });
    expect.soft(marked.also!.high).toBeLessThan(48);
    expect.soft(marked.words).toBeGreaterThan(100);
    expect.soft(marked.picture).toBe(width >= 390);
    expect.soft(marked.sideways).toEqual([0, 0]);

    /* A browser's smaller text shrinks what is measured in it, and not the buttons' floor. */
    await page.evaluate(() => (document.documentElement.style.fontSize = "75%"));
    const small = await measured(page);
    expect.soft(small.undo.high).toBeGreaterThanOrEqual(44);
    expect.soft(small.also!.high).toBeGreaterThanOrEqual(44);
    await page.evaluate(() => (document.documentElement.style.fontSize = ""));

    await open(page, list);
    await page.getByRole("button", { name: `Take ${long.titleName} off this list` }).press("Enter");
    await expect(bar(page)).toContainText("Taken off");
    const taken = await measured(page);
    expect(taken.lines).toEqual([1, 1]);
    expect(taken.cut).toEqual([true, true]);
    expect(taken.undo.whole).toBe(true);
    expect(taken.sideways).toEqual([0, 0]);
  });
}

/** Stops the card's slide `at` milliseconds in, so a press is made while it is on its way. */
const stopSlide = (page: Page, at: number) =>
  page.addStyleTag({
    content: `.undo-bar:not([data-leaving]) .undo-card {
      animation-delay: -${at}ms !important; animation-play-state: paused !important; }`,
  });

for (const [edge, height] of [["foot", 844], ["top", 664]] as const) {
  for (const at of [0, 60]) {
    test(`a press on Undo ${at}ms into its slide from the ${edge} is Undo's, and nothing behind it is pressed`, async ({
      page,
      context,
    }) => {
      const userId = await account(context);
      const pick = await show(userId, "The Bear", 1);
      await show(userId, "Severance", 2);
      await page.setViewportSize({ width: 390, height });
      await openStopped(page, "/up-next");
      await stopSlide(page, at);
      await markCard(page).press("Enter");
      await expect(bar(page)).toHaveCount(1);
      if (edge === "top") await expect(bar(page)).toHaveAttribute("data-at", "top");

      const spots = await bar(page).evaluate((box) => {
        const card = box.firstElementChild!;
        const button = card.querySelector("button")!;
        const slid = card.getBoundingClientRect().top - box.getBoundingClientRect().top;
        const now = button.getBoundingClientRect();
        const x = now.x + now.width / 2;
        const landed = { x, y: now.y + now.height / 2 - slid };
        const there = document.elementFromPoint(landed.x, landed.y);
        return {
          slid,
          landed,
          now: { x, y: now.y + now.height / 2 },
          buttonThere: button.contains(there),
          messageThere: box.contains(there),
        };
      });
      /* The setup: the card is still on its way, from the edge it stands at. */
      expect(Math.sign(spots.slid)).toBe(edge === "foot" ? 1 : -1);
      expect(spots.messageThere).toBe(true);
      /* At its first frame the button is not yet where it lands. */
      if (at === 0) expect(spots.buttonThere).toBe(false);

      /* Counts every press that lands anywhere but on the message. */
      await page.evaluate(() => {
        const all = window as unknown as { behind: number };
        all.behind = 0;
        document.addEventListener(
          "click",
          (event) => {
            if (!(event.target as Element).closest("[data-undo-bar]")) all.behind += 1;
          },
          true,
        );
      });

      const sent = page.waitForRequest(
        (request) => request.method() === "POST" && request.headers()["next-action"] !== undefined,
      );
      /* Before it has moved, where it will be; on its way, where it is seen. */
      const spot = at === 0 ? spots.landed : spots.now;
      await page.mouse.click(spot.x, spot.y);
      await expect(page.locator("[data-undo-bar]")).toHaveCount(0);
      await sent;
      await expect(page.getByRole("main")).toBeFocused();
      expect(await page.evaluate(() => (window as unknown as { behind: number }).behind)).toBe(0);
      await expect(featured(page)).toContainText(pick.titleName);
      await expect(featured(page)).toContainText("S1 E2");
    });
  }
}

test("the keyboard's ring shows round the coral, and focus goes to the page when it leaves", async ({
  page,
  context,
}) => {
  const userId = await account(context);
  await show(userId, "The Bear", 1);
  await show(userId, "Severance", 2);
  await openStopped(page, "/up-next");
  /* Held on its way out, so that the focus is looked at while it is leaving. */
  await page.addStyleTag({
    content: ".undo-bar[data-leaving] .undo-card { animation-play-state: paused !important; }",
  });

  for (const leaves of ["pressed", "timed out"] as const) {
    await markCard(page).press("Enter");
    await expect(undo(page)).toBeVisible();
    await undo(page).focus();
    const ring = await undo(page).evaluate((button) => {
      const probe = document.createElement("span");
      probe.style.color = "var(--color-text)";
      button.append(probe);
      const text = getComputedStyle(probe).color;
      probe.remove();
      const own = getComputedStyle(button);
      return {
        shown: button.matches(":focus-visible"),
        style: own.outlineStyle,
        width: own.outlineWidth,
        offset: own.outlineOffset,
        text: own.outlineColor === text,
        /* Coral, with nothing of the ring's colour about it. */
        coral: own.backgroundColor !== text,
      };
    });
    expect(ring).toEqual({ shown: true, style: "solid", width: "2px", offset: "3px", text: true, coral: true });

    if (leaves === "pressed") await page.keyboard.press("Enter");
    else await page.clock.runFor(6_000);
    /* The setup: it is still there, leaving. */
    await expect(leaving(page)).toHaveCount(1);
    await expect(page.getByRole("main")).toBeFocused();
    await page.clock.runFor(2_000);
    await page.waitForLoadState("networkidle");
  }
});

/** The line's own animation: when it started, and how long it runs. */
const line = (page: Page) =>
  bar(page)
    .locator("[data-undo-time]")
    .evaluate((element) => {
      const [animation] = element.getAnimations();
      return {
        started: animation!.startTime as number | null,
        runs: animation!.effect!.getTiming().duration,
      };
    });

test("two marks quickly leave one message, the second's, with a whole line", async ({
  page,
  context,
}) => {
  const userId = await account(context);
  await show(userId, "The Bear", 1);
  const second = await show(userId, "Severance", 2);
  await openStopped(page, "/up-next");

  await markCard(page).click();
  await expect(bar(page)).toContainText("The Bear");
  await expect.poll(async () => (await line(page)).started).not.toBeNull();
  const first = await line(page);
  expect(first.runs).toBe(6_000);
  const pressed = await page.evaluate(() => document.timeline.currentTime as number);
  await markRow(page, second).click();

  await expect(bar(page)).toContainText(second.titleName);
  await expect(page.locator("[data-undo-bar]")).toHaveCount(1);
  /* Its line began after the second press, so none of it has run for the first message. */
  await expect.poll(async () => (await line(page)).started).toBeGreaterThanOrEqual(pressed);
});

/** The card's animation as it stands: its name, time and curve. */
const moving = (page: Page, selector: string) =>
  page.locator(`${selector} > div`).evaluate((card) => {
    const style = getComputedStyle(card);
    return {
      name: style.animationName,
      time: style.animationDuration,
      curve: style.animationTimingFunction,
      running: card.getAnimations().length,
    };
  });

test("it slides in from the edge it stands at, once, and fades out", async ({ page, context }) => {
  const userId = await account(context);
  await show(userId, "The Bear", 1);
  const second = await show(userId, "Severance", 2);
  await page.setViewportSize({ width: 390, height: 940 });
  await openStopped(page, "/up-next");

  await markCard(page).click();
  await expect(bar(page)).toHaveCount(1);
  expect(await moving(page, "[data-undo-bar]")).toMatchObject({
    name: "undo-slide",
    time: "0.28s",
    curve: "cubic-bezier(0.16, 1, 0.3, 1)",
  });
  await expect.poll(async () => (await moving(page, "[data-undo-bar]")).running).toBe(0);

  /* A shorter window moves it to the top, and it doesn't slide in again. */
  await page.setViewportSize({ width: 390, height: 664 });
  await expect(bar(page)).toHaveAttribute("data-at", "top");
  expect((await moving(page, "[data-undo-bar]")).running).toBe(0);

  /* Held on its way out, to be looked at. */
  const held = await page.addStyleTag({
    content: ".undo-bar[data-leaving] .undo-card { animation-play-state: paused !important; }",
  });
  await page.clock.runFor(6_000);
  await expect(leaving(page)).toHaveCount(1);
  await expect(leaving(page)).toHaveAttribute("aria-hidden", "true");
  expect(await moving(page, "[data-undo-bar][data-leaving]")).toMatchObject({
    name: "undo-leave",
    time: "0.14s",
  });
  await expect(page.getByRole("button", { name: /^Undo/ })).toHaveCount(0);

  /* A newer message takes its place at once. */
  await markRow(page, second).press("Enter");
  await expect(bar(page)).toContainText(second.titleName);
  await expect(page.locator("[data-undo-bar]")).toHaveCount(1);

  await held.evaluate((style) => (style as HTMLStyleElement).remove());
  await undo(page).press("Enter");
  await expect(page.locator("[data-undo-bar]")).toHaveCount(0);
});

test("with reduced motion it appears and goes, with no line", async ({ page, context }) => {
  const userId = await account(context);
  await show(userId, "The Bear", 1);
  await show(userId, "Severance", 2);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStopped(page, "/up-next");

  await markCard(page).click();
  await expect(bar(page)).toHaveCount(1);
  expect((await moving(page, "[data-undo-bar]")).name).toBe("none");
  await expect(bar(page).locator("[data-undo-time]")).toBeHidden();
  await page.evaluate(() => {
    const all = window as unknown as { left: number };
    all.left = 0;
    new MutationObserver(() => {
      if (document.querySelector("[data-undo-bar][data-leaving]")) all.left += 1;
    }).observe(document.body, { subtree: true, childList: true, attributes: true });
  });

  await page.clock.runFor(6_000);
  await expect(page.locator("[data-undo-bar]")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { left: number }).left)).toBe(0);
});

test("a poster that doesn't load leaves no picture", async ({ page, context }) => {
  const userId = await account(context);
  const broken = await show(userId, "The Bear", 1);
  await setPoster(broken, "/e2e-404-bear.jpg");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStopped(page, "/up-next");

  const refused = page.waitForResponse((response) => response.url().includes("e2e-404-bear"));
  await markCard(page).click();
  expect((await refused).status()).toBe(404);

  await expect(bar(page)).toContainText("The Bear");
  await expect(bar(page).locator("img")).toHaveCount(0);
  const card = (await bar(page).boundingBox())!;
  const words = (await bar(page).locator("p").first().boundingBox())!;
  expect(words.x - card.x).toBeCloseTo(18, 0);
});

test("while the poster is on its way, its place is kept and Undo is there", async ({
  page,
  context,
}) => {
  const userId = await account(context);
  await show(userId, "The Bear", 1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openStopped(page, "/up-next");
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked = 0;
  await page.route("https://image.tmdb.org/t/p/w92/**", async (route) => {
    asked += 1;
    await held;
    await route.fallback();
  });

  await markCard(page).click();
  await expect(undo(page)).toBeVisible();
  await expect.poll(() => asked).toBeGreaterThan(0);
  const card = (await bar(page).boundingBox())!;
  const words = () => bar(page).locator("p").first().boundingBox();
  const before = (await words())!;
  /* `44px` of picture and the gap after it. */
  expect(before.x - card.x).toBeCloseTo(56, 0);

  release();
  await expect
    .poll(() => bar(page).locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  expect((await words())!.x).toBe(before.x);
  expect((await bar(page).boundingBox())!.height).toBe(card.height);
});

test("a message leaving after Also mark keeps what it said", async ({ page, context }) => {
  const userId = await account(context);
  const gaps = await show(userId, "Shrinking", 1);
  await openStopped(page, `/titles/${gaps.libraryEntryId}`);
  await page.addStyleTag({
    content: ".undo-bar[data-leaving] .undo-card { animation-play-state: paused !important; }",
  });
  await episode(page, 6).press("Enter");
  const also = bar(page).getByRole("button", { name: "Also mark 4 earlier" });
  await expect(also).toBeVisible();

  await also.press("Enter");
  /* The setup: the earlier ones are marked, so there is nothing left to offer. */
  await expect(episode(page, 3)).toHaveCount(0);
  await expect(leaving(page)).toContainText("Also mark 4 earlier");
  await expect(page.getByRole("main")).toBeFocused();
});

test("pictures of every message", async ({ page, context, baseURL }) => {
  const folder = process.env.MESSAGE_SHEET;
  test.skip(folder === undefined, "MESSAGE_SHEET names where to save them.");
  test.setTimeout(480_000); // A limit that only stops a hang.
  mkdirSync(folder!, { recursive: true });
  const safari = await webkit.launch();

  /* Each kind raised once, in the order that leaves Tonight as the next expects it. */
  async function photograph(
    shoot: Page,
    its: BrowserContext,
    name: string,
    then?: (kind: string) => Promise<void>,
  ) {
    for (const message of await everyMessage(its)) {
      await message.raise(shoot);
      await expect(bar(shoot)).toHaveCount(1);
      await expect
        .poll(() =>
          bar(shoot)
            .locator("img")
            .evaluateAll((all) => all.every((image) => (image as HTMLImageElement).complete)),
        )
        .toBe(true);
      /* Landed, and part of its time gone. */
      await shoot.waitForTimeout(1_200);
      await shoot.screenshot({ path: path.join(folder!, `${name}-${message.kind}.png`) });
      await then?.(message.kind);
    }
  }

  try {
    for (const theme of ["dark", "light"] as const) {
      for (const height of [844, 664]) {
        const phone = await safari.newContext({
          ...devices["iPhone 13"],
          viewport: { width: 390, height },
          deviceScaleFactor: 2,
          colorScheme: theme,
          baseURL,
          storageState: { cookies: [], origins: [] },
        });
        await photograph(await phone.newPage(), phone, `webkit-390x${height}-${theme}`);
        await phone.close();
      }
      await context.clearCookies();
      await page.setViewportSize({ width: 1360, height: 900 });
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "no-preference" });
      await photograph(page, context, `chromium-1360-${theme}`);
    }
  } finally {
    await safari.close();
  }
});
