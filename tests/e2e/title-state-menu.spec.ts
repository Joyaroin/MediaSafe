import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page, type Request, type Route } from "@playwright/test";

import { signIn } from "./support/ended-session";
import { test } from "./support/fake-title";
import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason, type SeededTitle } from "./support/fixture-library";

const titlePath = (title: SeededTitle) => `/titles/${title.libraryEntryId}`;
const content = (page: Page) => page.getByRole("main");
const stateButton = (page: Page) =>
  content(page).getByRole("button").and(content(page).locator('[aria-haspopup="menu"]'));
const menu = (page: Page) => content(page).getByRole("menu");
const undo = (page: Page) => page.locator("[data-undo-bar]").getByRole("button", { name: "Undo" });
const failure = (page: Page) => page.getByRole("alert").filter({ hasText: "That did not save" })
  .and(page.locator('[role="alert"]:not([data-leaving])'));
const action = (request: Request) =>
  request.method() === "POST" && request.headers()["next-action"] !== undefined;

async function holdNextAction(page: Page) {
  let receive!: (route: Route) => void;
  const requested = new Promise<Route>((resolve) => { receive = resolve; });
  let release!: () => void;
  const answered = new Promise<void>((resolve) => { release = resolve; });
  let captured = false;
  async function hold(route: Route) {
    if (captured || !action(route.request())) return route.fallback();
    captured = true;
    receive(route);
    await answered;
  }
  await page.route("**/*", hold);

  return async (request: Request) => {
    const route = await requested;
    expect(route.request()).toBe(request);
    async function finish(answer: () => Promise<void>) {
      try {
        await answer();
      } finally {
        release();
      }
    }
    return {
      request,
      continue: () => finish(() => route.continue()),
      abort: () => finish(() => route.abort("failed")),
      fetch: () => route.fetch(),
    };
  };
}

type HeldAction = Awaited<ReturnType<typeof pressHeld>>;

async function pressHeld(page: Page, target: Locator, title: SeededTitle) {
  const held = await holdNextAction(page);
  const requested = page.waitForRequest(action);
  await target.click();
  const request = await requested;
  const payload = request.postDataJSON() as Array<string | { libraryEntryId: string }>;
  expect(typeof payload[0] === "string" ? payload[0] : payload[0].libraryEntryId).toBe(title.libraryEntryId);
  return held(request);
}

async function allow(page: Page, route: HeldAction) {
  const response = page.waitForResponse((one) => one.request() === route.request);
  await route.continue();
  expect((await response).ok()).toBe(true);
}

async function hitArea(target: Locator) {
  await expect(target).toBeVisible();
  await target.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    if (!hit || !node.contains(hit)) throw new Error(`Cannot press ${node.textContent} at its centre`);
  });
  const box = (await target.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  return box;
}

