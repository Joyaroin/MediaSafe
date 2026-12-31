import { PresenceContext } from "motion/react";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { UpNextEpisodeRow } from "@/app/(signed-in)/up-next/up-next-episode-row";
import type { TonightShow } from "@/db/access";

/**
 * A row that is closing, as a time choice (#771) or *Not tonight* (#772) closes it, and where
 * to watch (#773). `AnimatePresence` keeps the row drawn while it fades, so the row itself has
 * to say that it no longer asks.
 *
 * There is no browser here, so the row is drawn as a browser first draws it, by two of React's
 * hooks: a store is read as it stands, and effects are kept for the test to run.
 */
const effects: (() => unknown)[] = [];
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: (run: () => unknown) => void effects.push(run),
  useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
}));

const asked: string[] = [];
beforeEach(() => {
  effects.length = 0;
  asked.length = 0;
  vi.stubGlobal("fetch", async (path: string) => {
    asked.push(path);
    return { status: 200, json: async () => ({ services: [{ name: "Netflix", logoPath: "/n.jpg" }], rentOrBuy: false }) };
  });
});

/** With an empty queue, so the row has no hold or tick of its own. */
const show = (tmdbId: number): TonightShow => ({
  kind: "show",
  libraryEntryId: `entry-${tmdbId}`,
  titleId: `title-${tmdbId}`,
  tmdbId,
  titleName: "Severance",
  releaseYear: 2022,
  posterPath: null,
  posterColour: null,
  backdropPath: null,
  episodeId: "episode-4",
  episodeName: null,
  seasonNo: 2,
  episodeNo: 4,
  airDate: "2025-01-01",
  runtimeMins: 54,
  stillPath: null,
  inProduction: true,
  seasonWatched: 3,
  seasonReleased: 10,
  queue: { episodes: [], more: true },
});

/** The row drawn once, with its effects run. What comes back leaves the screen. */
async function draw(tmdbId: number, isPresent: boolean) {
  effects.length = 0;
  const presence = { id: "row", isPresent, initial: false as const, register: () => () => {} };
  const markup = renderToStaticMarkup(
    createElement(PresenceContext.Provider, { value: presence },
      createElement(UpNextEpisodeRow, { entry: show(tmdbId), service: true }) as ReactNode),
  );
  const offs = effects.splice(0).map((run) => run());
  await new Promise((done) => setImmediate(done));
  return {
    markup,
    leave() {
      for (const off of offs) if (typeof off === "function") off();
    },
  };
}

describe("a Keep watching row", () => {
  it("asks where to watch while it stands, and not once it is closing", async () => {
    (await draw(1, false)).leave();
    expect(asked).toEqual([]);

    (await draw(1, true)).leave();
    expect(asked).toEqual(["/api/where-to-watch/show/1"]);
  });

  it("keeps the logo it has while it closes", async () => {
    (await draw(2, true)).leave();

    const closing = await draw(2, false);
    expect(closing.markup).toContain('data-closing=""');
    expect(closing.markup).toContain("/n.jpg");
    expect(closing.markup).toContain("on Netflix");
    closing.leave();
  });
});
