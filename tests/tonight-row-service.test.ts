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
 * hooks: a store is read as it stands, and effects are kept for the test to run, again only
 * when their dependencies change.
 */
interface Effect {
  readonly run: () => unknown;
  readonly deps?: readonly unknown[];
}
const effects: Effect[] = [];
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useEffect: (run: () => unknown, deps?: readonly unknown[]) => void effects.push({ run, deps }),
  useSyncExternalStore: (_: unknown, read: () => unknown) => read(),
}));

const asked: string[] = [];
/** While `holding`, a request waits in `waiting` for the test to answer it. */
let holding = false;
const waiting: { readonly signal: AbortSignal; readonly answer: () => void }[] = [];
beforeEach(() => {
  effects.length = 0;
  asked.length = 0;
  holding = false;
  waiting.length = 0;
  vi.stubGlobal("fetch", (path: string, { signal }: { signal: AbortSignal }) => {
    asked.push(path);
    const response = { status: 200, json: async () => ({ services: [{ name: "Netflix", logoPath: "/n.jpg" }], rentOrBuy: false }) };
    if (!holding) return Promise.resolve(response);
    return new Promise((done) => waiting.push({ signal, answer: () => done(response) }));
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

const turn = () => new Promise((done) => setImmediate(done));

/** One row on the screen, which can be drawn again. */
function row(tmdbId: number) {
  const ran: (Effect & { readonly off: unknown })[] = [];
  const clean = (effect: { readonly off: unknown } | undefined) => {
    if (typeof effect?.off === "function") effect.off();
  };
  return {
    async draw(isPresent: boolean) {
      effects.length = 0;
      const presence = { id: "row", isPresent, initial: false as const, register: () => () => {} };
      const markup = renderToStaticMarkup(
        createElement(PresenceContext.Provider, { value: presence },
          createElement(UpNextEpisodeRow, { entry: show(tmdbId), service: true }) as ReactNode),
      );
      effects.splice(0).forEach((effect, at) => {
        const last = ran[at];
        const same = effect.deps !== undefined && last?.deps !== undefined &&
          effect.deps.every((dep, i) => Object.is(dep, last.deps![i]));
        if (same) return;
        clean(last);
        ran[at] = { ...effect, off: effect.run() };
      });
      await turn();
      return markup;
    },
    leave() {
      for (const effect of ran.splice(0)) clean(effect);
    },
  };
}

/** The row drawn once. What comes back leaves the screen. */
async function draw(tmdbId: number, isPresent: boolean) {
  const one = row(tmdbId);
  return { markup: await one.draw(isPresent), leave: one.leave };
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

  it("is never asked about if it starts to close while it waits its turn", async () => {
    holding = true;
    const path = (tmdbId: number) => `/api/where-to-watch/show/${tmdbId}`;
    /* Four requests are out, so the fifth row and the sixth wait. */
    const rows = [11, 12, 13, 14, 15, 16].map(row);
    for (const one of rows) await one.draw(true);
    expect(asked).toEqual([11, 12, 13, 14].map(path));

    /* The first, already asked about, and the fifth start to close, and stay drawn. */
    await rows[0].draw(false);
    await rows[4].draw(false);
    expect(waiting[0].signal.aborted).toBe(false);
    for (const request of waiting.slice(0, 4)) request.answer();
    await turn();

    expect(asked).toEqual([11, 12, 13, 14, 16].map(path));
    expect(await rows[0].draw(false)).toContain("on Netflix");
    waiting[4].answer();
    await turn();
    for (const one of rows) one.leave();
  });
});
