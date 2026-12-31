import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ProgrammeNoteEpisodes } from "@/app/(signed-in)/library/programme-note-episodes";
import { titleNameSize } from "@/app/(signed-in)/library/name-size";
import { HeroState } from "@/app/(signed-in)/library/title-actions";
import { TitleHero } from "@/app/(signed-in)/library/title-hero";
import type { EpisodeDetail } from "@/db/access";

/**
 * The season/episode list (issue #58) — the row that carries the
 * product's most important rule. What this checks is everything a render could get wrong
 * **silently**, the same standard `tests/library-surface.test.ts` holds the grid to:
 *
 *  1. **An episode is never a bare number.** A hard rule,
 *     with no degrading surface — this is the surface it would degrade on if it ever did.
 *  2. **Missing and empty stay distinct.** A show with nothing mirrored says so; it does
 *     not render an empty season.
 *  3. **A film has no episode section at all** — not an empty one, not a season heading,
 *     and no control. Issue #90 gave that slot to the film recording control; the control
 *     has since moved to the hero card, and `tests/film-watch-row.test.ts` owns it there.
 *     What is left here is a component that renders nothing at all for a film, which is
 *     what `programme-note-content.tsx` relies on when it declines to draw the card.
 *
 * ── Why this file stops at the episode list ───────────────────────────────────────────
 *
 * `ProgrammeNoteContent` composes this with `LiveTitleFacts`, which imports
 * `title-detail-actions.ts`, which imports `tmdb/catalogue.ts` — marked `server-only`.
 * That sentinel throws on import outside Next's own build, which is why
 * `search-surface.tsx` and `catalogue-result.tsx` — the same shape, reached through
 * `search/actions.ts` — carry no render test either. `ProgrammeNoteEpisodes` has no such
 * import in its graph and is safe to render here; the rest of the page is exercised by
 * hand (`npm run dev`) rather than faked around this boundary.
 */

function episode(overrides: Partial<EpisodeDetail> = {}): EpisodeDetail {
  return {
    id: "episode-1",
    seasonNo: 1,
    episodeNo: 1,
    name: "Winter Is Coming",
    // #253's three mirrored fields. Null by default; the row prints the date and the length.
    stillPath: null,
    airDate: null,
    runtimeMins: null,
    watched: false,
    watches: 0,
    upNext: false,
    ...overrides,
  };
}

const episodes = (list: EpisodeDetail[], kind: "film" | "show" = "show") =>
  renderToStaticMarkup(
    createElement(ProgrammeNoteEpisodes, {
      kind,
      episodes: list,
      // Complete, which is every case in this file: the pending region is #272's and is
      // asserted in `tests/library-pending.test.ts` beside the treatment it draws.
      episodesPending: false,
      libraryEntryId: "entry-1",
      titleName: "Game of Thrones",
      posterPath: null,
      today: "2026-09-23",
    }),
  );

