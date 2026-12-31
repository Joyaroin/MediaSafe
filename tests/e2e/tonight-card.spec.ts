import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  devices,
  expect,
  test,
  webkit,
  type BrowserContextOptions,
  type Page,
  type Route,
} from "@playwright/test";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import { nameSize, PICK_NAME_SIZES } from "@/app/(signed-in)/library/name-size";
import type { TitleWhereToWatch } from "@/app/api/where-to-watch/[kind]/[tmdbId]/route";
import { bandFor } from "@/app/poster-tint";
import { createPool, requireDatabaseUrl } from "@/db/driver";
import * as schema from "@/db/schema";

import { PICK_REACH } from "../support/pick-card";
import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";
import { fetchNoOtherTab } from "./support/tabs";

/**
 * The pick's card (#768, spec #722 §3): its height, its names, its line, its colours, its
 * picture, and that nothing on it moves. An account holds one title, so that title is the
 * pick: one for each kind of pick with a name of one line, and one with a name of two.
 */

const ONE_LINE = "Severance";
const TWO_LINES = "The Unfortunate Mindhunter Investigation";

type Kind = "show" | "not started" | "film";
const LABELS: Record<Kind, string> = {
  show: "Up next",
  "not started": "Ready to start",
  film: "Ready to watch",
};

interface Account extends SeededTitle {
  readonly kind: Kind;
  readonly lines: 1 | 2;
  readonly name: string;
  readonly state: Extract<BrowserContextOptions["storageState"], object>;
}

const accounts: Account[] = [];
/** A show of one short title, for what changes its picture and its episodes. */
const account = (kind: Kind, lines: 1 | 2) =>
  accounts.find((one) => one.kind === kind && one.lines === lines)!;

const WIDE = "/e2e-wide-picture.jpg";
const COLOUR = "#2a6fdb";

async function database<T>(run: (db: ReturnType<typeof drizzle<typeof schema>>) => Promise<T>) {
  const pool = createPool(requireDatabaseUrl());
  try {
    return await run(drizzle(pool, { schema }));
  } finally {
    await pool.end();
  }
}

/** The title behind a library entry, changed before any page has read it. */
const change = (
  libraryEntryId: string,
  title: Partial<typeof schema.title.$inferInsert>,
  episodeMins: number | null = null,
) =>
  database(async (db) => {
    const [entry] = await db
      .select({ titleId: schema.libraryEntry.titleId })
      .from(schema.libraryEntry)
      .where(eq(schema.libraryEntry.id, libraryEntryId));
    if (Object.keys(title).length > 0) {
      await db.update(schema.title).set(title).where(eq(schema.title.id, entry!.titleId));
    }
    if (episodeMins !== null) {
      await db
        .update(schema.episode)
        .set({ runtimeMins: sql`${episodeMins}` })
        .where(eq(schema.episode.titleId, entry!.titleId));
    }
  });

const upTo = (n: number) => Array.from({ length: n }, (_, index) => index + 1);

/** An account whose one title is a pick of this kind, with a name of one line or two. */
async function seedAccount(kind: Kind, lines: 1 | 2): Promise<Account> {
  const session = await seedFixtureSession();
  const name = lines === 1 ? ONE_LINE : TWO_LINES;
  let seeded: SeededTitle;
  if (kind === "film") {
    seeded = await seedFilm(session.userId);
    await change(seeded.libraryEntryId, { name, runtimeMins: 139 });
  } else {
    /* The one-line show is 3 of 10 at 54 min, the other 13 of 24 at 1 h 12 min. */
    const [episodes, watched, mins] = lines === 1 ? [10, 3, 54] : [24, 13, 72];
    seeded = await seedShowWithSeason(session.userId, {
      name,
      episodes,
      watched: kind === "show" ? upTo(watched) : [],
    });
    await change(seeded.libraryEntryId, {}, mins);
  }
  const state = toStorageState(session) as Account["state"];
  return { ...seeded, kind, lines, name, state };
}

test.beforeAll(async () => {
  for (const kind of ["show", "not started", "film"] as const) {
    for (const lines of [1, 2] as const) accounts.push(await seedAccount(kind, lines));
  }

  const authDir = path.join(__dirname, ".auth");
  mkdirSync(authDir, { recursive: true });
  writeFileSync(path.join(authDir, "tonight-card-session.json"), JSON.stringify(accounts[0]!.state));
});

test.use({ storageState: path.join(__dirname, ".auth", "tonight-card-session.json") });

/* Nothing here needs TMDB's pictures, and a test of them routes its own. Where to watch is
   failed at the browser, so no test reaches TMDB, and a test of the line answers its own. */
test.beforeEach(async ({ page }) => {
  await page.route("https://image.tmdb.org/**", (route) => route.abort());
  await page.route("**/api/where-to-watch/**", (route) => route.abort());
});

const card = (page: Page) => page.locator("[data-featured]").filter({ visible: true });

/** Tonight as this account reads it, with its card drawn and its fonts in. */
async function open(page: Page, who: Account) {
  await page.context().clearCookies();
  await page.context().addCookies(who.state.cookies);
  await page.goto("/up-next");
  await expect(card(page)).toContainText(who.name);
  await expect(card(page)).toContainText(LABELS[who.kind]);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
}

/* ── *Mark watched* above the tabs ───────────────────────────────────────────────────── */

const WIDTHS = [360, 390, 430];
const HEIGHTS = [664, 740, 844];

