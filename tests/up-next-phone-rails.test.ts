import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * The phone's two rails — issue #250, replacing `tests/phone-groups-scroll.test.ts`, whose
 * five vertical groups this ticket deleted.
 *
 * Everything here is a property that would fail **silently** rather than on sight, which is
 * the line drawn around what earns a test:
 *
 *  1. **The next-episodes rail is all three orderings, in one sequence.** This is the
 *     ticket's own named failure and the reason it asks for Opus: get the concatenation
 *     wrong and *the rail still renders, still holds episodes, and quietly leaves the cold
 *     shows out*. `oldFriends` is *watching, everything not in ongoing* — 187 of the 199
 *     watching titles on the committed library — so a rail built from `ongoing` alone looks
 *     entirely correct to anybody who is not counting.
 *  2. **The tracks snap to the page gutter.** `snap-x snap-mandatory` on the track and
 *     `snap-start` on the card are two halves of one rule, and either alone silently does
 *     nothing. So is `scroll-pl-[22px]` against the track's own `px-[22px]`: drop it and
 *     the first card of every rail parks under the page gutter, which is exactly what the
 *     acceptance criterion forbids.
 *  3. **The five deleted surfaces are really gone**, rather than merely unlinked.
 *  4. **Empty and failed stay separate.** The surface that says *nothing queued for
 *     tonight* must never be reachable from a read that threw — this is the screen
 *     `AGENTS.md`'s rule was written about.
 *
 * ── Why this reads source rather than rendering ───────────────────────────────────────
 *
 * `tests/phone-groups-scroll.test.ts`'s reason, unchanged and now broader: the episode card
 * is a client component over `useSyncExternalStore`, and `up-next/page.tsx` reaches
 * `db/access.ts`, which the `server-only` package makes throw on import outside Next's own
 * RSC bundler. Nothing on this surface renders in this harness. Reading the source is what
 * is left, and it is the same device `tests/remove-from-library-control.test.ts` uses for
 * facts about a surface rather than about a render.
 *
 * The behaviour that is *not* source-read is in `tests/up-next-card-mark.test.ts` (the
 * mark, the advance, the reversal and the arrived-empty rule, against a real store) and
 * `tests/up-next-episode-card-line.test.ts` (the two surviving strings, #250 narrowed by
 * #321), both of which drive real functions. This file covers only what is genuinely
 * structural.
 */

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..");

function sourceAt(relativePath: string): string {
  return readFileSync(path.join(REPOSITORY_ROOT, relativePath), "utf8");
}

const UP_NEXT = "app/(signed-in)/up-next";
const PAGE = `${UP_NEXT}/page.tsx`;
const SURFACE = `${UP_NEXT}/up-next-rails.tsx`;
/** Charcoal, issue #400: the rail's concatenation and featured pick moved here, and the
 *  list it fed is `tonight-list.tsx`. */
const EPISODE_RAIL = `${UP_NEXT}/tonight-surface.tsx`;
const LIST = `${UP_NEXT}/tonight-list.tsx`;
const FEATURED = `${UP_NEXT}/tonight-featured.tsx`;
const FILM_RAIL = `${UP_NEXT}/film-row.tsx`;
const NOTHING = `${UP_NEXT}/up-next-nothing.tsx`;
/** The Up next row. */
const TILE = `${UP_NEXT}/up-next-episode-row.tsx`;

/**
 * A file with its comments taken out — `tests/episode-modal.test.ts`'s device, for its
 * reason. Every file here argues for itself at length, and #274's assertions are mostly
 * about a destination appearing **nowhere**; against the raw text those become assertions
 * about the prose, which is prose this codebase always has.
 */
const codeOf = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");


/**
 * **Issue #320 — the Up next row draws the title's poster, and the episode's own still is
 * retired from it.** `up-next-episode-row.tsx` cannot be rendered under Vitest — it reaches
 * `@/db/access`'s `isPendingEntry`, which pulls in the `server-only`-guarded module
 * `up-next-phone-rails.test.ts`'s own docblock names — so this is a rendered-markup
 * property read the way this whole suite reads them: off the source, the same device
 * `tests/nav-transitions.test.ts` and `tests/up-next-reorder.test.ts` already use for this
 * exact file.
 *
 * Both row kinds are asserted: `RowFrame` (the markable and non-markable episode row) and
 * `UpNextPendingRow`, which shares the same box and the same reason a taller still-shaped
 * hole would be wrong for it too — a pending row becomes an episode row the moment the
 * mirror lands, and the two must already agree on the frame's shape.
 */
describe("the Up next row draws a poster and not a still", () => {
  const code = codeOf(sourceAt(TILE));

  it("draws through Poster, on both row kinds", () => {
    expect(code.match(/<Poster\b/g)).toHaveLength(2);
  });

  it("imports no still component and reads no still path", () => {
    expect(code).not.toMatch(/\bEpisodeStill\b/);
    expect(code).not.toMatch(/\bstillPath\b/);
  });

  it("draws the poster's own 2/3 box, not the still's 16/9 one", () => {
    expect(code).not.toMatch(/\bstill-radius\b/);
    // The row's own former constants — the still's width and its class string — renamed to
    // `ROW_POSTER_WIDTH`/`POSTER` rather than left beside the new box under a stale name.
    expect(code).not.toMatch(/\bSTILL\b/);
    expect(code).not.toMatch(/\bROW_STILL_WIDTH\b/);
    // The row's poster box (`up-next-card-styles.ts`), shared with the film rows: the
    // handoff's `36` by `54` at `--radius-1` (Charcoal, issue #400).
    expect(code).toMatch(/className=\{ROW_POSTER\}/);
    expect(sourceAt(`${UP_NEXT}/up-next-card-styles.ts`)).toMatch(
      /export const ROW_POSTER = "w-9 shrink-0 \[--poster-radius:var\(--radius-1\)\]";/,
    );
  });
});

/**
 * **Issue #321 — the meta line drops the air date and the runtime.** Same device as the
 * still's own describe block above, and for the identical reason: `up-next-episode-row.tsx`
 * cannot be rendered under Vitest, so this reads what the rendered markup would carry off
 * the source.
 *
 * `episode-card-line.ts`'s own suite (`tests/up-next-episode-card-line.test.ts`) proves the
 * two surviving strings are correct; this proves the row still calls them and calls nothing
 * else — the row's half of *removing two fields must not leave a gap*.
 */
describe("the Up next row's meta line carries no air date and no runtime", () => {
  const code = codeOf(sourceAt(TILE));

  it("reads the episode code, the season count, and nothing else, from episode-card-line", () => {
    expect(code).toMatch(
      /import \{ episodeCode, seasonCountInWords \} from "\.\/episode-card-line"/,
    );
    expect(code).not.toMatch(/\bepisodeMetaLine\b/);
    expect(code).not.toMatch(/\bairDateInWords\b/);
  });

  it("never reads an air date or a runtime off the entry or the queue", () => {
    expect(code).not.toMatch(/\bairDate\b/);
    expect(code).not.toMatch(/\bruntimeMins\b/);
  });

  it("still names the episode as real text beside the code, never the code alone", () => {
    // Charcoal (issue #400) sets the code and the episode's name on one Meta line, the
    // handoff's *S1 E2 · Hands*. The name is still real text, and the code stands alone
    // only where TMDB has not named the episode.
    expect(code).toMatch(/\{episodeName === null \? code : `\$\{code\} · \$\{episodeName\}`\}/);
  });

  it("keeps the season count on the tabular-figures hook", () => {
    expect(code).toMatch(/data-numeric>\s*\{seasonCountInWords\(progress\)\}/);
  });

  /** Issue #551: a Not started row says where the show starts, and carries no count. */
  it("gives a Not started row its own line and no season count", () => {
    const row = codeOf(sourceAt(`${UP_NEXT}/tonight-not-started-row.tsx`));
    expect(row).toMatch(/startWithInWords\(entry\.seasonNo, entry\.episodeNo, episodeName\)/);
    expect(row).not.toMatch(/seasonCountInWords/);
  });

  /** Issue #538: Tonight's rows count the season; "+N remaining" is Coming up's alone. */
  it("never prints a remaining count on Tonight's rows", () => {
    expect(code).not.toMatch(/\bremainingInWords\b/);
    expect(code).not.toMatch(/\bremainingAfter\b/);
  });
});


/**
 * Since #766 what is listed and where is `tonight-screen.ts`'s, and
 * `tests/tonight-screen.test.ts` asserts it with titles. What is structural is left here.
 */
describe("the lists are made from the read's two orderings", () => {
  it("hands the pick's rule ongoing as Keep watching, and oldFriends as Been a while", () => {
    const screen = codeOf(sourceAt(`${UP_NEXT}/tonight-screen.ts`));
    expect(screen).toMatch(/keepWatching: data\.ongoing\.map\(show\)/);
    expect(screen).toMatch(/beenAWhile: data\.oldFriends\.map\(show\)/);
    expect(sourceAt(EPISODE_RAIL)).toMatch(
      /ongoing: rails\.ongoing, oldFriends: rails\.oldFriends/,
    );
  });

  /** *At the head of Ongoing* (#272): a title just added is seen before any other row. */
  it("draws the pending rows ahead of every episode row", () => {
    const list = sourceAt(LIST);
    expect(list.indexOf("<UpNextPendingRow")).toBeGreaterThan(-1);
    expect(list.indexOf("<UpNextPendingRow")).toBeLessThan(list.indexOf("<UpNextEpisodeRow"));
  });

  it("orders Keep watching, Been a while, the films and Not started", () => {
    const surface = sourceAt(EPISODE_RAIL);
    const at = ["<TonightList", "<TonightBeenAWhile", "<TonightFilmRows", "<TonightNotStarted"].map(
      (tag) => surface.indexOf(tag),
    );
    expect(at.every((one) => one > -1)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  /**
   * `useTonightScreen` takes this object into a `useCallback` dependency and hands the
   * result to `useSyncExternalStore` as its `subscribe`. A fresh object per render would
   * unsubscribe and resubscribe every queued episode on every render.
   */
  it("memoises what it subscribes over", () => {
    expect(sourceAt(EPISODE_RAIL)).toMatch(/const data = useMemo\(/);
  });

  /** The read keeps them apart so this file can put them in order. A read that had already
   *  flattened them would put the rule where no surface could see it. */
  it("leaves the read's two arrays as two, and has no coming-back rail", () => {
    const access = sourceAt("db/access.ts");
    expect(access).toMatch(/export interface UpNextRails \{[^}]*\bongoing\b/);
    expect(access).not.toMatch(
      /export interface UpNextRails \{[^}]*\bcomingBack\b/,
    );
    expect(access).toMatch(
      /export interface UpNextRails \{[^}]*\boldFriends\b/,
    );
  });
});



describe("the film rows", () => {
  const source = sourceAt(FILM_RAIL);

  /** Both predicates live in the read, and both are predicates rather than slices. */
  it("is the entries standing at Watchlist whose title is a film", () => {
    const access = sourceAt("db/access.ts");
    expect(access).toMatch(
      /eq\(libraryEntryState\.state, "watchlist" satisfies LibraryState\)/,
    );
    expect(access).toMatch(/eq\(title\.kind, "film" satisfies TitleKind\)/);
  });

  it("navigates to the title rather than opening anything over the screen", () => {
    // `PosterLink` goes to `/titles/{libraryEntryId}` (`poster-link.tsx`). `\s+` rather
    // than one space: the attributes are wrapped, and the destination is what matters.
    expect(source).toMatch(
      /<PosterLink\s+(?:ref=\{link\}\s+)?libraryEntryId=\{film\.libraryEntryId\}/,
    );
  });

  /**
   * **One tap, like an episode.** A watchlist film can be logged from Up next without
   * opening it first — through the same `useWatchMark` path the film's own page uses, so
   * the optimism, rollback and Undo toast are the ones that already exist, not a second
   * marking path.
   */
  it("marks a film watched through the shared watch mark", () => {
    expect(source).toMatch(/useFilmMark\(film\)/);
    expect(sourceAt(`${UP_NEXT}/film-mark.ts`)).toMatch(/useWatchMark\(/);
    expect(source).toMatch(/aria-label=\{`Mark \$\{film\.titleName\} watched`\}/);
  });
});

describe("empty and failed are never the same thing", () => {
  it("renders an empty list as absent, with no heading over nothing", () => {
    // Pending titles are rows of Keep watching like any other (#272). A list is drawn while
    // it has rows, or its last one is still closing (`use-section-open.ts`).
    for (const list of ["tonight-been-a-while", "tonight-not-started", "film-row"]) {
      expect(sourceAt(`${UP_NEXT}/${list}.tsx`)).toMatch(/if \(!section\.open\) return null;/);
    }
    // Only its episode rows say when they have closed, so the section waits for those alone.
    const list = sourceAt(LIST);
    expect(list).toMatch(/useSectionOpen\(episodes\.length\)/);
    expect(list).toMatch(/if \(!section\.open && pending\.length === 0\) return null;/);
  });

  /** A screen with nothing at all is a *different* fact from the list being empty, and
   *  it gets the handoff's own sentence rather than a blank page. */
  it("gives a screen with nothing at all the handoff's sentence", () => {
    const surface = sourceAt(SURFACE);
    expect(surface).toMatch(/if \(noEpisodes && films\.length === 0 && notStarted\.length === 0\) \{/);
    expect(surface).toMatch(/<UpNextNothing libraryEmpty=\{await readLibraryIsEmpty\(\)\} \/>/);

    const nothing = sourceAt(NOTHING);
    expect(nothing).toContain("Nothing queued for tonight");
    expect(nothing).toContain("Add a show and its next episode turns up here.");
    expect(nothing).toContain("Search films and shows");
  });

  /**
   * *Nothing queued for tonight* answers its own question — no next episode and no
   * watchlist film — and must not borrow the retired *you're caught up*, which answered a
   * different one.
   */
  it("does not say the retired caught-up sentence", () => {
    expect(sourceAt(NOTHING)).not.toContain("You&rsquo;re caught up");
  });

  /**
   * **The rule `AGENTS.md` bites hardest with, on the surface it was written about.** A
   * failed read must reach `error.tsx` and draw the read-failure treatment with a reference
   * id — never an empty rail, and never the sentence above. There is no `try` on the path,
   * which is what makes that structural rather than remembered.
   */
  it("routes a failed read to the inline treatment with a reference id", () => {
    const error = sourceAt(`${UP_NEXT}/error.tsx`);
    expect(error).toMatch(/referenceForBoundary\(error\)/);
    expect(error).toMatch(
      /<ReadFailure reference=\{reference\} retry=\{retry\} \/>/,
    );
  });

  it("catches nothing anywhere on the read path", () => {
    for (const file of [
      PAGE,
      SURFACE,
      EPISODE_RAIL,
      LIST,
      FEATURED,
      FILM_RAIL,
      `${UP_NEXT}/tonight-coming-up.tsx`,
      `${UP_NEXT}/tonight-been-a-while.tsx`,
      `${UP_NEXT}/tonight-screen.ts`,
      `${UP_NEXT}/use-tonight-screen.ts`,
    ]) {
      const relative = file;
      const catches = /\bcatch\b/.test(sourceAt(file));
      expect({ file: relative, catches }).toEqual({
        file: relative,
        catches: false,
      });
    }
  });
});
