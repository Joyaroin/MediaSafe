/**
 * What the specs about moving between tabs share: the bars' links, what a screen at rest
 * looks like, holding every request for a tab, and the app's own loading screen
 * (`app/(signed-in)/tab-screen.tsx`).
 */
import { expect, type Page, type Route } from "@playwright/test";

export const HEADINGS = {
  "/up-next": "Tonight",
  "/coming-up": "Coming up",
  "/search": "Search",
  "/library": "Library",
  "/you": "Playwright Fixture",
} as const;
export type Tab = keyof typeof HEADINGS;
export const TABS = Object.keys(HEADINGS) as Tab[];

export const bar = (page: Page) => page.getByRole("navigation", { name: "Primary" });
export const tab = (page: Page, href: Tab) => bar(page).locator(`a[href="${href}"]`);
export const heading = (page: Page, href: Tab) =>
  page.getByRole("heading", { level: 1, name: HEADINGS[href], exact: true });
export const reading = (page: Page) => page.getByRole("status").filter({ hasText: /^Reading/ });
export const address = (href: Tab) => new RegExp(`${href}$`);

export async function selected(page: Page, href: Tab) {
  await expect(bar(page).locator('[aria-current="page"]')).toHaveCount(1);
  await expect(tab(page, href)).toHaveAttribute("aria-current", "page");
  await expect(bar(page).locator("a:has(.text-accent)")).toHaveCount(1);
  await expect(tab(page, href).locator(".text-accent")).toBeVisible();
}

export async function atRest(page: Page, href: Tab) {
  await expect(page).toHaveURL(address(href));
  await expect(heading(page, href)).toBeVisible();
  await expect(reading(page)).toHaveCount(0);
  await changeOver(page);
  await selected(page, href);
}

export async function changeOver(page: Page) {
  await page.waitForFunction(() => {
    const screen = document as {
      activeViewTransition?: ViewTransition | null;
      __reactViewTransition?: ViewTransition | null;
    };
    return screen.activeViewTransition == null && screen.__reactViewTransition == null;
  });
}

/** The loading screen the app draws itself. */
export const ownLoading = (page: Page) => page.locator("[data-own-loading]");

/** It is up, for this tab, and it is the one *Reading* there is. */
export async function expectOwnLoading(page: Page, href: Tab) {
  await expect(ownLoading(page)).toHaveCount(1);
  await expect(ownLoading(page).locator(`[data-tab-loading="${href}"]`)).toHaveCount(1);
  await expect(reading(page)).toHaveCount(1);
  await expect(reading(page)).toHaveCSS("opacity", "1");
}

/** No loading screen of the app's is left, and nothing of the screen is `inert` or hidden. */
export async function expectNothingLeft(page: Page) {
  await expect(ownLoading(page)).toHaveCount(0);
  await expect(page.locator("[inert]")).toHaveCount(0);
  expect(
    await page.getByRole("main").evaluate((main) => {
      for (let at: Element | null = main; at; at = at.parentElement) {
        if (getComputedStyle(at).visibility !== "visible") return at.className;
      }
      return null;
    }),
  ).toBeNull();
}

/**
 * Holds every request the app makes for a tab, the fetches ahead included, until the test lets
 * that tab's go. A tab held from before the app opens has no copy, and the server has sent
 * nothing of it, its loading screen included.
 */
export async function holdTabs(page: Page) {
  type Ending = "dropped" | 500 | undefined;
  type Go = ((ending?: Ending) => void) & { tree?: boolean };
  const waiting = new Map<string, Go[]>();
  const through = new Set<string>();
  const ended = new Map<string, Ending>();
  const treesThrough = new Set<string>();

  await page.route(
    (url) => TABS.includes(url.pathname as Tab),
    async (route: Route) => {
      const request = route.request();
      if (request.headers().rsc !== "1") return route.fallback();
      const href = new URL(request.url()).pathname;
      // A route's tree, asked for alone: it reads nothing of the account's.
      const tree = request.headers()["next-router-segment-prefetch"] !== undefined;
      let ending = ended.get(href);
      if (ending === undefined && !through.has(href) && !(tree && treesThrough.has(href))) {
        ending = await new Promise<Ending>((resolve) => {
          const go: Go = (with_) => resolve(with_);
          go.tree = tree;
          waiting.set(href, [...(waiting.get(href) ?? []), go]);
        });
      }
      // The page may have given the request up while it waited.
      if (ending === "dropped") await route.abort().catch(() => {});
      else if (ending === 500) await route.fulfill({ status: 500, body: "" }).catch(() => {});
      else await route.fallback().catch(() => {});
    },
  );

  const end = (href: string, ending?: Ending) => {
    for (const go of waiting.get(href)?.splice(0) ?? []) go(ending);
  };

  return {
    /** How many requests for the tab are waiting. */
    held: (href: Tab) => waiting.get(href)?.length ?? 0,
    /** Lets the tab's requests go, and every later one. */
    release(href: Tab) {
      ended.delete(href);
      through.add(href);
      end(href);
    },
    /**
     * Lets the tab's route-tree requests through, and the oldest of the others alone. After
     * `forget` and a press that is the press's own (a fetch ahead follows it), so a read the
     * server is to hold or fail is the one the screen waits for.
     */
    async releaseOwn(href: Tab) {
      treesThrough.add(href);
      const queue = () => waiting.get(href) ?? [];
      for (const go of queue().filter((each) => each.tree)) go();
      waiting.set(href, queue().filter((each) => !each.tree));
      await expect.poll(() => queue().length).toBeGreaterThan(0);
      queue().shift()!();
    },
    /** Ends the tab's requests with no answer, or with a server's error, later ones too. */
    drop(href: Tab, ending: NonNullable<Ending> = "dropped") {
      ended.set(href, ending);
      end(href, ending);
    },
    /** Holds every tab's requests from here. */
    hold() {
      ended.clear();
      through.clear();
      treesThrough.clear();
    },
  };
}

/**
 * Keeps every tab but this one from being fetched ahead, so that nothing another screen brings
 * with it is asked for. The requests are refused rather than left waiting, or the page would
 * never go `networkidle`.
 */
export async function fetchNoOtherTab(page: Page, own: Tab) {
  const requests = await holdTabs(page);
  for (const href of TABS) {
    if (href === own) requests.release(href);
    else requests.drop(href);
  }
}

/**
 * Six minutes on, so that no tab has a copy, with the page's clock stopped and every request
 * held from here. Those still waiting get no answer first, so that none of them is taken for the
 * next press's. No screen may be waiting for one of them: it would load the page again.
 */
export async function forget(page: Page, requests: Awaited<ReturnType<typeof holdTabs>>) {
  await page.clock.resume();
  for (const href of TABS) requests.drop(href);
  requests.hold();
  await page.clock.fastForward("06:00");
  await stopClock(page);
}

/** Stops the page's clock a moment from now, its own now. */
export async function stopClock(page: Page) {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 500);
}
