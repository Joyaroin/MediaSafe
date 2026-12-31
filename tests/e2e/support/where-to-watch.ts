/**
 * Where to watch at the browser (#773): a test answers, holds back or fails each request
 * `GET /api/where-to-watch/<film|show>/<tmdbId>` as the page makes it, so none reaches TMDB.
 */
import type { Page, Route } from "@playwright/test";

import type { TitleWhereToWatch } from "@/app/api/where-to-watch/[kind]/[tmdbId]/route";

export const NETFLIX: TitleWhereToWatch = {
  services: [{ name: "Netflix", logoPath: "/e2e-netflix.jpg" }],
  rentOrBuy: false,
};
export const RENT_ONLY: TitleWhereToWatch = { services: [], rentOrBuy: true };
export const NOWHERE: TitleWhereToWatch = { services: [], rentOrBuy: false };

/**
 * What becomes of one request: the route's answer, an error status, no answer at all
 * (`"lost"`), a 200 that isn't the route's (`"a page"`), or nothing until the test says
 * (`"held"`).
 */
export type Fate = TitleWhereToWatch | 401 | 404 | 500 | "lost" | "a page" | "held";

async function send(route: Route, fate: Exclude<Fate, "held">): Promise<void> {
  if (fate === "lost") return route.abort();
  if (fate === "a page") return route.fulfill({ contentType: "text/html", body: "<p>Sign in</p>" });
  if (typeof fate === "number") return route.fulfill({ status: fate });
  return route.fulfill({ json: fate });
}

export async function standInForWhereToWatch(page: Page, fateOf: (title: string) => Fate) {
  /** Every request made, by `kind/tmdbId`, in order. */
  const asked: string[] = [];
  const held = new Map<string, Route>();
  let most = 0;
  const open = () => held.size;

  await page.route("**/api/where-to-watch/**", async (route) => {
    const title = new URL(route.request().url()).pathname.replace("/api/where-to-watch/", "");
    asked.push(title);
    const fate = fateOf(title);
    if (fate !== "held") return send(route, fate);
    held.set(title, route);
    most = Math.max(most, held.size);
  });

  return {
    asked,
    open,
    /** The most ever held at one time. */
    most: () => most,
    /** Lets one held request end. */
    async end(title: string, fate: Exclude<Fate, "held">): Promise<void> {
      const route = held.get(title);
      if (route === undefined) throw new Error(`${title} is not held: ${[...held.keys()]}`);
      held.delete(title);
      await send(route, fate);
    },
    held: () => [...held.keys()],
    /** A held request, for a test that answers it its own way. */
    take(title: string): Route {
      const route = held.get(title);
      if (route === undefined) throw new Error(`${title} is not held: ${[...held.keys()]}`);
      held.delete(title);
      return route;
    },
  };
}

/** Netflix with a logo that doesn't load (`standInForPictures`), and with none. */
export const BROKEN_LOGO: TitleWhereToWatch = {
  services: [{ name: "Netflix", logoPath: "/e2e-404-netflix.jpg" }],
  rentOrBuy: false,
};
export const NO_LOGO: TitleWhereToWatch = {
  services: [{ name: "Netflix", logoPath: null }],
  rentOrBuy: false,
};

/** Every TMDB picture, answered here: a square with the file's first letter after `e2e-`, or a
 *  404 for a file named for one. */
export async function standInForPictures(page: Page): Promise<void> {
  await page.route("https://image.tmdb.org/**", (route) => {
    const file = new URL(route.request().url()).pathname.split("/").at(-1)!;
    if (file.startsWith("e2e-404")) return route.fulfill({ status: 404 });
    const letter = (file.replace(/^e2e-(fixture-)?/, "")[0] ?? "?").toUpperCase();
    return route.fulfill({
      contentType: "image/svg+xml",
      body: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 92 92"><rect width="92" height="92" fill="#b3261e"/><text x="46" y="66" font-family="sans-serif" font-size="56" font-weight="700" text-anchor="middle" fill="#fff">${letter}</text></svg>`,
    });
  });
}