describe("the episode list", () => {
  it("never falls back to a bare number for an unnamed episode", () => {
    const markup = episodes([episode({ name: null })]);

    expect(markup).toContain("Not yet named");
    expect(markup).not.toMatch(/>\s*S\d+\s*E\d+\s*</);
  });

  it("dims a watched episode's name, and lets the dimming be what says so", () => {
    const markup = episodes([episode({ watched: true })]);

    // The dimmed name is the statement (the Episode Line, as issue #139 redraws
    // it) — the strike-through this used to draw is retired with the world it came from.
    // A *Watched* code line stood in the trailing slot wherever there was no unwatch to
    // offer, which #145 makes unreachable; the control test below owns the other half, so
    // this one asserts only what it is about.
    // Scoped to the name's own element, not just "text-dim" appearing anywhere on the row
    // (the trailing Unwatch control and an unselected episode number are dim too) — and
    // tolerant of the class list's own order, unlike pinning the literal attribute string.
    expect(markup).toMatch(/class="[^"]*\btext-dim\b[^"]*">Winter Is Coming</);
    expect(markup).not.toContain("line-through");
    expect(markup).not.toContain(">Watched<");
  });

  it("marks exactly the up-next episode — raised, named to a screen reader — and nothing else", () => {
    const markup = episodes([
      episode({ id: "e1", episodeNo: 1, watched: true }),
      episode({ id: "e2", episodeNo: 2, upNext: true }),
    ]);

    /**
     * **Charcoal (issue #403) reverses the chip.** The number is not inverted: §8.6 marks up
     * next with the row itself — raised and rounded. The words *Up next* are for a screen
     * reader alone (issue #715).
     *
     * Exactly one row is raised and exactly one label says so: the watched row is neither.
     */
    const rows = markup.match(/<li [^>]*>/g) ?? [];
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => /\bbg-raised\b/.test(row))).toHaveLength(1);
    expect(rows[1]).toMatch(/\bbg-raised\b/);
    expect(markup.match(/class="sr-only">Up next</g)).toHaveLength(1);
  });

  it("groups specials under their own heading, not 'Season 0'", () => {
    const markup = episodes([episode({ seasonNo: 0, episodeNo: 1, name: "Making Of" })]);

    expect(markup).toContain("Specials");
    expect(markup).not.toContain("Season 0");
  });

  it("headings a numbered season", () => {
    const markup = episodes([episode({ seasonNo: 2, episodeNo: 1 })]);

    expect(markup).toContain("Season 2");
  });

  it("carries the recording control on an unwatched episode, and not on a watched one", () => {
    const markup = episodes([episode({ id: "e1", episodeNo: 1, watched: false })]);

    // The control is a checkmark, not a word (issue #217) — an unwatched row's own
    // accessible label is the only reliable text left to look for.
    expect(markup).toContain("Mark Season 1, Episode 1 — Winter Is Coming watched");

    const watchedMarkup = episodes([episode({ id: "e1", episodeNo: 1, watched: true })]);
    expect(watchedMarkup).not.toContain("Mark Season 1, Episode 1 — Winter Is Coming watched");
  });

  it("offers a watched episode no way to record a second watch", () => {
    const markup = episodes([episode({ watched: true })]);

    /**
     * **Rewatch is deleted**, and this is the assertion that used to require it. Issue
     * #89's rule — *the gesture that records the first watch is not on a watched row at
     * all* — is still held by the second expectation; what is gone is the control that
     * offered a deliberate second watch beside it.
     *
     * The concept is untouched where it actually lives. There are 1,156
     * genuine rewatches already in the imported library, so the `watch` table, its
     * `UNIQUE (user_id, source, source_key)` identity rule and the dedupe in `db/access.ts`
     * all stay exactly as they were — `watch-mark-motion.tsx`'s `SETTLED_GLYPH` holds that
     * argument. What no longer exists is a button that mints one.
     */
    expect(markup).not.toContain("Rewatch");
    expect(markup).not.toContain("Mark Season 1, Episode 1 — Winter Is Coming watched");
  });

  it("offers unwatch on every watched episode, whatever recorded the watch", () => {
    const markup = episodes([episode({ watched: true })]);

    /**
     * The inversion of #89's rule, at the surface — issue #145. This assertion used to
     * have a twin that rendered `unwatchable: false` and asserted the control was
     * **absent**, because an episode whose only watch was imported offered none. There is
     * no such input any more: `EpisodeDetail` carries nothing derived from a watch's
     * source, so there is no watched row this component can be handed that would render
     * without an unwatch. All 19,558 of the library's watches are imported,
     *  and a control that skipped them rendered on essentially nothing its
     * only reader owns.
     */
    /**
     * **Unwatch is not on the row any more, and this is what replaced the assertion.**
     *
     * It was an inline control — first a text pill, then briefly the settled mark itself,
     * which is a glyph that reads as a *state* removing every watch of the episode on one
     * tap. It lives behind the row's hold now (`watch-menu.tsx`), so what this can check
     * without a browser is that the row **offers the gesture**: `HOLDABLE` is applied to a
     * watched row and to no other, and it is the class that suppresses the phone's own
     * text-selection callout so the app's hold can have the press.
     *
     * The settled mark is `aria-hidden` and is not a `<button>`, which is the other half:
     * there is no inline control left for a stray tap to find.
     */
    expect(markup).not.toContain("Unwatch Season 1, Episode 1 — Winter Is Coming");
    expect(markup).toContain("[-webkit-touch-callout:none]");
  });

  it("offers no way back on an unwatched episode", () => {
    const markup = episodes([episode({ watched: false })]);

    expect(markup).not.toContain("Rewatch");
    expect(markup).not.toContain("Unwatch Season 1, Episode 1 — Winter Is Coming");
  });

  it("displays no rewatch count anywhere", () => {
    const markup = episodes([episode({ watched: true })]);

    /**
     * *Rewatch*: a rewatch is *never a number kept on a title*. A weaker
     * assertion — no `×2`, no "watched twice" — only rules out the spellings somebody
     * thought of, so this pins the row's visible words exactly instead. A count added
     * anywhere on it fails this whether or not it looks like one.
     */
    const visible = markup
      .replace(/<[^>]+>/g, "\n")
      .split("\n")
      .filter((one) => one.length > 0);

    // "Season 1" once, as the sole season chip (issue #224). The heading that repeated it
    // over the rows went in the UI overhaul.
    /**
     * **Four words, down from six.** *Rewatch* and *Unwatch* are gone from the row's
     * visible text entirely — a watched row carries `SETTLED_GLYPH`, which is a checkmark
     * in a circle with an `aria-label` and no text node of its own. That makes this
     * assertion strictly stronger than it was: there is now nothing at all in the trailing
     * slot for a count to hide among.
     */
    // The chip says *done* for a finished season, with ", watched" for a screen reader, and
    // the season's heading follows it. The number is a bare numeral (§8.6), not *E1*.
    expect(visible).toEqual(["Season 1", "done", ", watched", "Season 1", "1", "Winter Is Coming"]);
  });

  it("says a show has no episode data, rather than rendering an empty season", () => {
    const markup = episodes([]);

    expect(markup).toContain("No episode data yet.");
    expect(markup).not.toContain("Season");
  });

  it("renders nothing at all for a film", () => {
    /**
     * The whole assertion, and deliberately only this one.
     *
     * It used to be five `not.toContain`s — no episode list, no *No episode data yet.*, no
     * season heading, no *Specials*, no season selector — beside a render that still drew
     * the film's own recording row. That row has moved to the hero
     * (`app/(signed-in)/library/film-watch-row.tsx`), so this component now returns `null`
     * for a film and every one of those five would pass against an empty string without
     * checking anything.
     *
     * `toBe("")` is the honest form of the same rule, and it is stronger: it fails on
     * *anything* this component might start drawing for a film, rather than on the five
     * things somebody thought of. `tests/unowned-title-surface.test.ts` asserts the
     * unowned episode list the same way for the same reason.
     *
     * It is also what `programme-note-content.tsx` depends on: that file declines to draw
     * the card for a film, and a component that quietly grew a fragment here would put an
     * empty card back on the page.
     */
    expect(episodes([], "film")).toBe("");
  });
});

