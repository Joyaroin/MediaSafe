import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page } from "@playwright/test";

import { test } from "./support/fake-title";
import { seedFilm } from "./support/fixture-film";
import { seedShowWithSeason } from "./support/fixture-library";
import { seedFixtureSession } from "./support/fixture-session";
import { toStorageState } from "./support/storage-state";

/**
 * Issue #718 — the server's stand-in for TMDB holds back and fails a title page's reads, for
 * a film and for a show, so that later specs can. What is on the page, never where.
 */

/** Only stops a hang. */
const WAIT = { timeout: 30_000 };

const AUTH = path.join(__dirname, ".auth", "tmdb-stand-in.json");
let userId: string;

test.use({ storageState: AUTH });
// Room for a `WAIT` inside a test, which the default limit is no longer than.
test.describe.configure({ timeout: 90_000 });

test.beforeAll(async () => {
  mkdirSync(path.dirname(AUTH), { recursive: true });
  const session = await seedFixtureSession();
  userId = session.userId;
  writeFileSync(AUTH, JSON.stringify(toStorageState(session), null, 2));
});

/** The library's page for a made-up title. */
async function inLibrary(kind: "film" | "show", tmdbId: number): Promise<string> {
  const seeded =
    kind === "film"
      ? await seedFilm(userId, { tmdbId })
      : await seedShowWithSeason(userId, { episodes: 2, watched: [1], tmdbId });
  return `/titles/${seeded.libraryEntryId}`;
}

const cast = (page: Page) => page.getByRole("list", { name: "Cast" });
const netflix = (page: Page) => page.getByRole("listitem").filter({ hasText: "Netflix" });
const waiting = (page: Page, section: string) =>
  page.getByRole("status").filter({ hasText: section });
const again = (page: Page) => page.getByRole("button", { name: "Try again" });

/** A press before React has the button is lost. */
const ready = (button: Locator) =>
  expect
    .poll(
      () => button.evaluate((el) => Object.keys(el).some((key) => key.startsWith("__reactProps"))),
      WAIT,
    )
    .toBe(true);

for (const kind of ["film", "show"] as const) {
  // In `main`: while the page streams, React holds a second, hidden copy outside it.
  const synopsis = (page: Page) =>
    page.getByRole("main").getByText(`A ${kind} the fixture made up.`);

  test(`${kind}: each held read arrives when it is let go, and only that one`, async ({
    page,
    tmdb,
  }) => {
    const title = tmdb({ details: "held", credits: "held", providers: "held" });
    // Not the load event: a page with a held read never finishes loading.
    await page.goto(await inLibrary(kind, title.tmdbId), { waitUntil: "commit" });
    for (const section of ["Synopsis", "Cast & crew", "Where to watch"]) {
      await expect(waiting(page, section)).toBeVisible(WAIT);
    }

    await title.release("providers");
    await expect(netflix(page)).toBeVisible(WAIT);
    await expect(waiting(page, "Cast & crew")).toBeVisible();
    await expect(waiting(page, "Synopsis")).toBeVisible();

    await title.release("credits");
    await expect(cast(page)).toBeVisible(WAIT);
    await expect(waiting(page, "Synopsis")).toBeVisible();
    await expect(synopsis(page)).toHaveCount(0);

    await title.release("details");
    await expect(synopsis(page)).toBeVisible(WAIT);
    await expect(waiting(page, "Synopsis")).toHaveCount(0);
    await expect(again(page)).toHaveCount(0);
  });

  test(`${kind}: a read that fails once is there after Try again`, async ({ page, tmdb }) => {
    const title = tmdb({ details: "fails once" });
    await page.goto(await inLibrary(kind, title.tmdbId));
    await expect(cast(page)).toBeVisible(WAIT);
    await expect(netflix(page)).toBeVisible(WAIT);
    await expect(synopsis(page)).toHaveCount(0);
    await ready(again(page));
    expect(title.asked("details")).toBe(1);

    await again(page).click();
    await expect(synopsis(page)).toBeVisible(WAIT);
    await expect(again(page)).toHaveCount(0);
    expect(title.asked("details")).toBe(2);
  });

  test(`${kind}: a read that fails every time still fails after Try again and a reload`, async ({
    page,
    tmdb,
  }) => {
    const title = tmdb({ credits: "fails" });
    await page.goto(await inLibrary(kind, title.tmdbId));
    await expect(synopsis(page)).toBeVisible(WAIT);
    await ready(again(page));
    expect(title.asked("credits")).toBe(1);

    await again(page).click();
    await expect.poll(() => title.asked("credits"), WAIT).toBe(2);
    await expect(waiting(page, "Cast & crew")).toHaveCount(0, WAIT);
    await expect(again(page)).toBeVisible();
    await expect(cast(page)).toHaveCount(0);

    await page.reload();
    await expect(again(page)).toBeVisible(WAIT);
    await expect(cast(page)).toHaveCount(0);
    expect(title.asked("credits")).toBe(3);
  });

  test(`${kind}: a read that is never answered ends as failed, at the app's own limit`, async ({
    page,
    tmdb,
  }) => {
    const title = tmdb({ providers: "never" });
    await page.goto(await inLibrary(kind, title.tmdbId), { waitUntil: "commit" });
    await expect(waiting(page, "Where to watch")).toBeVisible(WAIT);
    await expect(synopsis(page)).toBeVisible(WAIT);
    await expect(cast(page)).toBeVisible(WAIT);

    await expect(again(page)).toBeVisible(WAIT);
    await expect(waiting(page, "Where to watch")).toHaveCount(0);
    await expect(netflix(page)).toHaveCount(0);
    expect(title.asked("providers")).toBe(1);
  });

  test(`${kind}: one that is in no library has a page of its own`, async ({ page, tmdb }) => {
    const title = tmdb();
    await page.goto(`/catalogue/${kind}/${title.tmdbId}`);

    await expect(
      page.getByRole("heading", { level: 1, name: `Stand-in ${kind} ${title.tmdbId}` }),
    ).toBeVisible(WAIT);
    await expect(synopsis(page)).toBeVisible(WAIT);
    await expect(cast(page)).toBeVisible(WAIT);
    await expect(netflix(page)).toBeVisible(WAIT);
  });
}