test("the eight states and every menu item fit and take a press at each width", async ({ page, tmdb }) => {
  test.setTimeout(180_000);
  const userId = await signIn(page);
  const show = ({ watched = [1], ...options }: Partial<Parameters<typeof seedShowWithSeason>[1]> = {}) =>
    seedShowWithSeason(userId, { episodes: 3, watched, name: "Severance", tmdbId: tmdb().tmdbId, ...options });
  const film = (options = {}) => seedFilm(userId, { tmdbId: tmdb().tmdbId, ...options });
  const titles = [
    { name: "Watching", title: await show(), items: ["Stop watching"] },
    { name: "Waiting for new episodes", title: await show({ watched: [1, 2, 3] }), items: ["Stop watching"] },
    { name: "Not started", title: await show({ watched: [] }), items: [] },
    { name: "Finished", title: await show({ watched: [1, 2, 3], inProduction: false }), items: [] },
    { name: "Dropped", title: await show({ abandoned: true }), items: ["Pick it up again"] },
    { name: "Dropped", title: await film({ abandoned: true }), items: [] },
    { name: "Watched", title: await film({ watched: true }), items: ["Mark as not watched"] },
    { name: "To watch", title: await film(), items: [] },
  ];
  const sheet = process.env.TITLE_STATE_SHEET;
  if (sheet) {
    mkdirSync(sheet, { recursive: true, mode: 0o700 });
    writeFileSync(path.join(sheet, "titles.json"), JSON.stringify(titles));
    await page.context().storageState({ path: path.join(__dirname, ".auth", "title-state-menu-session.json") });
  }

  for (const width of [320, 390, 1024, 1280, 1360]) {
    await page.setViewportSize({ width, height: 844 });
    for (const [index, { title, name, items }] of titles.entries()) {
      await page.goto(titlePath(title), { waitUntil: "domcontentloaded" });
      await expect(stateButton(page)).toHaveText(name);
      await expect(menu(page)).toBeHidden();
      const sizedPicture = sheet && (width === 390 || width === 1360);
      if (sizedPicture) {
        await page.screenshot({ path: path.join(sheet, `${index}-${width}-closed.png`), animations: "disabled" });
      }

      await stateButton(page).click();
      await expect(stateButton(page)).toHaveAttribute("aria-expanded", "true");
      await hitArea(stateButton(page));
      const remove = menu(page).getByRole("menuitem", { name: `Remove ${title.titleName} from your library` });
      await expect(menu(page).getByRole("menuitem")).toHaveCount(items.length + 1);
      for (const label of items) await hitArea(menu(page).getByRole("menuitem", { name: label }));
      await hitArea(remove);
      const box = (await menu(page).boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
      const note = menu(page).getByText("Watching it again clears this.", { exact: true });
      if (name === "Dropped") await expect(note).toBeVisible();
      else await expect(note).toHaveCount(0);
      if (sizedPicture) {
        await page.screenshot({ path: path.join(sheet, `${index}-${width}-open.png`), animations: "disabled" });
      }

      await page.keyboard.press("Escape");
      await expect(menu(page)).toBeHidden();
      await expect(stateButton(page)).toBeFocused();
    }
  }
});

test("keyboard, outside press and larger type keep the menu usable", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const title = await seedShowWithSeason(userId, { episodes: 3, watched: [1], tmdbId: tmdb().tmdbId });
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(titlePath(title));
  await page.addStyleTag({ content: ":root { font-size: 200% }" });
  await stateButton(page).press("ArrowDown");
  const stop = menu(page).getByRole("menuitem", { name: "Stop watching" });
  const remove = menu(page).getByRole("menuitem", { name: /Remove/ });
  await expect(stop).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(remove).toBeFocused();
  await hitArea(stop);
  await hitArea(remove);
  const { x, width } = (await menu(page).boundingBox())!;
  expect(x).toBeGreaterThanOrEqual(0);
  expect(x + width).toBeLessThanOrEqual(320);
  await page.keyboard.press("Escape");
  await expect(stateButton(page)).toBeFocused();

  await page.setViewportSize({ width: 1360, height: 900 });
  await stateButton(page).click();
  const outside = content(page).getByRole("button", { name: /^Season 1\s*, 1 of 3 watched$/ });
  await expect(outside).toBeVisible();
  await outside.click();
  await expect(menu(page)).toBeHidden();
  await expect(outside).toBeFocused();

  await page.setViewportSize({ width: 320, height: 844 });
  await page.addStyleTag({ content: ":root { font-size: 75% }" });
  await stateButton(page).click();
  await hitArea(stateButton(page));
  await hitArea(stop);
  await hitArea(remove);
});

for (const { press, width } of [{ press: "tap", width: 390 }, { press: "click", width: 1360 }] as const) {
  test.describe(`by ${press} at ${width}`, () => {
    test.use({ hasTouch: press === "tap", viewport: { width, height: 844 } });

    test("a second press on the state closes its menu, and a third opens it", async ({ page, tmdb }) => {
      const userId = await signIn(page);
      const show = await seedShowWithSeason(userId, { episodes: 3, watched: [1], tmdbId: tmdb().tmdbId });
      await page.goto(titlePath(show));
      const stop = menu(page).getByRole("menuitem", { name: "Stop watching" });
      for (let round = 0; round < 2; round++) {
        await stateButton(page)[press]();
        await expect(stop).toBeFocused();
        await stateButton(page)[press]();
        await expect(stateButton(page)).toBeFocused();
        await expect(menu(page)).toBeHidden();
        await expect(stateButton(page)).toHaveAttribute("aria-expanded", "false");
      }
    });
  });
}