/**
 * *Watched up to here* on the row — issue #196.
 *
 * What is asserted here is only what a **render** can answer: whether the control is on a
 * given row, and what it tells a screen reader it does. Which episodes one press would
 * write is `tests/mark-up-to.test.ts`, and what the write actually does to the table is
 * `tests/mark-watched-up-to.test.ts`; a rendered row shows a control rather than the
 * eleven episodes behind it, so asserting the set from here would be asserting it through
 * the wrong window.
 *
 * The control is found by its accessible label rather than by a class or a glyph. The
 * label is the only text it has (`mark-up-to.ts`), so it is also the only thing a test
 * could look for that a reader would notice going missing.
 */
const MARK_THROUGH = "Mark everything up to and including";

describe("marking up to an episode", () => {
  /**
   * Issue #357 retired the per-row *watched up to here* icon, which appeared on most rows
   * of a new show and said nothing about itself. The same write is reached two labelled
   * ways instead: *Mark season*, and the *Also mark N earlier* offer on the toast
   * after marking one episode (`title-page.ts` and `action-toast.ts` hold both rules).
   */
  it("draws no mark-up-to control on any row", () => {
    const markup = episodes([
      episode({ id: "e1", episodeNo: 1 }),
      episode({ id: "e2", episodeNo: 2, name: "The Kingsroad" }),
    ]);

    expect(markup).not.toContain(MARK_THROUGH);
  });
});