async function buttonAboveTabs(page: Page, width: number, height: number, who: Account) {
  await page.setViewportSize({ width, height });
  const at = await card(page).evaluate((element) => {
    window.scrollTo(0, 0);
    const choices = document.querySelector("[data-time-choice]")!.getBoundingClientRect();
    const box = element.getBoundingClientRect();
    const name = element.querySelector("h2")!;
    const button = element.querySelector<HTMLElement>("[data-card-action]")!;
    const skip = [...element.querySelectorAll("button")].find((button) => button.textContent === "Not tonight")!;
    const tabs = document.querySelector("nav.phone-tab-bar")!.getBoundingClientRect();
    /* From each side of a button to what is drawn in it: its icon, then its words. */
    const room = (one: HTMLElement) => {
      const outer = one.getBoundingClientRect();
      const icon = one.querySelector("svg")!.getBoundingClientRect();
      const words = document.createRange();
      const texts = document.createTreeWalker(one, NodeFilter.SHOW_TEXT);
      words.selectNodeContents(texts.nextNode()!);
      const said = words.getBoundingClientRect();
      return {
        left: icon.left - outer.left,
        right: outer.right - said.right,
        between: said.left - icon.right,
        cut: one.scrollWidth - one.clientWidth,
        lines: Math.round(said.height / parseFloat(getComputedStyle(one).lineHeight)),
        hidden: one.querySelector("svg")!.getAttribute("aria-hidden"),
      };
    };
    return {
      rooms: [room(button), room(skip)],
      scrolled: window.scrollY,
      choicesShown: choices.height > 0,
      underChoices: box.top >= choices.bottom,
      top: box.top,
      height: box.height,
      /* The name's box holds its padding, so lines are counted from its link's boxes. */
      lines: Math.round(
        name.getBoundingClientRect().height / parseFloat(getComputedStyle(name).fontSize),
      ),
      button: button.getBoundingClientRect(),
      skip: skip.getBoundingClientRect(),
      tabsTop: tabs.top,
      tabsShown: tabs.height > 0,
    };
  });

  const where = `${who.kind}, ${who.lines} line(s), ${width} × ${height}`;
  /* The setup: the screen at the top, the card under the time choices (#771), the tabs
     there, and the name taking the lines it is swept for. */
  expect(at.scrolled, where).toBe(0);
  expect([at.choicesShown, at.underChoices], where).toEqual([true, true]);
  expect(at.tabsShown, where).toBe(true);
  expect(at.lines, where).toBe(who.lines);
  expect(at.button.height, where).toBe(48);
  expect(at.skip.height, where).toBe(at.button.height);
  expect(at.skip.top, where).toBe(at.button.top);
  expect(at.skip.left, where).toBeGreaterThanOrEqual(at.button.right);
  for (const room of at.rooms) {
    expect(room, where).toMatchObject({ cut: 0, lines: 1, hidden: "true" });
    expect(Math.min(room.left, room.right), `${where}: the words touch the edge`).toBeGreaterThan(3);
    expect(room.between, where).toBeGreaterThan(0);
  }
  expect(at.button.bottom, `${where}: Mark watched under the tabs`).toBeLessThanOrEqual(at.tabsTop);
  /* The words fit, so the card is as high as the rule makes it. */
  expect(at.height, where).toBeCloseTo(Math.min(500, Math.max(340, height - 262)), 0);
}

test("measures both buttons at 360 × 664 with and without the offline banner", async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 360, height: 664 });
  const measure = () => card(page).evaluate((node) => {
    const tabs = document.querySelector("nav.phone-tab-bar")!.getBoundingClientRect().top;
    const buttons = [...node.querySelectorAll("[data-pick-actions] button")];
    return {
      top: node.getBoundingClientRect().top,
      banner: document.querySelector("[data-offline-banner]")!.getBoundingClientRect().height,
      gaps: buttons.map((button) => tabs - button.getBoundingClientRect().bottom),
      scroll: window.scrollY,
    };
  });
  for (const who of accounts) {
    await open(page, who);
    await page.evaluate(() => window.scrollTo(0, 0));
    const online = await measure();
    expect(online.gaps, who.kind).toHaveLength(2);
    expect(online.gaps.every((gap) => gap >= 0), who.kind).toBe(true);
    await context.setOffline(true);
    await expect.poll(async () => (await measure()).banner).toBeGreaterThan(0);
    const offline = await measure();
    expect(offline.scroll).toBe(0);
    expect(offline.gaps).toHaveLength(2);
    await page.mouse.wheel(0, 70);
    await expect.poll(async () => (await measure()).scroll).toBeGreaterThan(0);
    await expect.poll(async () => Math.min(...(await measure()).gaps)).toBeGreaterThanOrEqual(0);
    console.log(JSON.stringify({ kind: who.kind, lines: who.lines, online, offline, scrolled: await measure() }));
    await context.setOffline(false);
    await expect.poll(async () => (await measure()).banner).toBe(0);
  }
});

/** The card's height where the words are no higher (spec #722 §3): the least and the most it is
 *  below `lg:`, and from there the least, its share of the window, and the most. */
const CARD_HEIGHTS = [
  [390, 560, 340],
  [390, 844, 500],
  [1280, 600, 360],
  [1280, 800, 432],
  [1280, 1000, 480],
] as const;

test("the card is as high as the rule says, and the whole of Mark watched is above the tabs, from 360 × 664 up", async ({
  page,
}) => {
  for (const who of accounts) {
    await open(page, who);
    for (const width of WIDTHS) {
      for (const height of HEIGHTS) await buttonAboveTabs(page, width, height, who);
    }
    if (who.lines === 2) continue;
    for (const [width, height, expected] of CARD_HEIGHTS) {
      await page.setViewportSize({ width, height });
      const drawn = await card(page).evaluate((section) => section.getBoundingClientRect().height);
      expect(drawn, `${who.kind}, ${width} × ${height}`).toBeCloseTo(expected, 0);
    }
  }
});

test("the whole of Mark watched is above the tabs in WebKit", async ({ baseURL }) => {
  test.skip(
    !existsSync(webkit.executablePath()),
    "WebKit isn't installed here: `npx playwright install webkit` installs it.",
  );
  const browser = await webkit.launch();
  try {
    for (const who of accounts) {
      const context = await browser.newContext({
        ...devices["iPhone 13"],
        baseURL,
        storageState: who.state,
      });
      const page = await context.newPage();
      await page.route("https://image.tmdb.org/**", (route) => route.abort());
      await open(page, who);
      await buttonAboveTabs(page, 360, 664, who);
      await buttonAboveTabs(page, 430, 844, who);
      await context.close();
    }
  } finally {
    await browser.close();
  }
});

/* ── Names ───────────────────────────────────────────────────────────────────────────── */

const NAMES = [
  "Severance",
  "Westworld",
  "Mindhunter",
  "Wednesday",
  "Homecoming",
  /* 22 characters and 23, where a name turns long. */
  "Mindhunter: Homecoming",
  "Mindhunter: Homecomings",
  /* One word too long for any size. */
  "Donaudampfschifffahrtsgesellschaftskapitänswitwe",
];