test("a press on the state before the page's scripts have loaded opens nothing", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 3, watched: [1], tmdbId: tmdb().tmdbId });
  await page.setViewportSize({ width: 390, height: 844 });
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const scripts: Route[] = [];
  let holding = true;
  await page.route("**/_next/static/**/*.js", (route) => {
    if (holding) scripts.push(route);
    else return route.continue();
  });
  await page.goto(titlePath(show), { waitUntil: "commit" });
  await stateButton(page).click();
  await expect(menu(page)).toBeHidden();
  expect(scripts.length).toBeGreaterThan(0);

  holding = false;
  await Promise.all(scripts.splice(0).map((route) => route.continue()));
  await expect(stateButton(page)).toHaveAttribute("popovertarget");
  await stateButton(page).click();
  await expect(menu(page).getByRole("menuitem", { name: "Stop watching" })).toBeFocused();
  // React would report a first drawing that differs from the server's.
  expect(errors).toEqual([]);
});

test("with a large font the state's word is whole and nothing in its button passes the edge", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const show = (options: Partial<Parameters<typeof seedShowWithSeason>[1]>) =>
    seedShowWithSeason(userId, { episodes: 3, watched: [1], tmdbId: tmdb().tmdbId, ...options });
  const titles = [
    ["Dropped", await show({ abandoned: true })],
    ["Watching", await show({})],
    ["Waiting for new episodes", await show({ watched: [1, 2, 3] })],
  ] as const;
  const devtools = await page.context().newCDPSession(page);
  await devtools.send("Page.enable");
  const faults: string[] = [];
  for (const font of [24, 32]) {
    // The browser's own setting, as in `type.spec.ts`.
    await devtools.send("Page.setFontSizes", { fontSizes: { standard: font, fixed: font } });
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [word, title] of titles) {
        await page.goto(titlePath(title));
        await expect(stateButton(page)).toHaveText(word);
        const drawn = await stateButton(page).evaluate((button) => {
          const range = document.createRange();
          const text = document.createTreeWalker(button, NodeFilter.SHOW_TEXT).nextNode() as Text;
          const split = [...text.data.matchAll(/\S+/g)].filter(({ 0: one, index }) => {
            range.setStart(text, index);
            range.setEnd(text, index + one.length);
            return range.getClientRects().length > 1;
          });
          const rights = [button, ...button.querySelectorAll("*")].map((one) => one.getBoundingClientRect().right);
          return {
            font: getComputedStyle(document.documentElement).fontSize,
            split: split.map(([one]) => one),
            past: Math.ceil(Math.max(...rights) - document.documentElement.clientWidth),
          };
        });
        expect(drawn.font).toBe(`${font}px`);
        const where = `${word}, ${font}px at ${width}`;
        if (drawn.split.length > 0) faults.push(`${where}: split ${drawn.split}`);
        if (drawn.past > 0) faults.push(`${where}: ${drawn.past}px past the edge`);
      }
    }
  }
  expect(faults).toEqual([]);
});

test("a state that changes under the open menu closes it and takes the focus", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, {
    episodes: 3, watched: [1, 2], inProduction: false, tmdbId: tmdb().tmdbId,
  });
  await page.goto(titlePath(show));
  const mark = content(page).getByRole("region", { name: "Episodes" })
    .getByRole("button", { name: /^Mark Season 1, Episode 3/ });
  const pending = await pressHeld(page, mark, show);
  await stateButton(page).press("ArrowDown");
  await expect(menu(page).getByRole("menuitem", { name: "Stop watching" })).toBeFocused();
  await allow(page, pending);
  await expect(stateButton(page)).toHaveText("Finished");
  await expect(stateButton(page)).toBeFocused();
  await expect(menu(page)).toBeHidden();

  await stateButton(page).press("ArrowDown");
  await expect(menu(page).getByRole("menuitem")).toHaveCount(1);
  await expect(menu(page).getByRole("menuitem", { name: /Remove/ })).toBeFocused();
});

