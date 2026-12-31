import { createHash } from "node:crypto";

import {
  expect as baseExpect,
  test,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { eq } from "drizzle-orm";

import * as schema from "@/db/schema";

import { signIn, withDb } from "./support/ended-session";

/**
 * Issue #848: a message on Settings belongs to the setting it changes, so an old one's
 * *Try again* never undoes a newer change. The rule itself, over random orders, is
 * `tests/newest-change.test.ts`; this is the four controls doing it.
 *
 * Every save is held at the browser until the test lets it go or loses it. A link is a
 * secret: only its digest is ever compared.
 */

/** A wide limit, to stop a hang: nothing here is timed. */
const expect = baseExpect.configure({ timeout: 20_000 });
test.setTimeout(120_000);

const row = (userId: string) =>
  withDb(async (db) => (await db.select().from(schema.user).where(eq(schema.user.id, userId)))[0]!);

const mark = (text: string | null | undefined) =>
  createHash("sha256").update(text ?? "").digest("hex").slice(0, 12);

/** The messages for lost saves. One taken away is not counted, though it may still be in the
 *  page: with no `transitionend`, it stays. */
const messages = (page: Page) =>
  page
    .getByRole("region", { name: "Failed saves" })
    .getByRole("alert")
    .and(page.locator(":not([data-leaving])"));
const tryAgain = (page: Page) => messages(page).getByRole("button", { name: "Try again" });

/* Visible only, here and below: while the page streams, React can hold a hidden second copy. */
const nameField = (page: Page) => page.getByLabel("Display name").filter({ visible: true });
const save = (page: Page) => page.getByRole("button", { name: /^(Save|Saving)$/ });
const shellName = (page: Page, name: string) =>
  page.locator("aside").getByText(name, { exact: true }).filter({ visible: true });
const zoneShown = (page: Page, zone: string) =>
  page.locator("p[data-numeric]").filter({ hasText: zone, visible: true });
const zoneList = (page: Page) => page.getByLabel("Choose a timezone from the full list");
const deviceZone = (page: Page) =>
  page.getByRole("button", { name: /^(Use this device's timezone|Saving)$/ });
const toggle = (page: Page) =>
  page.getByRole("switch", { name: /Sharing is/ }).filter({ visible: true });
const lastWatchedLink = (page: Page) =>
  page.getByTestId("last-watched-url").filter({ visible: true });
const calendarLink = (page: Page) =>
  page.getByTestId("calendar-feed-url").filter({ visible: true });
const makeCalendar = (page: Page) => page.getByRole("button", { name: "Make a calendar link" });
const newLink = (page: Page, control: Locator) =>
  page
    .locator("div")
    .filter({ has: control })
    .last()
    .getByRole("button", { name: /^(Make a new link|Making a new link)$/ });
const newLastWatched = (page: Page) => newLink(page, lastWatchedLink(page));
const newCalendar = (page: Page) => newLink(page, calendarLink(page));

const linkMark = async (link: Locator) => mark(await link.textContent());

/** A press before React has taken an element over is lost. */
const ready = (locator: Locator) =>
  expect
    .poll(() =>
      locator.evaluate((element) =>
        Object.keys(element).some((key) => key.startsWith("__reactProps")),
      ),
    )
    .toBe(true);

/**
 * Every save from here on, held: both of `authClient`'s and every Server Action posted from
 * Settings. `next` waits for the one after the last it gave.
 */
async function holdSaves(page: Page) {
  const held: Route[] = [];
  let given = 0;
  await page.route(
    (url) => url.pathname === "/api/auth/update-user" || url.pathname === "/settings",
    (route) => {
      const request = route.request();
      const action = new URL(request.url()).pathname === "/settings";
      if (request.method() !== "POST" || (action && !request.headers()["next-action"])) {
        return route.fallback();
      }
      held.push(route);
    },
  );
  return {
    sent: () => held.length,
    async next(): Promise<Route> {
      await expect.poll(() => held.length).toBeGreaterThan(given);
      return held[given++]!;
    },
  };
}

/** Lets a held save through, and waits until the server has answered it. */
async function land(route: Route) {
  const response = await route.fetch();
  expect(response.ok()).toBe(true);
  await route.fulfill({ response });
}

const lose = (route: Route) => route.abort("failed");

async function onSettings(page: Page): Promise<string> {
  const userId = await signIn(page);
  await page.goto("/settings");
  await ready(nameField(page));
  // The app's own document from here on: the module lives no longer than it does.
  await page.evaluate(() => Object.assign(window, { sameDocument: true }));
  return userId;
}

/** To You and back by the app's own links, so Settings' controls are made afresh. */
async function leaveAndBack(page: Page) {
  await page.locator('a[href="/you"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/you$/);
  await expect(nameField(page)).toHaveCount(0);
  await page.locator('a[href="/settings"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/settings$/);
  await ready(nameField(page));
  expect(await page.evaluate(() => "sameDocument" in window)).toBe(true);
}

/** Loses the press's save and waits for its message. */
async function lost(page: Page, saves: Awaited<ReturnType<typeof holdSaves>>, press: () => Promise<unknown>) {
  const before = await messages(page).count();
  await press();
  await lose(await saves.next());
  await expect(messages(page)).toHaveCount(before + 1);
}

/** A setting with a value the reader types or picks. */
interface Value {
  readonly name: string;
  set(page: Page, value: "older" | "newer"): Promise<unknown>;
  readonly older: string;
  readonly newer: string;
  saved(userId: string): Promise<string>;
  shows(page: Page, value: string): Promise<unknown>;
  busy(page: Page): Locator;
}

const NAME: Value = {
  name: "Display name",
  older: "Older",
  newer: "Newer",
  async set(page, value) {
    await nameField(page).fill(value === "older" ? this.older : this.newer);
    await save(page).click();
  },
  saved: async (userId) => (await row(userId)).name,
  async shows(page, value) {
    await expect(nameField(page)).toHaveValue(value);
    await expect(shellName(page, value)).toBeVisible();
  },
  busy: (page) => page.getByRole("button", { name: "Saving", exact: true }),
};

const ZONE: Value = {
  name: "Timezone",
  older: "Africa/Cairo",
  newer: "Europe/London",
  async set(page, value) {
    await page.getByRole("button", { name: "Choose from the full list" }).click();
    await zoneList(page).selectOption(value === "older" ? this.older : this.newer);
  },
  saved: async (userId) => (await row(userId)).timezone,
  async shows(page, value) {
    await expect(zoneShown(page, value)).toBeVisible();
  },
  busy: (page) => page.getByRole("button", { name: "Saving", exact: true }),
};

for (const setting of [NAME, ZONE]) {
  test.describe(setting.name, () => {
    test("a newer save that lands takes an earlier visit's message away", async ({ page }) => {
      const userId = await onSettings(page);
      const saves = await holdSaves(page);

      await lost(page, saves, () => setting.set(page, "older"));
      await leaveAndBack(page);
      await expect(messages(page)).toHaveCount(1);
      await setting.set(page, "newer");
      await land(await saves.next());

      await expect(messages(page)).toHaveCount(0);
      await setting.shows(page, setting.newer);
      expect(await setting.saved(userId)).toBe(setting.newer);
    });

    test("a newer save that fails too leaves one message, which sends the newer value", async ({
      page,
    }) => {
      const userId = await onSettings(page);
      const before = await setting.saved(userId);
      const saves = await holdSaves(page);

      await lost(page, saves, () => setting.set(page, "older"));
      await leaveAndBack(page);
      await setting.set(page, "newer");
      await lose(await saves.next());
      await expect(setting.busy(page)).toHaveCount(0);
      await expect(messages(page)).toHaveCount(1);
      await setting.shows(page, before);

      await tryAgain(page).click();
      const retry = await saves.next();
      // The control on screen is this visit's, not the one that raised the message.
      await expect(setting.busy(page)).toBeVisible();
      await land(retry);

      await expect(messages(page)).toHaveCount(0);
      await setting.shows(page, setting.newer);
      expect(await setting.saved(userId)).toBe(setting.newer);
    });
  });
}

test("Display name: the older save answered late leaves the field and the shell saying the newer name", async ({
  page,
}) => {
  const userId = await onSettings(page);
  const saves = await holdSaves(page);

  await NAME.set(page, "older");
  const first = await saves.next();
  // The server takes it now; the browser hears of it later.
  const answer = await first.fetch();
  expect((await row(userId)).name).toBe("Older");
  await leaveAndBack(page);
  await NAME.set(page, "newer");
  await land(await saves.next());
  await NAME.shows(page, "Newer");

  const heard = page.waitForEvent("requestfinished", (request) => request === first.request());
  await first.fulfill({ response: answer });
  await heard;
  // A trip through the app after the answer: what it had published would still show.
  await leaveAndBack(page);

  await NAME.shows(page, "Newer");
  await expect(messages(page)).toHaveCount(0);
  expect((await row(userId)).name).toBe("Newer");
});

test("an earlier visit's unanswered save doesn't stop a new press, and its loss says nothing", async ({
  page,
}) => {
  const userId = await onSettings(page);
  const saves = await holdSaves(page);

  await NAME.set(page, "older");
  const first = await saves.next();
  await leaveAndBack(page);
  await NAME.set(page, "newer");
  const second = await saves.next();

  const failed = page.waitForEvent("requestfailed", (request) => request === first.request());
  await lose(first);
  await failed;
  await land(second);

  await NAME.shows(page, "Newer");
  await expect(messages(page)).toHaveCount(0);
  expect((await row(userId)).name).toBe("Newer");
});

for (const fate of ["landed", "lost"] as const) {
  test(`Display name: an earlier visit's save, ${fate}, leaves what is being typed`, async ({ page }) => {
    const userId = await onSettings(page);
    const saves = await holdSaves(page);
    const start = (await row(userId)).name;

    await NAME.set(page, "older");
    const first = await saves.next();
    await leaveAndBack(page);
    await nameField(page).fill("Half typed");
    if (fate === "landed") {
      await land(first);
      await expect(shellName(page, "Older")).toBeVisible();
    } else {
      await lose(first);
      await expect(messages(page)).toHaveCount(1);
    }
    await expect(nameField(page)).toHaveValue("Half typed");
    await expect(save(page)).toBeEnabled();

    // Sent and lost, it is no longer being typed: the saved name comes back.
    await save(page).click();
    await lose(await saves.next());
    await expect(messages(page)).toHaveCount(1);
    await NAME.shows(page, fate === "landed" ? "Older" : start);
  });
}

/** What the reader has typed by the time the answer comes, and types on from. */
const TYPED: Record<string, (field: Locator, saved: string) => Promise<string>> = {
  "the saved name and a space": async (field, saved) => {
    await field.fill(`${saved} `);
    return `${saved} `;
  },
  "text taken back to the saved name": async (field, saved) => {
    await field.fill(`${saved}b`);
    await field.press("Backspace");
    return saved;
  },
  "an emptied field": async (field) => {
    await field.fill("");
    return "";
  },
};

for (const fate of ["landed", "lost"] as const) {
  for (const [what, type] of Object.entries(TYPED)) {
    test(`Display name: an earlier visit's save, ${fate}, leaves ${what}, to be typed on from`, async ({
      page,
    }) => {
      const userId = await onSettings(page);
      const saves = await holdSaves(page);
      const start = (await row(userId)).name;

      await NAME.set(page, "older");
      const first = await saves.next();
      await leaveAndBack(page);
      const typed = await type(nameField(page), start);
      await expect(nameField(page)).toHaveValue(typed);
      if (fate === "landed") {
        await land(first);
        await expect(shellName(page, "Older")).toBeVisible();
      } else {
        await lose(first);
        await expect(messages(page)).toHaveCount(1);
      }
      await expect(nameField(page)).toHaveValue(typed);

      await page.keyboard.type("Lee");
      await expect(nameField(page)).toHaveValue(`${typed}Lee`);
      await expect(save(page)).toBeEnabled();
    });
  }
}

test("Display name: two earlier visits' saves, lost then landed, leave the saved name typed again", async ({
  page,
}) => {
  const userId = await onSettings(page);
  const saves = await holdSaves(page);
  const start = (await row(userId)).name;

  await NAME.set(page, "older");
  const first = await saves.next();
  await leaveAndBack(page);
  await NAME.set(page, "newer");
  const second = await saves.next();
  await leaveAndBack(page);
  await nameField(page).fill(`${start}b`);
  await nameField(page).press("Backspace");
  await lose(second);
  await expect(messages(page)).toHaveCount(1);
  await land(first);
  await expect(shellName(page, "Older")).toBeVisible();

  await page.keyboard.type("Lee");
  await expect(nameField(page)).toHaveValue(`${start}Lee`);
  await expect(save(page)).toBeEnabled();
});

test("Try again sends nothing while a newer save is on its way", async ({ page }) => {
  const userId = await onSettings(page);
  const saves = await holdSaves(page);

  await lost(page, saves, () => NAME.set(page, "older"));
  await NAME.set(page, "newer");
  const newer = await saves.next();
  await tryAgain(page).click();
  await land(newer);

  await expect(messages(page)).toHaveCount(0);
  await NAME.shows(page, "Newer");
  // A retry sent at the press would have been held here before the answer above.
  expect(saves.sent()).toBe(2);
  expect((await row(userId)).name).toBe("Newer");
});

test.describe("Timezone, the saved zone chosen again", () => {
  test.use({ timezoneId: "Europe/London" });

  test("sends nothing and takes the message away", async ({ page }) => {
    const userId = await signIn(page);
    await withDb((db) =>
      db.update(schema.user).set({ timezone: "Europe/London" }).where(eq(schema.user.id, userId)),
    );
    await page.goto("/settings");
    await ready(nameField(page));
    const saves = await holdSaves(page);

    await lost(page, saves, () => ZONE.set(page, "older"));
    await deviceZone(page).click();

    await expect(messages(page)).toHaveCount(0);
    await ZONE.shows(page, "Europe/London");
    expect(saves.sent()).toBe(1);
  });
});

const sharing = (userId: string) => async () => (await row(userId)).sharesLastWatched;

for (const lostPress of ["on", "off"] as const) {
  test(`Last watched: a newer switch ${lostPress} takes away the message of the one that was lost`, async ({
    page,
  }) => {
    const userId = await onSettings(page);
    const saves = await holdSaves(page);
    if (lostPress === "off") {
      await toggle(page).click();
      await land(await saves.next());
      await expect(toggle(page)).toHaveAttribute("aria-checked", "true");
    }

    await lost(page, saves, () => toggle(page).click());
    await leaveAndBack(page);
    await toggle(page).click();
    await land(await saves.next());

    await expect(toggle(page)).toHaveAttribute("aria-checked", String(lostPress === "on"));
    await expect(messages(page)).toHaveCount(0);
    expect(await sharing(userId)()).toBe(lostPress === "on");
  });
}

test("Last watched: Try again from an earlier visit shows its link on the control that is there", async ({
  page,
}) => {
  const userId = await onSettings(page);
  const saves = await holdSaves(page);

  await lost(page, saves, () => toggle(page).click());
  await leaveAndBack(page);
  await expect(toggle(page)).toHaveAttribute("aria-checked", "false");
  await tryAgain(page).click();
  const retry = await saves.next();
  await expect(toggle(page)).toHaveAttribute("aria-disabled", "true");
  await land(retry);

  await expect(toggle(page)).toHaveAttribute("aria-checked", "true");
  await expect(lastWatchedLink(page)).toBeVisible();
  await expect(messages(page)).toHaveCount(0);
  expect(await sharing(userId)()).toBe(true);
});

test("Last watched: an older off answered after a newer new link still switches it off", async ({
  page,
}) => {
  const userId = await onSettings(page);
  const saves = await holdSaves(page);
  await toggle(page).click();
  await land(await saves.next());
  await expect(lastWatchedLink(page)).toBeVisible();

  await toggle(page).click();
  const off = await saves.next();
  await leaveAndBack(page);
  // The server has not had the off, so this page still shows sharing on.
  await expect(lastWatchedLink(page)).toBeVisible();
  const older = await linkMark(lastWatchedLink(page));
  await newLastWatched(page).click();
  const renew = await saves.next();
  const offAnswer = await off.fetch();
  await land(renew);
  await expect.poll(() => linkMark(lastWatchedLink(page))).not.toBe(older);

  await off.fulfill({ response: offAnswer });

  await expect(toggle(page)).toHaveAttribute("aria-checked", "false");
  await expect(lastWatchedLink(page)).toHaveCount(0);
  expect(await sharing(userId)()).toBe(false);
});

interface Link {
  readonly name: string;
  /** With a link standing, ready for a new one. */
  make(page: Page, saves: Awaited<ReturnType<typeof holdSaves>>): Promise<void>;
  renew: (page: Page) => Locator;
  shown: (page: Page) => Locator;
}

const LINKS: readonly Link[] = [
  {
    name: "Last watched",
    async make(page, saves) {
      await toggle(page).click();
      await land(await saves.next());
    },
    renew: newLastWatched,
    shown: lastWatchedLink,
  },
  {
    name: "Calendar",
    async make(page, saves) {
      await makeCalendar(page).click();
      await land(await saves.next());
    },
    renew: newCalendar,
    shown: calendarLink,
  },
];

for (const link of LINKS) {
  test(`${link.name}: a newer link that lands takes the lost one's message away`, async ({ page }) => {
    await onSettings(page);
    const saves = await holdSaves(page);
    await link.make(page, saves);

    await lost(page, saves, () => link.renew(page).click());
    await leaveAndBack(page);
    await expect(link.shown(page)).toBeVisible();
    const before = await linkMark(link.shown(page));
    await link.renew(page).click();
    await land(await saves.next());

    await expect(messages(page)).toHaveCount(0);
    await expect.poll(() => linkMark(link.shown(page))).not.toBe(before);
  });

  test(`${link.name}: a new link answered late never replaces a newer one`, async ({ page }) => {
    await onSettings(page);
    const saves = await holdSaves(page);
    await link.make(page, saves);

    await link.renew(page).click();
    const first = await saves.next();
    const firstAnswer = await first.fetch();
    await leaveAndBack(page);
    await expect(link.shown(page)).toBeVisible();
    const older = await linkMark(link.shown(page));
    await link.renew(page).click();
    await land(await saves.next());
    await expect.poll(() => linkMark(link.shown(page))).not.toBe(older);
    const newer = await linkMark(link.shown(page));

    const heard = page.waitForEvent("requestfinished", (request) => request === first.request());
    await first.fulfill({ response: firstAnswer });
    await heard;
    // A whole save after the late answer, so that answer has been dealt with by the time
    // this one shows.
    await NAME.set(page, "newer");
    await land(await saves.next());
    await NAME.shows(page, "Newer");

    await expect(messages(page)).toHaveCount(0);
    expect(await linkMark(link.shown(page))).toBe(newer);
  });
}

/** The clipboard, which takes a link once the test says so, and keeps none. */
const holdClipboard = (page: Page) =>
  page.evaluate(() => {
    const clipboard = {
      writeText: () => new Promise<void>((resolve) => Object.assign(window, { takeLink: resolve })),
    };
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
  });
const takeLink = (page: Page) =>
  page.evaluate(() => (window as unknown as { takeLink: () => void }).takeLink());

for (const link of LINKS) {
  for (const copied of ["before", "after"] as const) {
    test(`${link.name}: a link copied ${copied} an earlier visit's new one lands is not said to be the new one`, async ({
      page,
    }) => {
      await onSettings(page);
      const saves = await holdSaves(page);
      await link.make(page, saves);
      await link.renew(page).click();
      const first = await saves.next();
      await leaveAndBack(page);
      await expect(link.shown(page)).toBeVisible();
      const older = await linkMark(link.shown(page));

      const row = page.locator("div").filter({ has: link.shown(page) }).last();
      const copy = row.getByRole("button", { name: /^(Copy link|Copied)$/ });
      await holdClipboard(page);
      await copy.click();
      if (copied === "before") {
        await takeLink(page);
        await expect(copy).toHaveText("Copied");
      }
      await land(first);
      await expect.poll(() => linkMark(link.shown(page))).not.toBe(older);
      if (copied === "after") {
        await takeLink(page);
        // Two frames, for a *Copied* to be drawn in.
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        );
      }
      await expect(copy).toHaveText("Copy link");

      // The new one, copied, is.
      await copy.click();
      await takeLink(page);
      await expect(copy).toHaveText("Copied");
    });
  }
}

test("Calendar: Try again from an earlier visit shows the first link on the control that is there", async ({
  page,
}) => {
  await onSettings(page);
  const saves = await holdSaves(page);

  await lost(page, saves, () => makeCalendar(page).click());
  await leaveAndBack(page);
  await tryAgain(page).click();
  const retry = await saves.next();
  await expect(page.getByRole("button", { name: "Making a link" })).toBeVisible();
  await land(retry);

  await expect(calendarLink(page)).toBeVisible();
  await expect(messages(page)).toHaveCount(0);
});