/** The name as drawn: its size, and the words the lines split. */
async function drawnName(page: Page) {
  return card(page)
    .locator("h2")
    .evaluate(async (h2) => {
      const style = getComputedStyle(h2);
      await document.fonts.load(`650 16px ${style.fontFamily}`, h2.textContent!);
      const size = parseFloat(style.fontSize);
      const wide = matchMedia("(min-width: 64rem)").matches;
      const node = h2.querySelector("a")!.firstChild as Text;
      const context = document.createElement("canvas").getContext("2d")!;
      const widthAt = (text: string, px: number) => {
        context.font = `650 ${px}px ${style.fontFamily}`;
        context.letterSpacing = `${-0.01 * px}px`;
        return context.measureText(text).width;
      };
      const range = document.createRange();
      const lineOf = (index: number) => {
        range.setStart(node, index);
        range.setEnd(node, index + 1);
        return Math.round(range.getClientRects()[0]!.top);
      };
      const words = [...node.data.matchAll(/[^\s-]+-?/g)].map((found) => ({
        word: found[0],
        from: found.index,
        to: found.index + found[0].length,
      }));
      const split = words.filter(({ from, to }) => {
        for (let index = from + 1; index < to; index += 1) {
          if (Math.abs(lineOf(index) - lineOf(from)) > 2) return true;
        }
        return false;
      });
      const room = h2.clientWidth;
      const smallest = (wide ? 2.25 : 1.625) * 16;
      return {
        size,
        wide,
        smallest,
        split: split.map(({ word }) => word),
        splitThoughItFits: split
          .filter(({ word }) => widthAt(word, smallest) <= room)
          .map(({ word }) => word),
        over: h2.scrollWidth - h2.clientWidth,
        clamp: style.getPropertyValue("-webkit-line-clamp"),
        pageOver: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      };
    });
}

test("a name is as large as its longest word fits, and no word is split that would fit", async ({
  page,
}) => {
  const who = account("show", 1);
  await open(page, who);
  /* The setup: what the server wrote is the name's own size, at both widths. */
  const written = () =>
    card(page)
      .locator("h2")
      .evaluate((h2) => [
        (h2 as HTMLElement).style.getPropertyValue("--name-size"),
        (h2 as HTMLElement).style.getPropertyValue("--name-size-wide"),
      ]);
  expect(await written()).toEqual([
    nameSize(who.name, PICK_NAME_SIZES.below),
    nameSize(who.name, PICK_NAME_SIZES.wide),
  ]);

  let splits = 0;
  for (const width of [360, 390, 1024, 1280, 1360]) {
    await page.setViewportSize({ width, height: 844 });
    for (const name of NAMES) {
      await card(page)
        .locator("h2")
        .evaluate(
          (h2, [text, below, wide]) => {
            h2.querySelector("a")!.textContent = text!;
            (h2 as HTMLElement).style.setProperty("--name-size", below!);
            (h2 as HTMLElement).style.setProperty("--name-size-wide", wide!);
          },
          [name, nameSize(name, PICK_NAME_SIZES.below), nameSize(name, PICK_NAME_SIZES.wide)],
        );
      const at = await drawnName(page);
      const where = `${name} at ${width}`;
      const long = [...name].length > 22;
      const [largest, longLargest] = at.wide ? [64, 44] : [44, 29.6];

      expect(at.wide, where).toBe(width >= 1024);
      expect(at.clamp, where).toBe("2");
      expect(at.splitThoughItFits, where).toEqual([]);
      expect(at.size, where).toBeGreaterThanOrEqual(at.smallest - 0.05);
      expect(at.size, where).toBeLessThanOrEqual((long ? longLargest! : largest!) + 0.05);
      expect(at.over, where).toBeLessThanOrEqual(0);
      expect(at.pageOver, where).toBeLessThanOrEqual(0);
      splits += at.split.length;
    }
  }
  /* The setup: the word too long for any size was split somewhere. */
  expect(splits).toBeGreaterThan(0);
});

/* ── The line ────────────────────────────────────────────────────────────────────────── */

async function drawnLine(page: Page) {
  return card(page).evaluate((section) => {
    const words = section.querySelector<HTMLElement>("[data-tonight-text]")!;
    const style = getComputedStyle(words);
    const line = section.querySelector<HTMLElement>("[data-pick-line]")!;
    const facts = line.querySelector<HTMLElement>(".col-start-1:not(.roll-out) p")!;
    const season = facts.querySelector("span")!;
    const place = section.querySelector<HTMLElement>("[data-pick-service]")!;
    const said = place.querySelector<HTMLElement>("[data-pick-service-words]")!;
    return {
      room: words.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
      lineHeight: line.getBoundingClientRect().height,
      factsHeight: facts.getBoundingClientRect().height,
      cut:
        facts.scrollWidth - facts.clientWidth > 0 ||
        facts.getBoundingClientRect().right > line.getBoundingClientRect().right + 0.5,
      words: facts.innerText,
      /* The service's words: cut or not, whole in the page, and inside the line. */
      saidCut: said.scrollWidth > said.clientWidth,
      said: said.textContent!,
      saidHeight: said.getBoundingClientRect().height,
      placeInside: said.getBoundingClientRect().right <= line.getBoundingClientRect().right + 0.5,
      thisSeason: getComputedStyle(season).display !== "none",
    };
  });
}

/** Longer than any line has room for. */
const LONGEST = `Paramount Plus Premium with Showtime ${"Amazon".repeat(12)} Channel`;

/** What the place can say (spec #722 §9), and the answer that says it. */
const SAYS: [string, TitleWhereToWatch | null][] = [
  [LONGEST, { services: [{ name: LONGEST, logoPath: "/logo.jpg" }], rentOrBuy: false }],
  ["Rent or buy only", { services: [], rentOrBuy: true }],
  ["Not streaming in Canada", { services: [], rentOrBuy: false }],
  ["Services did not load", null],
];