test("Stop waits for its answer while a new tick is pressed, then the menu uses the landed state", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 2, watched: [1], tmdbId: tmdb().tmdbId });
  await page.goto(titlePath(show));
  await stateButton(page).click();
  const stop = await pressHeld(page, menu(page).getByRole("menuitem", { name: "Stop watching" }), show);
  await expect(stateButton(page)).toHaveText("Dropped");
  await expect(stateButton(page)).toBeFocused();
  await stateButton(page).click();
  const pickup = menu(page).getByRole("menuitem", { name: "Pick it up again" });
  await expect(pickup).toHaveAttribute("aria-disabled", "true");
  await pickup.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");

  const mark = content(page).getByRole("region", { name: "Episodes" }).getByRole("button", {
    name: /^Mark Season 1, Episode 2/,
  });
  const sent = page.waitForRequest((request) => action(request) && request.postData()!.includes('"episodeId"'));
  await mark.click();
  await expect(mark).toBeHidden();
  await stop.abort();
  expect((await sent).postData()).toContain(show.libraryEntryId);
  await expect(failure(page)).toBeVisible();
  await expect(stateButton(page)).toHaveText("Waiting for new episodes");

  await stateButton(page).click();
  await expect(menu(page).getByRole("menuitem", { name: "Stop watching" })).toBeEnabled();
  await expect(pickup).toHaveCount(0);
  await page.keyboard.press("Escape");
  await failure(page).getByRole("button", { name: "Try again" }).click();
  await expect(failure(page)).toBeHidden();
  await expect(stateButton(page)).toHaveText("Dropped");
  await page.reload();
  await expect(stateButton(page)).toHaveText("Dropped");
});

test("saved film unwatch changes the state only after the answer and returns focus", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const film = await seedFilm(userId, { watched: true, tmdbId: tmdb().tmdbId });
  await page.goto(titlePath(film));
  await stateButton(page).click();
  const request = await pressHeld(page, menu(page).getByRole("menuitem", { name: "Mark as not watched" }), film);
  await expect(stateButton(page)).toHaveText("Watched");
  await expect(stateButton(page)).toBeFocused();
  await allow(page, request);
  await expect(stateButton(page)).toHaveText("To watch");
  await expect(stateButton(page)).toBeFocused();
});

test("a film reopened during a save cannot record the same press twice", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const film = await seedFilm(userId, { tmdbId: tmdb().tmdbId });
  const open = page.getByRole("button", { name: new RegExp(film.titleName) });
  const mark = content(page).getByRole("button", { name: `Mark ${film.titleName} watched` });
  await page.goto("/library?view=film");
  await open.click();
  await expect(stateButton(page)).toHaveText("To watch");
  const pending = await pressHeld(page, mark, film);
  await page.goBack();
  await expect(page).toHaveURL(/\/library/);
  await open.click();
  await expect(mark).toBeDisabled();
  await stateButton(page).click();
  await expect(menu(page).getByRole("menuitem")).toHaveCount(1);
  await allow(page, pending);
  await expect(stateButton(page)).toHaveText("Watched");
  await expect(menu(page)).toBeHidden();
  await expect(stateButton(page)).toBeFocused();
  await stateButton(page).click();
  await expect(menu(page).getByRole("menuitem", { name: "Mark as not watched" })).toBeEnabled();
  await menu(page).getByRole("menuitem", { name: /Remove/ }).click();
  await expect(page).toHaveURL(`${titlePath(film)}/remove`);
  const watches = content(page).getByRole("term").filter({ hasText: "Watches" });
  await expect(watches.locator("..").getByRole("definition")).toHaveText("1");
});

test("a lost Stop response reconciles the committed state and keeps the failure toast", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const show = await seedShowWithSeason(userId, { episodes: 2, watched: [1], tmdbId: tmdb().tmdbId });
  await page.goto(titlePath(show));
  await stateButton(page).click();
  const pending = await pressHeld(page, menu(page).getByRole("menuitem", { name: "Stop watching" }), show);
  await expect(stateButton(page)).toHaveText("Dropped");
  expect((await pending.fetch()).ok()).toBe(true);
  await pending.abort();
  await expect(failure(page)).toBeVisible();
  await expect(stateButton(page)).toHaveText("Dropped");
  await page.reload();
  await expect(stateButton(page)).toHaveText("Dropped");
});

test("the remove page offers Stop watching only where the title menu does", async ({ page, tmdb }) => {
  const userId = await signIn(page);
  const film = await seedFilm(userId, { watched: true, tmdbId: tmdb().tmdbId });
  const show = (watched: number[]) =>
    seedShowWithSeason(userId, { episodes: 2, watched, tmdbId: tmdb().tmdbId });
  for (const [title, advice] of [[film, false], [await show([]), false], [await show([1]), true]] as const) {
    await page.goto(titlePath(title));
    await stateButton(page).click();
    await menu(page).getByRole("menuitem", { name: /Remove/ }).click();
    await expect(page).toHaveURL(`${titlePath(title)}/remove`);
    await expect(content(page).getByRole("heading", { name: "Confirm" })).toBeVisible();
    const section = content(page).getByRole("region", { name: "If you only want to stop watching it" });
    if (advice) await expect(section).toContainText("Press the show’s state on its page and choose Stop watching.");
    else await expect(section).toHaveCount(0);
  }
});