/**
 * The season chips — issue #224. What a static render can prove: every season is a chip
 * in specials-last order, the default selection lands on the season holding *up next* (or
 * falls back to the first season), the pressed chip's own state, and that only the
 * selected season's rows are in the document at all. Choosing a *different* chip is not
 * testable here — this file's own top docblock says why: there
 * is no DOM environment in this suite and no click to simulate one with.
 */
describe("the season selector", () => {
  function ariaPressed(markup: string, label: string): string | null {
    const labelIndex = markup.indexOf(`>${label}<`);
    const buttonStart = markup.lastIndexOf("<button", labelIndex);
    const buttonTag = markup.slice(buttonStart, markup.indexOf(">", buttonStart) + 1);
    return buttonTag.match(/aria-pressed="(true|false)"/)?.[1] ?? null;
  }

  it("renders every season as a chip, in specials-last order", () => {
    const markup = episodes([
      episode({ id: "s1", seasonNo: 0, episodeNo: 1, name: "Making Of" }),
      episode({ id: "e1", seasonNo: 1, episodeNo: 1 }),
      episode({ id: "e2", seasonNo: 2, episodeNo: 1, upNext: true, name: "New Beginnings" }),
    ]);

    expect(markup).toMatch(/role="group" aria-label="Choose a season"/);

    const positions = ["Season 1", "Season 2", "Specials"].map((label) =>
      markup.indexOf(`>${label}<`),
    );
    expect(positions.every((index) => index !== -1)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
  });

  it("selects the season holding up next by default, pressed and correctly named", () => {
    const markup = episodes([
      episode({ id: "e1", seasonNo: 1, episodeNo: 1, watched: true }),
      episode({ id: "e2", seasonNo: 2, episodeNo: 1, upNext: true, name: "New Beginnings" }),
    ]);

    expect(ariaPressed(markup, "Season 2")).toBe("true");
    expect(ariaPressed(markup, "Season 1")).toBe("false");
  });

  it("falls back to the first season when nothing is up next", () => {
    const markup = episodes([
      episode({ id: "s1", seasonNo: 0, episodeNo: 1, name: "Making Of" }),
      episode({ id: "e1", seasonNo: 1, episodeNo: 1 }),
      episode({ id: "e2", seasonNo: 2, episodeNo: 1, name: "New Beginnings" }),
    ]);

    expect(ariaPressed(markup, "Season 1")).toBe("true");
    expect(ariaPressed(markup, "Season 2")).toBe("false");
    expect(ariaPressed(markup, "Specials")).toBe("false");
  });

  it("mounts only the selected season's episode rows", () => {
    const markup = episodes([
      episode({ id: "e1", seasonNo: 1, episodeNo: 1, name: "Winter Is Coming" }),
      episode({ id: "e2", seasonNo: 2, episodeNo: 1, upNext: true, name: "New Beginnings" }),
    ]);

    // Season 2 is selected (it holds up next), so its own episode is on the page and
    // Season 1's is not — even though Season 1 still gets a chip.
    expect(markup).toContain("New Beginnings");
    expect(markup).not.toContain("Winter Is Coming");
    expect(markup).toMatch(/>Season 1</);
  });
});

/** Issue #715: what a season's button, its heading and each row say. */
describe("a season and its rows", () => {
  const text = (markup: string) => markup.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

  it.each([
    [[false, false], "|Season 1|", "Mark season"],
    [[true, false], "|Season 1|1/2|, 1 of 2 watched|", "Mark the rest"],
    [[true, true], "|Season 1|done|, watched|", null],
  ] as const)("with %o watched", (watched, chip, button) => {
    const markup = episodes(
      watched.map((one, index) =>
        episode({ id: `e${index}`, episodeNo: index + 1, watched: one, airDate: "2025-01-01" }),
      ),
    );

    // The chip, then at once the heading: nothing else is said on the button.
    expect(text(markup)).toContain(`${chip}Season 1|`);
    expect(markup.match(/<h3[^>]*>Season 1<\/h3>/g)).toHaveLength(1);
    expect(markup.match(/>(Mark season|Mark the rest)</)?.[1] ?? null).toBe(button);
  });

  it("counts Specials on their button, and heads them Specials", () => {
    const markup = episodes([episode({ seasonNo: 0, watched: true })]);

    expect(text(markup)).toContain("|Specials|done|, watched|Specials|");
  });

  it("prints the date and length under a name, and no line when neither is known", () => {
    const row = (over: Partial<EpisodeDetail>) => text(episodes([episode(over)]));

    expect(row({ airDate: "2025-02-06", runtimeMins: 54 })).toContain(
      "|Winter Is Coming|6 Feb 2025 · 54 min|",
    );
    expect(row({ airDate: "2026-02-06" })).toContain("|Winter Is Coming|6 Feb|");
    expect(row({ runtimeMins: 134 })).toContain("|Winter Is Coming|2 h 14 min|");
    expect(row({})).toMatch(/\|Winter Is Coming\|$/);
  });

  // `today` in `episodes` is 2026-09-23.
  it.each([
    ["2026-09-23", null, true],
    ["2026-09-24", "Tomorrow", false],
    ["2026-09-28", "In 5 days", false],
    ["2026-10-08", null, false],
    [null, null, true],
  ] as const)("airing %s: %s in the tick's place", (airDate, words, tick) => {
    const markup = episodes([episode({ airDate })]);

    expect(markup.match(/>(Tomorrow|In \d+ days)</)?.[1] ?? null).toBe(words);
    expect(markup.includes('aria-label="Mark Season 1, Episode 1')).toBe(tick);
  });

  it("keeps a watched episode's mark, the way to take it back, however far off its date", () => {
    const markup = episodes([episode({ watched: true, airDate: "2026-09-24" })]);

    expect(markup).toContain("Winter Is Coming, watched. Change this watch");
    expect(markup).not.toContain("Tomorrow");
  });
});

/**
 * The head of a title's page, issue #709: the order it is read in, which is also the order a
 * screen reader and Tab follow, and what each kind of title keeps. Where it is drawn is
 * `tests/e2e/title-place.spec.ts`'s.
 */
describe("the title page's head", () => {
  const part = (name: string) => createElement("div", null, name);
  const hero = (props: Partial<Parameters<typeof TitleHero>[0]> = {}) =>
    renderToStaticMarkup(
      createElement(TitleHero, {
        name: "Severance",
        posterPath: "/poster.jpg",
        backdropPath: "/wide.jpg",
        posterColour: "#2b6f8f",
        meta: "Series · 2022",
        status: createElement(HeroState, {
          libraryEntryId: "entry",
          titleName: "Severance",
          kind: "show",
          state: "watching",
          saving: false,
        }),
        actions: part("The actions"),
        whereToWatch: part("Where it is"),
        progress: { watched: 3, total: 10, seasonNo: 2, leftInAll: 7 },
        synopsis: part("The synopsis"),
        ...props,
      }),
    );

  /** Where each of `parts` first is in `markup`, all of them there. */
  const positions = (markup: string, parts: readonly string[]) =>
    parts.map((text) => {
      const at = markup.indexOf(text);
      expect(at, text).toBeGreaterThanOrEqual(0);
      return at;
    });

  it("reads poster, name, line, state, then actions, where to watch, progress and synopsis", () => {
    const at = positions(hero(), [
      'src="https://image.tmdb.org/t/p/w342/poster.jpg"',
      ">Severance</h1>",
      ">Series · 2022<",
      ">Watching<",
      "The actions",
      "Where it is",
      "3 of 10 in season 2, 7 episodes left in all",
      "The synopsis",
    ]);

    expect(at).toEqual([...at].sort((a, b) => a - b));
  });

  it("writes the name's size into the server's markup, so no script measures it", () => {
    expect(hero()).toContain(`style="--name-size:${titleNameSize("Severance")}"`);
    expect(titleNameSize("Severance")).toContain("100cqw");
    expect(hero({ name: "Mindhunter: Homecoming Four" })).toContain(
      `style="--name-size:1.625rem"`,
    );
  });

  it("keeps a Korean name's words whole", () => {
    expect(hero({ name: "오징어 게임" })).toContain("max-lg:break-keep");
    expect(hero()).not.toContain("break-keep");
  });

  it("keeps a Japanese name's small kana with the letter before it", () => {
    expect(hero({ name: "シャーロック" })).toContain("max-lg:[line-break:strict]");
  });

  it.each([
    ["show", "watching", "Watching", ["Stop watching"]],
    ["show", "caught_up", "Waiting for new episodes", ["Stop watching"]],
    ["show", "watchlist", "Not started", []],
    ["show", "finished", "Finished", []],
    ["show", "abandoned", "Dropped", ["Pick it up again"]],
    ["film", "abandoned", "Dropped", []],
    ["film", "finished", "Watched", ["Mark as not watched"]],
    ["film", "watchlist", "To watch", []],
  ] as const)("renders the %s menu for %s", (kind, state, label, actions) => {
    const markup = hero({
      status: createElement(HeroState, {
        libraryEntryId: "entry",
        titleName: "Severance",
        kind,
        state,
        saving: false,
      }),
    });
    const menuStart = markup.indexOf('role="menu"');
    expect(menuStart).toBeGreaterThan(0);
    const trigger = markup.slice(0, menuStart);
    expect(trigger).toContain('aria-haspopup="menu"');
    expect(trigger).toContain(`>${label}<`);
    expect(trigger).not.toContain("Watching it again clears this.");

    const menu = markup.slice(menuStart, markup.indexOf("The actions"));
    expect(menu).toContain("/titles/entry/remove");
    expect(menu).toContain(">Remove from library<");
    expect(menu.match(/role="menuitem"/g)).toHaveLength(actions.length + 1);
    for (const action of actions) expect(menu).toContain(`>${action}<`);
    if (state === "abandoned") expect(menu).toContain("Watching it again clears this.");
    else expect(menu).not.toContain("Watching it again clears this.");
  });

  it("draws no progress for a film, and no state for a title you haven't added", () => {
    const markup = hero({ meta: "Film · 1994", status: null, progress: null });

    expect(markup).not.toContain("progress-fill");
    expect(markup).not.toContain('aria-haspopup="menu"');
    positions(markup, [">Severance</h1>", ">Film · 1994<", "The actions", "The synopsis"]);
  });

  it("draws the wide picture at its two sizes, after the poster, hidden and unblurred", () => {
    const markup = hero();

    const [poster, band, large, small] = positions(markup, [
      "/w342/poster.jpg",
      'aria-hidden="true" class="hero-recede-band',
      '<source media="(min-width: 64rem)" srcSet="https://image.tmdb.org/t/p/w1280/wide.jpg"/>',
      '<source srcSet="https://image.tmdb.org/t/p/w780/wide.jpg"/>',
    ]);
    expect(poster).toBeLessThan(band!);
    expect(large).toBeLessThan(small!);
    /* The `<img>` has no file of its own, and shows nothing until it has loaded. */
    const img = /<picture>.*?(<img[^>]*>)/.exec(markup)![1]!;
    expect(img).not.toMatch(/ src(Set)?=/);
    expect(img).toContain("opacity-0");
    expect(markup).not.toMatch(/blur/);
  });

  it.each([["none", null], ["a row cached without the field", undefined], ["empty", ""]])(
    "draws the colour alone with %s",
    (_, backdropPath) => {
      const markup = hero({ backdropPath });

      positions(markup, ['class="hero-recede-band']);
      expect(markup).not.toContain("<picture");
      expect(markup).not.toContain("wide.jpg");
    },
  );

  it("keeps everything a title with no artwork shows, over a band with no picture", () => {
    const markup = hero({ posterPath: null, backdropPath: null, posterColour: null });

    expect(markup).not.toContain("<img");
    positions(markup, [">Severance</h1>", ">Watching<", "The actions", "Where it is"]);
  });
});