test("the length and the count are whole, only the service is cut, and no sentence from 390", async ({
  page,
}) => {
  const seen = new Set<boolean>();
  let answer: TitleWhereToWatch | null = null;
  await page.route("**/api/where-to-watch/**", (route) =>
    answer === null ? route.fulfill({ status: 500 }) : route.fulfill({ json: answer }),
  );
  /* A logo takes its room, so it is measured with one. */
  await page.route("https://image.tmdb.org/**", (route) =>
    route.fulfill({ contentType: "image/png", body: PIXEL }),
  );
  for (const [lines, facts] of [
    [1, "54 min · 3 of 10"],
    [2, "1 h 12 min · 13 of 24"],
  ] as const) {
    for (const [words, says] of SAYS) {
      answer = says;
      await open(page, account("show", lines));
      for (const width of [360, 390, 1280, 1360]) {
        await page.setViewportSize({ width, height: 844 });
        await expect(card(page).locator("[data-pick-service-words]")).toHaveText(words);
        await expect(card(page).locator("[data-pick-service] img")).toHaveCount(
          says?.services.length ?? 0,
        );
        const at = await drawnLine(page);
        const where = `${words} beside ${facts} at ${width}`;

        expect(at.thisSeason, where).toBe(at.room >= 350);
        expect(at.words, where).toBe(at.thisSeason ? `${facts} this season` : facts);
        expect(at.cut, `${where}: the length or the count is cut`).toBe(false);
        expect(at.placeInside, `${where}: the service's words run off the line`).toBe(true);
        expect(at.said, where).toBe(words);
        /* The setup: the long name is more than fits. A sentence is whole from 390. */
        if (words === LONGEST) expect(at.saidCut, where).toBe(true);
        else if (width >= 390) expect(at.saidCut, `${where}: the sentence is cut`).toBe(false);
        expect(at.saidHeight, `${where}: more than one line`).toBeLessThan(24);
        expect(at.factsHeight, `${where}: more than one line`).toBeLessThan(24);
        expect(at.lineHeight, where).toBe(32);
        seen.add(at.thisSeason);
      }
    }
  }
  /* The setup: the sweep reached both sides of 350px. */
  expect([...seen].sort()).toEqual([false, true]);
});

/* ── Dark in either theme, and the words inside the shade ────────────────────────────── */

test("in the light theme the card is dark, with more contrast too, and the page is not", async ({
  page,
}) => {
  await page.emulateMedia({ colorScheme: "light", contrast: "more" });
  await open(page, account("show", 1));

  const colours = await card(page).evaluate((section) => {
    const probe = document.createElement("span");
    const painted = (value: string, under: Element) => {
      probe.style.color = value;
      under.append(probe);
      const colour = getComputedStyle(probe).color;
      probe.remove();
      return colour;
    };
    return {
      more: matchMedia("(prefers-contrast: more)").matches,
      scheme: getComputedStyle(section).colorScheme,
      name: getComputedStyle(section.querySelector("h2")!).color,
      facts: getComputedStyle(section.querySelector("[data-pick-facts], [data-numeric]")!).color,
      darkText: painted("var(--dark-text)", section),
      lightText: painted("var(--text)", section),
      heading: getComputedStyle(document.querySelector("main h1")!).color,
      pageScheme: getComputedStyle(document.documentElement).colorScheme,
    };
  });

  expect(colours.more).toBe(true);
  expect(colours.darkText).not.toBe(colours.lightText);
  expect(colours.scheme).toBe("dark");
  expect(colours.name).toBe(colours.darkText);
  /* With more contrast the dim words take the text's colour: the dark one. */
  expect(colours.facts).toBe(colours.darkText);
  expect(colours.heading).toBe(colours.lightText);
  expect(colours.pageScheme).not.toBe("dark");
});

test("from lg: the words keep to the left 60% and stand where the shade was computed", async ({
  page,
}) => {
  for (const lines of [1, 2] as const) {
    await open(page, account("show", lines));
    for (const width of [1024, 1280, 1360]) {
      await page.setViewportSize({ width, height: 900 });
      const at = await card(page).evaluate((section) => {
        const box = section.getBoundingClientRect();
        const up = (selector: string) =>
          box.bottom - section.querySelector(selector)!.getBoundingClientRect().top;
        const label = section.querySelector("[data-tonight-text] > p")!;
        const range = document.createRange();
        range.selectNodeContents(label);
        return {
          width: box.width,
          wordsShare: section.querySelector("[data-tonight-text]")!.getBoundingClientRect().width / box.width,
          shade: getComputedStyle(section.querySelector("[data-pick-shade]")!).backgroundImage,
          wordsShade: getComputedStyle(section.querySelector("[data-tonight-text]")!).backgroundImage,
          label: up("[data-tonight-text] > p"),
          labelRight: range.getBoundingClientRect().right - box.left,
          name: up("h2"),
          episode: up("h2 + div"),
          facts: up("[data-pick-line]"),
        };
      });
      const where = `${lines} line(s) at ${width}`;
      expect(at.width, where).toBeGreaterThanOrEqual(540);
      expect(at.wordsShare, where).toBeCloseTo(0.6, 2);
      expect(at.shade.match(/linear-gradient/g), where).toHaveLength(2);
      expect(at.wordsShade, where).toBe("none");
      expect(at.label, where).toBeLessThanOrEqual(PICK_REACH.label[lines]);
      expect(at.labelRight, where).toBeLessThanOrEqual(PICK_REACH.labelRight);
      /* The name's box has a tenth of its size above its letters as padding. */
      expect(at.name, where).toBeLessThanOrEqual(PICK_REACH.name[lines] + 8);
      expect(at.episode, where).toBeLessThanOrEqual(PICK_REACH.episode[lines]);
      expect(at.facts, where).toBeLessThanOrEqual(PICK_REACH.facts[lines]);
    }
  }
});

/* ── The picture ─────────────────────────────────────────────────────────────────────── */

/** Each file asked for, once. A failed one can be asked for again: Chromium does that where
 *  the server's stream moves the card into its place after the failure. */
const files = (asked: readonly string[]) => [...new Set(asked)];

/** A 1×1 PNG. */
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64",
);