function drawFrom(seed: number) {
  let next = seed;
  return (count: number) => {
    next = (Math.imul(next, 1664525) + 1013904223) >>> 0;
    return Math.floor((next / 2 ** 32) * count);
  };
}

for (const seed of [713, 714, 715, 716, 717]) {
  test(`seed ${seed}: outstanding state presses agree with a page just loaded`, async ({ page, tmdb }) => {
    test.setTimeout(180_000);
    console.log(`Random press seed: ${seed}`);
    const draw = drawFrom(seed);
    const userId = await signIn(page);
    const peer = await page.context().newPage();
    const fresh = await page.context().newPage();
    const seeded = await Promise.all([page, peer].map(async (tab, index) => {
      const title = await seedShowWithSeason(userId, {
        name: `Random show ${index + 1}`, episodes: 12, watched: [1], tmdbId: tmdb().tmdbId,
      });
      // Keep expiry independent of the machine's speed, as in gestures.spec.ts.
      await tab.addInitScript(() => {
        const set = window.setTimeout.bind(window);
        window.setTimeout = ((run: TimerHandler, delay?: number, ...args: unknown[]) =>
          set(run, delay === 6000 ? 2 ** 30 : delay, ...args)) as typeof window.setTimeout;
      });
      await tab.goto(titlePath(title));
      return { tab, title };
    }));

    for (let step = 0; step < 7; step++) {
      const requests = [];
      for (const [index, { tab, title }] of seeded.entries()) {
        const word = await stateButton(tab).innerText();
        const tick = content(tab).getByRole("region", { name: "Episodes" })
          .getByRole("button", { name: /^Mark Season/ }).first();
        const available = [
          ...(word === "Dropped" ? ["Pick it up again"] : []),
          ...(word === "Watching" || word === "Waiting for new episodes" ? ["Stop watching"] : []),
          ...(await tick.isVisible() ? ["mark"] : []),
          ...(await undo(tab).isVisible() ? ["undo"] : []),
        ];
        // Start with enough acknowledged presses to cover all four interactions on every seed.
        const planned = [["Stop watching", "mark"], ["Pick it up again", "undo"]][step]?.[index];
        const press = planned ?? available[draw(available.length)];
        expect(available).toContain(press);
        if (press !== "mark" && press !== "undo") await stateButton(tab).click();
        const target = press === "mark" ? tick : press === "undo" ? undo(tab) :
          menu(tab).getByRole("menuitem", { name: press });
        const route = await pressHeld(tab, target, title);
        requests.push({ tab, title, route, press, lose: step === 2 ? index === 0 : step > 2 && draw(4) === 0 });
      }

      expect(requests).toHaveLength(2);
      const first = step === 0 ? 1 : draw(2);
      for (const { tab, title, route, press, lose } of [requests[first], requests[1 - first]]) {
        console.log(`${title.titleName}: ${press}${lose ? " (lost)" : ""}`);
        if (lose) {
          const rejected = tab.waitForEvent("requestfailed", (request) => request === route.request);
          await route.abort();
          await rejected;
          // Every one of these was dismissed below, so each lost press raises its own again.
          await expect(failure(tab)).not.toHaveCount(0);
          await stateButton(tab).click();
          await expect(menu(tab).getByRole("menuitem", { name: /Remove/ })).toBeEnabled();
          await tab.keyboard.press("Escape");
          await expect(menu(tab)).toBeHidden();
          while (await failure(tab).count()) {
            const toast = failure(tab).first();
            const count = await failure(tab).count();
            await toast.getByRole("button", { name: "Dismiss" }).press("Enter");
            await expect(failure(tab)).toHaveCount(count - 1);
          }
        } else {
          await allow(tab, route);
        }
        await fresh.goto(titlePath(title));
        await expect(stateButton(tab)).toHaveText(await stateButton(fresh).innerText());
      }
    }
  });
}