test("one picture file is asked for, never two, and a failed one leaves the title's colour", async ({
  page,
}) => {
  /* Accounts of their own, changed before any page has read them. */
  const who = await seedAccount("show", 1);
  await change(who.libraryEntryId, { backdropPath: WIDE, posterColour: COLOUR });
  const bare = await seedAccount("show", 2);
  await change(bare.libraryEntryId, { posterPath: null });
  const asked: string[] = [];
  let fails = false;
  await fetchNoOtherTab(page, "/up-next");
  await page.unroute("https://image.tmdb.org/**");
  await page.route("https://image.tmdb.org/**", (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return fails ? route.abort() : route.fulfill({ contentType: "image/png", body: PIXEL });
  });
  const picture = card(page).locator("img");

  for (const [width, file] of [
    [390, `/t/p/w780${WIDE}`],
    [1360, `/t/p/w1280${WIDE}`],
  ] as const) {
    /* Off the screen before the window is resized: a card already drawn would ask for the
       other width's file as it changes. */
    await page.goto("about:blank");
    asked.length = 0;
    await page.setViewportSize({ width, height: 844 });
    await open(page, who);
    await expect(picture).toHaveCSS("opacity", "1");
    await page.waitForLoadState("networkidle");
    expect(asked).toEqual([file]);
    await expect(picture).not.toHaveAttribute("loading", /./);
  }

  /* Still on its way: the card is its colour, and the picture is in nobody's way. Then it
     arrives. */
  let arrive!: () => void;
  const arriving = new Promise<void>((resolve) => (arrive = resolve));
  await page.route("https://image.tmdb.org/**", async (route) => {
    await arriving;
    await route.fallback();
  });
  asked.length = 0;
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(card(page).getByRole("button", { name: /^Mark / })).toBeEnabled();
  await expect(picture).toHaveCSS("opacity", "0");
  expect(await picture.evaluate((image) => (image as HTMLImageElement).complete)).toBe(false);
  arrive();
  await expect(picture).toHaveCSS("opacity", "1");
  await page.unroute("https://image.tmdb.org/**");
  await page.route("https://image.tmdb.org/**", (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return fails ? route.abort() : route.fulfill({ contentType: "image/png", body: PIXEL });
  });

  fails = true;
  asked.length = 0;
  await page.reload();
  /* The poster is asked for in its place (#852), and fails too. */
  await expect.poll(() => files(asked).length).toBe(2);
  await page.waitForLoadState("networkidle");
  expect(files(asked)).toEqual([`/t/p/w1280${WIDE}`, `/t/p/w342${who.posterPath}`]);
  await expect(picture).toHaveCSS("opacity", "0");
  const band = await picture.evaluate((image) => {
    const behind = image.closest("div")!;
    const probe = document.createElement("div");
    probe.style.background = behind.parentElement!.style.getPropertyValue("--band");
    document.body.append(probe);
    const wanted = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return { drawn: getComputedStyle(behind).backgroundColor, wanted };
  });
  expect(bandFor(COLOUR)).toContain("oklch");
  expect(band.drawn).toBe(band.wanted);

  /* With no picture, no poster and no colour: `sunk`, the card's own, and nothing is asked
     for. */
  asked.length = 0;
  await open(page, bare);
  await page.waitForLoadState("networkidle");
  await expect(card(page).locator("img")).toHaveCount(0);
  expect(asked).toEqual([]);
  const sunk = await card(page).evaluate((section) => {
    const probe = document.createElement("div");
    probe.style.background = "var(--dark-sunk)";
    section.append(probe);
    const wanted = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const behind = section.querySelector("[aria-hidden]")!;
    return { drawn: getComputedStyle(behind).backgroundColor, wanted };
  });
  expect(sunk.drawn).toBe(sunk.wanted);
});

/* ── The poster in the wide picture's place (#852) ───────────────────────────────────── */

/** A poster's shape, so that how it is cut and placed can be measured. */
const POSTER = {
  contentType: "image/svg+xml",
  body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"><rect width="200" height="300" fill="#c33"/></svg>',
};

/** TMDB's pictures, by file: each is answered, fails or waits, and every path is noted. They
 *  are Tonight's alone: no other tab is fetched ahead, with the posters it would bring. */
async function standInPictures(page: Page) {
  await fetchNoOtherTab(page, "/up-next");
  const asked: string[] = [];
  const failing = new Set<string>();
  const holds = new Map<string, Promise<void>>();
  await page.unroute("https://image.tmdb.org/**");
  await page.route("https://image.tmdb.org/**", async (route) => {
    const { pathname } = new URL(route.request().url());
    const file = pathname.slice(pathname.lastIndexOf("/"));
    asked.push(pathname);
    await holds.get(file);
    return failing.has(file) ? route.abort() : route.fulfill(POSTER);
  });
  const hold = (file: string) => {
    let release!: () => void;
    holds.set(file, new Promise<void>((resolve) => (release = resolve)));
    return release;
  };
  return { asked, failing, hold };
}

const pickImage = (page: Page) => card(page).locator("img");

/** The card's picture as drawn, from the card's own corner. */
async function drawnPicture(page: Page) {
  return pickImage(page).evaluate((image: HTMLImageElement) => {
    const own = image.closest("[data-featured]")!.getBoundingClientRect();
    const box = image.getBoundingClientRect();
    const style = getComputedStyle(image);
    return {
      file: image.currentSrc.slice(image.currentSrc.lastIndexOf("/")),
      card: { width: own.width, height: own.height },
      left: box.left - own.left,
      top: box.top - own.top,
      width: box.width,
      height: box.height,
      fit: `${style.objectFit} ${style.objectPosition}`,
      mask: style.maskImage,
    };
  });
}

/** The poster, loaded, at the card's top: all of the card below `lg:`, its right from there. */
async function posterStands(page: Page, posterPath: string) {
  await expect(pickImage(page)).toHaveCount(1);
  await expect(pickImage(page)).toHaveCSS("opacity", "1");
  const at = await drawnPicture(page);
  const wide = page.viewportSize()!.width >= 1024;
  const where = `at ${page.viewportSize()!.width}`;

  expect(at.file, where).toBe(posterPath);
  expect(at.fit, where).toBe("cover 50% 0%");
  expect(at.top, where).toBeCloseTo(0, 0);
  expect(at.height, where).toBeCloseTo(at.card.height, 0);
  expect(at.left, where).toBeCloseTo(wide ? at.card.width * 0.6 : 0, 0);
  expect(at.width, where).toBeCloseTo(at.card.width * (wide ? 0.4 : 1), 0);
  if (wide) expect(at.mask, where).toMatch(/^linear-gradient\(90deg, rgba\(0, 0, 0, 0\)/);
  else expect(at.mask, where).toBe("none");
  return at;
}

async function signedIn(page: Page, who: Account) {
  await page.context().clearCookies();
  await page.context().addCookies(who.state.cookies);
}

for (const kind of ["show", "film"] as const) {
  test(`a ${kind}'s card shows its poster with no wide picture or a failed one, asking for one file of it`, async ({
    page,
  }) => {
    const bare = await seedAccount(kind, 1);
    const broken = await seedAccount(kind, 1);
    const whole = await seedAccount(kind, 1);
    await change(broken.libraryEntryId, { backdropPath: WIDE });
    await change(whole.libraryEntryId, { backdropPath: WIDE });
    const pictures = await standInPictures(page);

    /* Off the screen first: a card already drawn would ask again as the window changes. */
    const visit = async (who: Account, width: number) => {
      await page.goto("about:blank");
      pictures.asked.length = 0;
      await page.setViewportSize({ width, height: 844 });
      await open(page, who);
      await page.waitForLoadState("networkidle");
    };

    for (const [width, size, wideSize] of [
      [390, 500, 780],
      [1360, 342, 1280],
    ] as const) {
      for (const who of [bare, broken]) {
        pictures.failing.clear();
        pictures.failing.add(WIDE);
        await visit(who, width);
        const at = await posterStands(page, who.posterPath);
        const first = who === broken ? [`/t/p/w${wideSize}${WIDE}`] : [];
        expect(files(pictures.asked)).toEqual([...first, `/t/p/w${size}${who.posterPath}`]);
        expect(pictures.asked.filter((path) => path.endsWith(who.posterPath))).toHaveLength(1);
        /* Sharp on this screen, of one pixel to a CSS pixel: the file is no narrower than
           the poster is drawn. */
        expect(size).toBeGreaterThanOrEqual(Math.max(at.width, (at.height * 2) / 3));

        /* And the poster fails too: the colour, and no mark. */
        pictures.failing.add(who.posterPath);
        await visit(who, width);
        expect(files(pictures.asked)).toEqual([...first, `/t/p/w${size}${who.posterPath}`]);
        await expect(pickImage(page)).toHaveCount(1);
        expect(await pickImage(page).evaluate((image: HTMLImageElement) => [image.complete, image.naturalWidth])).toEqual([true, 0]);
        await expect(pickImage(page)).toHaveCSS("opacity", "0");
      }

      pictures.failing.clear();
      await visit(whole, width);
      await expect(pickImage(page)).toHaveCSS("opacity", "1");
      expect(pictures.asked).toEqual([`/t/p/w${wideSize}${WIDE}`]);
    }

    /* The window widened past `lg:` and across it with a poster up. A wide picture that
       failed is not asked for again. */
    pictures.failing.add(WIDE);
    await visit(broken, 390);
    await posterStands(page, broken.posterPath);
    const wideAsked = () => pictures.asked.filter((path) => path.endsWith(WIDE));
    const before = wideAsked();
    expect(files(before)).toEqual([`/t/p/w780${WIDE}`]);
    for (const width of [1024, 1280, 1360, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await posterStands(page, broken.posterPath);
    }
    await page.waitForLoadState("networkidle");
    expect(wideAsked()).toEqual(before);
  });
}

/** Whether React has this element, and so hears its events. */
const heard = (page: Page) =>
  pickImage(page).evaluate((image) => Object.keys(image).some((key) => key.startsWith("__reactProps")));

/** The wide picture fails while the page's scripts are held back, then they run. */
async function failsBeforeReact(page: Page, who: Account) {
  const pictures = await standInPictures(page);
  pictures.failing.add(WIDE);
  let run!: () => void;
  const scripts = new Promise<void>((resolve) => (run = resolve));
  await page.route(
    (url) => url.pathname.endsWith(".js"),
    async (route) => {
      await scripts;
      await route.continue();
    },
  );
  await signedIn(page, who);
  await page.goto("/up-next", { waitUntil: "commit" });
  await expect
    .poll(() =>
      pickImage(page).evaluate((image: HTMLImageElement, wide) => [image.complete, image.naturalWidth, image.currentSrc.endsWith(wide)], WIDE),
    )
    .toEqual([true, 0, true]);
  expect(await heard(page)).toBe(false);
  run();
  await expect.poll(() => heard(page)).toBe(true);
  await posterStands(page, who.posterPath);
  return pictures;
}

test("a wide picture that fails before React is listening, or after, gives way to the poster", async ({
  page,
}) => {
  const who = await seedAccount("show", 1);
  await change(who.libraryEntryId, { backdropPath: WIDE });
  await page.setViewportSize({ width: 390, height: 844 });
  await failsBeforeReact(page, who);
  await page.unrouteAll({ behavior: "wait" });

  await page.route("**/api/where-to-watch/**", (route) => route.abort());
  const pictures = await standInPictures(page);
  pictures.failing.add(WIDE);
  const answer = pictures.hold(WIDE);
  await page.goto("about:blank");
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await expect.poll(() => heard(page)).toBe(true);
  await expect.poll(() => pictures.asked).toEqual([`/t/p/w780${WIDE}`]);
  expect(await pickImage(page).evaluate((image: HTMLImageElement) => image.complete)).toBe(false);
  answer();
  await posterStands(page, who.posterPath);
});

/** Firefox's `complete`: `true` for an `<img>` with no `src` or `srcset`, loaded or not. */
function completeAsFirefox() {
  const own = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "complete")!.get!;
  Object.defineProperty(HTMLImageElement.prototype, "complete", {
    get(this: HTMLImageElement) {
      return (!this.hasAttribute("src") && !this.hasAttribute("srcset")) || own.call(this);
    },
  });
}

test("a wide picture still on its way is not taken for a failed one", async ({ page }) => {
  const who = await seedAccount("show", 1);
  await change(who.libraryEntryId, { backdropPath: WIDE });
  await signedIn(page, who);
  const inside = () => pickImage(page).evaluate((image) => image.parentElement!.tagName);

  /* The window widened past `lg:` under it, and Firefox's answer while it loads. */
  for (const as of ["widened", "Firefox"]) {
    if (as === "Firefox") await page.addInitScript(completeAsFirefox);
    await page.goto("about:blank");
    await page.setViewportSize({ width: 390, height: 844 });
    const pictures = await standInPictures(page);
    const answer = pictures.hold(WIDE);
    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    /* Asked for by the card once it is React's, so the page has looked at its picture. */
    await expect(card(page).locator("[data-pick-service-words]")).toHaveText("Services did not load");
    if (as === "widened") {
      await page.setViewportSize({ width: 1360, height: 844 });
      await expect.poll(() => pictures.asked).toContain(`/t/p/w1280${WIDE}`);
    } else {
      expect(await pickImage(page).evaluate((image: HTMLImageElement) => [image.complete, image.naturalWidth])).toEqual([true, 0]);
    }
    expect(await inside(), as).toBe("PICTURE");
    answer();
    await expect(pickImage(page)).toHaveCSS("opacity", "1");
    expect(await inside(), as).toBe("PICTURE");
    expect(pictures.asked.filter((path) => path.endsWith(who.posterPath))).toEqual([]);
  }
});

/** The window crosses `lg:`, once and more, while the wide picture is on its way. */
async function crossesLg(page: Page, who: Account) {
  const drawn = () =>
    pickImage(page).evaluate((image: HTMLImageElement) => ({
      wide: image.parentElement!.tagName === "PICTURE",
      opacity: getComputedStyle(image).opacity,
      width: image.naturalWidth > 0,
    }));
  const crossTo = async (width: number) => {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    /* Two frames, for the page to be told and to have looked again. */
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  };
  const start = async () => {
    await page.goto("about:blank");
    await page.setViewportSize({ width: 390, height: 844 });
    return standInPictures(page);
  };
  const posterAsked = (asked: readonly string[]) =>
    asked.filter((path) => path.endsWith(who.posterPath)).length;

  for (const widths of [[1360], [1360, 390], [1360, 390, 1360]]) {
    for (const fails of [false, true]) {
      const at = `390 to ${widths.join(" to ")}, ${fails ? "fails" : "loads"}`;
      const pictures = await start();
      if (fails) pictures.failing.add(WIDE);
      const answer = pictures.hold(WIDE);
      await page.goto("/up-next", { waitUntil: "domcontentloaded" });
      await expect.poll(() => heard(page)).toBe(true);
      for (const width of widths) await crossTo(width);
      expect(await drawn(), at).toEqual({ wide: true, opacity: "0", width: false });
      expect(posterAsked(pictures.asked), at).toBe(0);
      answer();
      await expect.poll(drawn, at).toEqual({ wide: !fails, opacity: "1", width: true });
      expect(posterAsked(pictures.asked), at).toBe(fails ? 1 : 0);
    }
  }

  /* One that had loaded, whose other file fails. */
  const pictures = await start();
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });
  await expect.poll(drawn).toEqual({ wide: true, opacity: "1", width: true });
  await expect.poll(() => heard(page)).toBe(true);
  pictures.failing.add(WIDE);
  await crossTo(1360);
  await expect.poll(drawn, "loaded, then fails").toEqual({ wide: false, opacity: "1", width: true });
}

for (const complete of ["its own", "Firefox's"]) {
  test(`crossing lg: while the wide picture loads still tells slow from failed, with ${complete} complete`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const who = await seedAccount("show", 1);
    await change(who.libraryEntryId, { backdropPath: WIDE });
    await signedIn(page, who);
    if (complete === "Firefox's") await page.addInitScript(completeAsFirefox);
    await crossesLg(page, who);
  });
}

test("in WebKit, crossing lg: while the wide picture loads still tells slow from failed", async ({
  baseURL,
}) => {
  test.skip(
    !existsSync(webkit.executablePath()),
    "WebKit isn't installed here: `npx playwright install webkit` installs it.",
  );
  test.setTimeout(90_000);
  const who = await seedAccount("show", 1);
  await change(who.libraryEntryId, { backdropPath: WIDE });
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({ ...devices["Desktop Safari"], baseURL, storageState: who.state });
    const page = await context.newPage();
    await page.route("**/api/where-to-watch/**", (route) => route.abort());
    await crossesLg(page, who);
  } finally {
    await browser.close();
  }
});

for (const density of [1, 2] as const) {
  test(`at a density of ${density} the poster asked for is the smallest that is sharp, at every width`, async ({
    browser,
    baseURL,
  }) => {
    test.setTimeout(90_000);
    const who = await seedAccount("show", 1);
    const context = await browser.newContext({ baseURL, storageState: who.state, deviceScaleFactor: density });
    try {
      const page = await context.newPage();
      await page.route("**/api/where-to-watch/**", (route) => route.abort());
      const pictures = await standInPictures(page);
      for (const [width, size] of [
        [390, 500],
        [1024, 342],
        [1132, 500],
        [1199, 500],
        [1279, 500],
        [1280, 342],
        [1536, 342],
        [1800, 342],
      ] as const) {
        await page.goto("about:blank");
        pictures.asked.length = 0;
        /* Tall enough for the card's full height, which the poster's width comes from. */
        await page.setViewportSize({ width, height: 900 });
        await page.goto("/up-next");
        const at = await posterStands(page, who.posterPath);
        const needs = Math.max(at.width, (at.height * 2) / 3) * density;
        expect(
          pictures.asked.filter((path) => path.endsWith(who.posterPath) && !path.startsWith("/t/p/w92/")),
          `${width}, drawn ${needs / density} wide`,
        ).toEqual([`/t/p/w${density === 1 ? size : 780}${who.posterPath}`]);
        /* 780 is the widest there is. */
        expect([342, 500, 780].find((file) => file >= needs) ?? 780, `${width}`).toBe(
          density === 1 ? size : 780,
        );
      }
    } finally {
      await context.close();
    }
  });
}

test("in WebKit at three pixels to one, the poster asked for is the largest sized one", async ({
  baseURL,
}) => {
  test.skip(
    !existsSync(webkit.executablePath()),
    "WebKit isn't installed here: `npx playwright install webkit` installs it.",
  );
  const who = await seedAccount("show", 1);
  await change(who.libraryEntryId, { backdropPath: WIDE });
  const browser = await webkit.launch();
  try {
    const context = await browser.newContext({ ...devices["iPhone 13"], baseURL, storageState: who.state });
    const page = await context.newPage();
    await page.route("**/api/where-to-watch/**", (route) => route.abort());
    const pictures = await failsBeforeReact(page, who);
    expect(files(pictures.asked)).toEqual([`/t/p/w780${WIDE}`, `/t/p/w780${who.posterPath}`]);
  } finally {
    await browser.close();
  }
});

test("nothing on the card moves as a wide picture fails and the poster arrives", async ({ page }) => {
  const who = await seedAccount("show", 1);
  await change(who.libraryEntryId, { backdropPath: WIDE });
  const pictures = await standInPictures(page);
  pictures.failing.add(WIDE);
  await signedIn(page, who);

  for (const width of [390, 1360]) {
    await page.goto("about:blank");
    await page.setViewportSize({ width, height: 844 });
    const fail = pictures.hold(WIDE);
    const arrive = pictures.hold(who.posterPath);
    pictures.asked.length = 0;
    await page.goto("/up-next", { waitUntil: "domcontentloaded" });
    await expect.poll(() => heard(page)).toBe(true);
    await expect(card(page).locator("[data-pick-service-words]")).toHaveText("Services did not load");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const before = await boxes(page);

    fail();
    await expect.poll(() => files(pictures.asked).length).toBe(2);
    await expect(pickImage(page)).toHaveCSS("opacity", "0");
    expect(await boxes(page), `${width}, failed`).toEqual(before);
    arrive();
    await expect(pickImage(page)).toHaveCSS("opacity", "1");
    expect(await boxes(page), `${width}, arrived`).toEqual(before);
  }
});

test("Not tonight, a mark and a new time choice bring the next title's own picture", async ({
  page,
}) => {
  const session = await seedFixtureSession();
  const seed = async (name: string, days: number, episodes: number, mins: number, title: Partial<typeof schema.title.$inferInsert>) => {
    const seeded = await seedShowWithSeason(session.userId, {
      name,
      episodes,
      watched: [1],
      watchedAt: new Date(Date.now() - days * 24 * 60 * 60 * 1000),
    });
    await change(seeded.libraryEntryId, title, mins);
    return seeded;
  };
  /* In the order they are picked: one of each kind, side by side. */
  const slow = await seed("Slow wide", 1, 3, 45, { backdropPath: "/e2e-wide-slow.jpg" });
  const bare = await seed("No wide", 2, 2, 45, { backdropPath: null });
  const broken = await seed("Failing wide", 3, 3, 45, { backdropPath: "/e2e-wide-broken.jpg" });
  const short = await seed("Short wide", 4, 3, 25, { backdropPath: "/e2e-wide-short.jpg" });
  const nothing = await seed("Neither", 5, 3, 45, { backdropPath: null, posterPath: null });

  const pictures = await standInPictures(page);
  pictures.failing.add("/e2e-wide-broken.jpg");
  const late = pictures.hold("/e2e-wide-slow.jpg");
  await page.context().clearCookies();
  await page.context().addCookies(toStorageState(session).cookies as never);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/up-next", { waitUntil: "domcontentloaded" });

  const notTonight = card(page).getByRole("button", { name: "Not tonight" });
  const shows = async (name: string, file: string) => {
    await expect(card(page)).toContainText(name);
    await expect(pickImage(page)).toHaveCount(1);
    await expect(pickImage(page)).toHaveCSS("opacity", "1");
    expect((await drawnPicture(page)).file).toBe(file);
  };
  /** The files of a title's poster asked for at a card's size: a row asks for a small one. */
  const forCard = (posterPath: string) =>
    pictures.asked.filter((path) => path.endsWith(posterPath) && !path.startsWith("/t/p/w92/"));

  /* *Not tonight* while the first picture is still on its way. */
  await expect(card(page)).toContainText(slow.titleName);
  await expect.poll(() => heard(page)).toBe(true);
  await expect.poll(() => pictures.asked).toContain("/t/p/w780/e2e-wide-slow.jpg");
  await expect(pickImage(page)).toHaveCSS("opacity", "0");
  await notTonight.click();
  await shows(bare.titleName, bare.posterPath);
  late();
  await page.waitForLoadState("networkidle");
  await shows(bare.titleName, bare.posterPath);
  expect(forCard(slow.posterPath)).toEqual([]);

  /* A mark that finishes this one. */
  await card(page).getByRole("button", { name: /^Mark / }).click();
  await shows(broken.titleName, broken.posterPath);

  /* A new time choice, and back. */
  const choice = (name: string) =>
    page.getByRole("group", { name: "How long have you got?" }).getByRole("button", { name, exact: true });
  await choice("Half an hour").click();
  await shows(short.titleName, "/e2e-wide-short.jpg");
  expect(forCard(short.posterPath)).toEqual([]);
  await choice("Any length").click();
  await shows(broken.titleName, broken.posterPath);

  await notTonight.click();
  await shows(short.titleName, "/e2e-wide-short.jpg");
  await notTonight.click();
  await expect(card(page)).toContainText(nothing.titleName);
  await expect(pickImage(page)).toHaveCount(0);
  expect(forCard(short.posterPath)).toEqual([]);
});

/* ── Nothing moves ───────────────────────────────────────────────────────────────────── */

/** Every part of the card, in page coordinates, once nothing is still animating. */
async function boxes(page: Page) {
  return card(page).evaluate(async (section) => {
    await Promise.all(
      section
        .getAnimations({ subtree: true })
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    );
    const own = section.getBoundingClientRect();
    const of = (element: Element) => {
      const box = element.getBoundingClientRect();
      return [box.left - own.left, box.top - own.top, box.width, box.height].map(Math.round);
    };
    const find = (selector: string) => of(section.querySelector(selector)!);
    return {
      card: [own.left, own.top + window.scrollY, own.width, own.height].map(Math.round),
      label: find("[data-tonight-text] > p"),
      name: find("h2"),
      episode: find("h2 + div"),
      line: find("[data-pick-line]"),
      bar: find("[role='img']"),
      row: find("[data-pick-actions]"),
    };
  });
}

const isAction = (route: Route) =>
  route.request().method() === "POST" && route.request().headers()["next-action"] !== undefined;

for (const [width, height] of [
  [390, 740],
  [1360, 900],
] as const) {
  test(`nothing on the card moves when a mark is held, ends or is lost, ${width}`, async ({
    page,
  }) => {
    const who = account("show", 1);
    const held: Route[] = [];
    await page.route("**/*", (route) => {
      if (!isAction(route)) return route.fallback();
      held.push(route);
    });
    await page.setViewportSize({ width, height });
    await page.clock.install();
    await open(page, who);
    await page.waitForLoadState("networkidle");
    await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1_000);
    await page.clock.runFor(2_000);

    const before = await boxes(page);
    expect(before.row[3]).toBe(48);
    const mark = card(page).getByRole("button", { name: /^Mark / });
    const tick = card(page).locator("[data-held-tick]");

    /* Held, with its save still on the way. */
    await mark.click();
    await expect(tick).toHaveCount(1);
    await expect(card(page)).toContainText("54 min · 4 of 10");
    await expect.poll(() => held.length).toBe(1);
    expect(await boxes(page)).toEqual(before);

    /* The save is lost: the card goes back to the episode it was on. */
    await held.shift()!.abort();
    await expect(tick).toHaveCount(0);
    await expect(card(page)).toContainText("54 min · 3 of 10");
    const alert = page.getByRole("alert").filter({ hasText: who.name });
    await expect(alert).toBeVisible();
    await page.clock.runFor(2_000);
    /* On a phone the message lies over the button. */
    await alert.getByRole("button", { name: "Dismiss" }).click();
    await page.clock.runFor(2_000);
    await expect(alert).toHaveCount(0);
    await expect(mark).toBeEnabled();
    expect(await boxes(page)).toEqual(before);

    /* And the hold ending, with the save answered by nobody yet: the next episode. */
    await mark.click();
    await expect(tick).toHaveCount(1);
    await expect.poll(() => held.length).toBe(1);
    await page.clock.runFor(2_000);
    await expect(tick).toHaveCount(0);
    await expect(card(page)).toContainText("S1 E5");
    expect(await boxes(page)).toEqual(before);
    /* Never answered to the server: the account keeps its three watches for the next test. */
    await held.shift()!.abort();
  });
}
