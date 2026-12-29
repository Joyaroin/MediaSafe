import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { ESLint } from "eslint";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { NavTransition } from "@/app/(signed-in)/nav-transition";
import { DESTINATIONS } from "@/app/destinations";

import { smooth } from "@/app/motion";
import { backOrigin, isCurrentRoute, isTabRepress, screenChange } from "@/app/nav-route";

/**
 * Moving between screens: the fade, and the slide and its one rule for direction (#649).
 *
 * These assert the handful of couplings whose failure is **silent** — the transition
 * simply stops happening, or happens where it should not, and nothing throws:
 *
 *  1. **Direction comes from where the reader is and where they are going**, never from
 *     history or from which link was pressed. `screenChange` is asked about every pair.
 *  2. **The wrapper is in the pages, never the layout.** A layout persists across
 *     navigations in its group, so enter and exit would never fire from there. Next's own
 *     guide is explicit about this and it is the easiest thing to "tidy up" wrongly.
 *  3. **A screen's classes are named, and `default="none"` is beside them.** A wrapper
 *     whose classes are all `none` is a cut (issue #649).
 *  4. **The chrome is anchored.** If the tab bar loses its name it slides
 *     with the content, the whole viewport appears to move, and the direction stops
 *     meaning anything.
 *
 * What is drawn is `tests/e2e/navigation-motion.spec.ts`'s to show.
 */

const GLOBALS = readFileSync("app/globals.css", "utf8");
const TAB_BAR = readFileSync("app/tab-bar.tsx", "utf8");
const WRAPPER = readFileSync("app/(signed-in)/nav-transition.tsx", "utf8");
const LAYOUT = readFileSync("app/(signed-in)/layout.tsx", "utf8");

/** A rule's body, by the view-transition pseudo-element it is for. */
const ruleFor = (side: "old" | "new", target: string) =>
  GLOBALS.match(
    new RegExp(`::view-transition-${side}\\(${target.replace(".", "\\.")}\\)\\s*\\{[^}]*\\}`),
  )![0];

/** Every screen, loading screen and failed screen under the signed-in shell. `lists/page.tsx` is a redirect
 *  and draws no screen. */
const SCREENS = readdirSync("app/(signed-in)", { recursive: true, encoding: "utf8" })
  .filter((file) => /(^|\/)(page|loading|error)\.tsx$/.test(file) && file !== "lists/page.tsx")
  .map((file) => `app/(signed-in)/${file}`);

/** One address of every kind of place, and `screenChange`'s answer for every pair of them,
 *  read row to column: `>` forward, `<` back, `.` the fade. */
const PLACES = [
  "/up-next",
  "/coming-up",
  "/search",
  "/library",
  "/you",
  "/lists/list-1",
  "/settings",
  "/import",
  "/settings/delete-account",
  "/titles/entry-1",
  "/catalogue/show/42",
  "/titles/entry-1/remove",
  "/welcome",
] as const;

const CHANGES = [
  //  U C S L Y  l s i d  t c r w
  ". > > > >  > > > .  . . . .", // Tonight
  "< . > > >  > > > .  . . . .", // Coming up
  "< < . > >  > > > .  . . . .", // Search
  "< < < . >  > > > .  . . . .", // Library
  "< < < < .  > > > .  . . . .", // You
  "< < < < <  . . . .  . . . .", // a list
  "< < < < <  . . > >  . . . .", // Settings
  "< < < < <  . . . .  . . . .", // Import
  "< < < < <  . < . .  . . . .", // Delete account
  ". . . . .  . . . .  . . . .", // a title
  ". . . . .  . . . .  . . . .", // the catalogue's page
  ". . . . .  . . . .  . . . .", // Remove from library
  ". . . . .  . . . .  . . . .", // Welcome
];

const SIGN = { forward: ">", back: "<", fade: "." } as const;

describe("which way a screen change moves", () => {
  it("answers every pair of places", () => {
    const answered = PLACES.map((from) =>
      PLACES.map((to) => SIGN[screenChange(from, to)]).join(" "),
    );

    expect(answered).toEqual(CHANGES.map((row) => row.replace(/ +/g, " ")));
  });

  it("orders the destinations as the bars draw them", () => {
    expect(PLACES.slice(0, DESTINATIONS.length)).toEqual(DESTINATIONS.map(({ href }) => href));
  });

  it("fades between two lists, two titles and two addresses nobody named", () => {
    expect(screenChange("/lists/list-1", "/lists/list-2")).toBe("fade");
    expect(screenChange("/titles/entry-1", "/titles/entry-2")).toBe("fade");
    expect(screenChange("/sign-in", "/up-next")).toBe("fade");
    expect(screenChange("/library", "/sign-in")).toBe("fade");
    // Not by prefix: `/settingsx` is not Settings, and a list's address has one id.
    expect(screenChange("/library", "/settingsx")).toBe("fade");
    expect(screenChange("/library", "/lists/list-1/more")).toBe("fade");
  });

  it("has one place that attaches a type, and no link that chooses its own", () => {
    const sources = readdirSync("app", { recursive: true, encoding: "utf8" })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => path.join("app", file));

    expect(
      sources.filter((file) => /addTransitionType\?\.\(/.test(readFileSync(file, "utf8"))),
    ).toEqual(["app/screen-change.ts"]);
    for (const file of sources) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/transitionTypes[=:]/);
    }
  });

  it("draws no per-class rule, so a leftover class would animate nothing", () => {
    for (const cls of ["nav-forward", "nav-back", "nav-deeper", "nav-upward"]) {
      expect(GLOBALS, `${cls} still drawn`).not.toContain(`::view-transition-old(.${cls})`);
      expect(GLOBALS, `${cls} still drawn`).not.toContain(`::view-transition-new(.${cls})`);
    }
  });

  it("gives a screen a slide's class for a slide's type, and the fade's with none", () => {
    expect(WRAPPER).toMatch(/"slide-forward":\s*"slide-forward"/);
    expect(WRAPPER).toMatch(/"slide-back":\s*"slide-back"/);
    expect(WRAPPER).toMatch(/default:\s*"screen-fade"/);
    expect(WRAPPER).toMatch(/default="none"/);
    expect(WRAPPER).not.toMatch(/"nav-(forward|back|deeper|upward)"/);
  });

  it("fades the leaving screen and rises the arriving one into place", () => {
    expect(ruleFor("new", ".screen-fade")).toMatch(/nav-fade/);
    expect(ruleFor("new", ".screen-fade")).toMatch(/nav-rise/);
    expect(ruleFor("old", ".screen-fade")).toMatch(/nav-fade/);
    // Nothing travels on the way out: a screen that is leaving has nowhere to arrive.
    expect(ruleFor("old", ".screen-fade")).not.toMatch(/nav-rise/);
  });

  it("holds the root still where React shows it", () => {
    expect(ruleFor("old", "root")).toMatch(/display:\s*none/);
    expect(ruleFor("new", "root")).toMatch(/animation:\s*none/);
  });

  it("leaves quickly and arrives slowly, off this file's own motion tokens", () => {
    // The asymmetry this file has always held — arriving is where the character lives,
    // leaving is where impatience does — now stated once instead of three times.
    expect(ruleFor("old", ".screen-fade")).toContain("var(--dur-fast)");
    expect(ruleFor("new", ".screen-fade")).toContain("var(--dur-quick)");
    expect(ruleFor("new", ".screen-fade")).not.toContain("var(--dur-fast)");

    // And the whole thing settles sooner than the slide it replaced, which ran at base.
    const quick = Number(GLOBALS.match(/--dur-quick:\s*(\d+)ms/)![1]);
    const base = Number(GLOBALS.match(/--dur-base:\s*(\d+)ms/)![1]);
    expect(quick).toBeLessThan(base);
  });

  it("rises a short distance, because an arrival is not a journey", () => {
    const rise = GLOBALS.match(/@keyframes nav-rise\s*\{[\s\S]*?\n\}/)![0];
    const px = Number(rise.match(/translate:\s*0\s+(\d+)px/)![1]);
    expect(px).toBeGreaterThan(0);
    // The lateral slide travelled 60px, which is far enough that the eye follows it.
    expect(px).toBeLessThanOrEqual(16);
  });

  it("moves nothing the compositor cannot", () => {
    const rise = GLOBALS.match(/@keyframes nav-rise\s*\{[\s\S]*?\n\}/)![0];
    expect(rise).toMatch(/translate:/);
    expect(rise).not.toMatch(/\b(filter|width|height|margin|padding|top|left|box-shadow)\s*:/);
  });

  it("puts the poster morph on the same clock as the page it lands on", () => {
    // The morph ran `--dur-slow` against a `--dur-base` page and was already the last
    // thing settling. Against a `--dur-quick` page that gap widens rather than closes, so
    // the morph came down to meet it. Unaffected by #338: only the curve's shape moved.
    const group = GLOBALS.match(/::view-transition-group\(\*\.poster\)\s*\{[^}]*\}/)![0];
    expect(group).toContain("var(--dur-quick)");
    expect(group).not.toContain("var(--dur-slow)");
  });

  it("slides over `--dur-slow`, which outlasts the hold a loading screen skips", () => {
    for (const side of ["old", "new"] as const) {
      for (const way of ["forward", "back"] as const) {
        const rule = new RegExp(
          `::view-transition-${side}\\(\\.slide-${way}\\)[^{]*\\{\\s*animation: var\\(--dur-slow\\)`,
        );
        expect(GLOBALS, `${side} ${way}`).toMatch(rule);
      }
    }
    const ms = (token: string) => Number(GLOBALS.match(new RegExp(`${token}:\\s*(\\d+)ms`))![1]);
    expect(ms("--dur-slow")).toBeGreaterThan(ms("--dur-pending-hold"));
  });

  it("stops moving for a reader who asked for reduced motion", () => {
    // §6's rule: the navigation still happens, it just stops travelling.
    const reduced = GLOBALS.match(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/g,
    )!.join("\n");
    expect(reduced).toMatch(/view-transition/);
  });
});

/**
 * ── The poster morph's spring, scoped rather than universal — issue #338 ─────────────
 *
 * `::view-transition-group(*)` used to mean *every* named group — the poster, `root`,
 * `phone-masthead`, `phone-tab-bar` — and the chrome pair only escaped the curve because a
 * later, more specific rule zeroed their `animation` back out. That is the failure this
 * ticket names outright: a rule that reaches every group and is corrected after the fact
 * for two of them, rather than a rule that only ever reached the one it was meant for.
 *
 * `*.poster` fixes the scope by reading `view-transition-class`, which the five poster call
 * sites set and nothing else does. The easing itself is `app/motion.ts`'s `smooth` — the
 * module's one non-bouncing spring — sampled into `linear()` the same way `--spring-press`
 * (#270) sampled `snappy`, recomputed here from the source cited rather than copied, so the
 * CSS curve and a Motion-driven `smooth` cannot drift into two curves that merely resemble
 * each other.
 */
describe("the poster morph's spring is scoped to posters, not to every group", () => {
  /** The body of a `::view-transition-group(...)` rule, keyed by its selector text. */
  function groupRule(selector: string): string {
    const match = GLOBALS.match(
      new RegExp(`::view-transition-group\\(${selector}\\)\\s*\\{[^}]*\\}`),
    );
    expect(match, `::view-transition-group(${selector}) not found`).not.toBeNull();
    return match![0];
  }

  it("scopes the spring to a view-transition class rather than to every group", () => {
    // The universal selector must not carry the spring at all — only the classed one may.
    expect(GLOBALS).not.toMatch(/::view-transition-group\(\*\)\s*\{[^}]*var\(--spring-poster\)/);
    expect(groupRule("\\*\\.poster")).toContain("var(--spring-poster)");
  });

  it("leaves the tab-bar group out of the poster rule's scope", () => {
    // The chrome group does not carry the `poster` class, and the selector that reaches them
    // is a name, not `*` — so the scoped rule above cannot address them at all, rather
    // than addressing them and being overridden afterwards.
    const posterRule = groupRule("\\*\\.poster");
    expect(posterRule).not.toContain("phone-tab-bar");

    // And the existing override — `animation: none` on the named chrome group — is
    // still the rule that keeps them still, unaffected by where the spring now lives.
    expect(GLOBALS).toMatch(
      /::view-transition-group\(phone-tab-bar\)\s*\{[^}]*animation:\s*none/,
    );
  });

  it("every poster call site sets the `poster` view-transition class", () => {
    // The five halves of the morph named in `app/globals.css`'s own note beside the rule —
    // a call site that mints a name without the class is a poster the scoped rule cannot
    // reach, and the morph silently reverts to the browser's stock curve for it alone.
    // The pair that remains: the title's loading frame and its hero, which share a name so
    // the poster holds perfectly still while the page fills in around it (UI overhaul).
    const POSTER_CALL_SITES = [
      "app/(signed-in)/library/title-hero.tsx",
      "app/(signed-in)/titles/[entryId]/pending-poster.tsx",
    ];

    for (const file of POSTER_CALL_SITES) {
      const source = readFileSync(file, "utf8");
      // The raw-style call sites spell the CSS property in camelCase; the two using
      // React's `<ViewTransition>` spell the class through its `default` prop instead —
      // both are read for, rather than assuming one mechanism.
      expect(source, file).toMatch(/viewTransitionClass:\s*"poster"|default="poster"/);
    }
  });

  it("carries smooth's own step response, sample for sample", () => {
    // `smooth` is `app/motion.ts`'s non-bouncing spring: `duration: 0.3, bounce: 0`, which
    // is `dampingFraction` 1 — critically damped, so the closed form used for `snappy`
    // (`tests/press-spring.test.ts`) collapses at its own limit rather than applying as
    // written: `ω_d = ωₙ√(1 − ζ²)` is zero at `ζ = 1`, and the formula that divides by it
    // is undefined there. The step response at critical damping is the limit of that
    // formula as `ζ → 1`, taken analytically rather than by perturbing `ζ` numerically:
    //
    //   x(t) = 1 − e^(−ωₙt)·(1 + ωₙt)
    expect(smooth.bounce).toBe(0);
    const response = smooth.duration as number;
    const damping = 1 - (smooth.bounce as number);
    expect(damping).toBe(1);

    const naturalFrequency = (2 * Math.PI) / response;
    const SETTLED = 0.001;

    function travelled(t: number): number {
      return 1 - Math.exp(-naturalFrequency * t) * (1 + naturalFrequency * t);
    }

    // Where `e^(−ωₙt)·(1 + ωₙt)` falls under one part in a thousand, found the way
    // `press-spring.test.ts`'s closed form is found for the underdamped case — except
    // there is no closed form here, so it is bisected instead of solved.
    let lo = 0;
    let hi = 5;
    for (let i = 0; i < 100; i += 1) {
      const mid = (lo + hi) / 2;
      const excess = Math.exp(-naturalFrequency * mid) * (1 + naturalFrequency * mid);
      if (excess > SETTLED) lo = mid;
      else hi = mid;
    }
    const settleMs = Math.ceil(((lo + hi) / 2) * 1000);

    const STOPS = 33;
    const stops = GLOBALS.match(/--spring-poster:\s*linear\(([^)]*)\)/)![1]
      .split(",")
      .map((stop) => Number(stop.trim()));

    expect(stops).toHaveLength(STOPS);
    stops.forEach((stop, index) => {
      const expected =
        index === STOPS - 1 ? 1 : travelled((index / (STOPS - 1)) * (settleMs / 1000));
      expect(
        Math.abs(stop - expected),
        `stop ${index} is ${stop}, and smooth is at ${expected.toFixed(4)} there`,
      ).toBeLessThanOrEqual(5e-4);
    });

    // Monotonic and never overshoots — the property `bounce: 0` names.
    for (let i = 1; i < stops.length; i += 1) expect(stops[i]).toBeGreaterThanOrEqual(stops[i - 1]);
    expect(Math.max(...stops)).toBe(1);
    expect(stops[0]).toBe(0);
    expect(stops[STOPS - 1]).toBe(1);
  });

  it("keeps the spring out of app/motion.ts, spelled once in the stylesheet", () => {
    // The same rule `tests/press-spring.test.ts` holds for `snappy`: a copy of a sampled
    // curve in TypeScript is the drift this file exists to prevent, arriving from the
    // other direction. `app/motion.ts`'s prose is allowed to say `linear()` — it is
    // describing what CSS does with `smooth` — so comments are blanked before the check.
    const motionCode = readFileSync("app/motion.ts", "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(motionCode).not.toMatch(/linear\(|cubic-bezier/);

    // And `smooth` itself is untouched — no spring value in the motion module changes.
    expect(smooth).toEqual({ type: "spring", duration: 0.3, bounce: 0 });
  });
});

describe("where the wrapper lives", () => {
  it("is in every screen, loading screen and failed screen", () => {
    // The sweep's setup: it found the screens at all.
    expect(SCREENS).toContain("app/(signed-in)/settings/page.tsx");
    expect(SCREENS).toContain("app/(signed-in)/titles/[entryId]/loading.tsx");
    expect(SCREENS).toContain("app/(signed-in)/lists/[listId]/error.tsx");

    for (const screen of SCREENS) {
      expect(readFileSync(screen, "utf8"), `${screen} is not wrapped`).toContain("<NavTransition>");
    }
  });

  it("is NOT in the signed-in layout, where enter and exit could never fire", () => {
    // A layout persists across navigations within its group. This is the single easiest
    // way to "simplify" this feature into doing nothing at all.
    expect(LAYOUT).not.toContain("NavTransition");
    expect(LAYOUT).not.toContain("ViewTransition");
  });

});

describe("the wrapper itself", () => {
  const screen = createElement("main", null, "screen");

  it("draws its screen where the installed React has no ViewTransition", () => {
    // The setup: outside a Next build there is none, which is what this case is about.
    expect("ViewTransition" in React).toBe(false);
    expect(renderToStaticMarkup(createElement(NavTransition, null, screen))).toBe(
      "<main>screen</main>",
    );
  });

  it("gives its screen a ViewTransition where React has one", async () => {
    const Stand = () => null;
    vi.resetModules();
    vi.doMock("react", async () => ({
      ...(await vi.importActual<typeof React>("react")),
      ViewTransition: Stand,
    }));
    const { NavTransition: Wrapper } = await import("@/app/(signed-in)/nav-transition");
    vi.doUnmock("react");

    expect((Wrapper({ children: screen }) as React.ReactElement).type).toBe(Stand);
  });
});

describe("the chrome stays still", () => {
  it("names the tab bar so it leaves the root snapshot (there is no phone masthead)", () => {
    expect(TAB_BAR).toContain('viewTransitionName: "phone-tab-bar"');
  });

  it("holds those groups still and hides the outgoing copy", () => {
    // Without `display: none` on the old snapshot both copies of the bar paint for the
    // length of the transition, which reads as a flicker on the one element that is
    // meant to be the still point.
    expect(GLOBALS).toMatch(
      /::view-transition-group\(phone-tab-bar\)\s*\{[^}]*animation:\s*none/,
    );
    expect(GLOBALS).toMatch(
      /::view-transition-old\(phone-tab-bar\)\s*\{[^}]*display:\s*none/,
    );
  });

  it("keeps the page tappable while a transition runs", () => {
    // The overlay swallows pointer events for the whole duration otherwise, so a reader
    // moving quickly through tabs loses their second tap and the animation reads as lag.
    expect(GLOBALS).toMatch(/::view-transition\s*\{\s*pointer-events:\s*none/);
  });
});


const ROW = readFileSync("app/(signed-in)/up-next/up-next-episode-row.tsx", "utf8");
const DETAIL_VIEW = readFileSync(
  "app/(signed-in)/titles/[entryId]/title-detail-view.tsx",
  "utf8",
);

describe("the poster morph, on one transition-name family", () => {
  /**
   * **The list-to-title morph is gone — the UI overhaul.** The title page commits its
   * loading screen first, so a list poster and the hero never shared a commit and no pair
   * formed (Next's `view-transitions.md`: "no pair forms"); measured, the poster never left
   * its final rectangle. The owner kept the loading screen and dropped the morph. What is
   * left is the loading frame → hero pair, which holds the poster still while the page
   * arrives, and the carried picture, which puts the poster on the loading frame at once.
   */
  it("names no poster on the Up next card", () => {
    expect(ROW).not.toMatch(/<ViewTransition/);
    expect(ROW).not.toContain("railPosterTransitionName");
  });

  it("pairs the loading frame with the hero on the shared name", () => {
    expect(DETAIL_VIEW).toContain(
      "posterTransitionName={railPosterTransitionName(current.libraryEntryId)}",
    );
    expect(readFileSync("app/(signed-in)/titles/[entryId]/pending-poster.tsx", "utf8")).toContain(
      "viewTransitionName: railPosterTransitionName(entryId)",
    );
  });

  it("still carries the tapped poster's picture to the loading frame", () => {
    /* `PosterLink` is what carries it: `app/(signed-in)/library/poster-link.tsx`. */
    expect(ROW).toMatch(/<PosterLink\s[^>]*posterPath=\{entry\.posterPath\}/);
    expect(readFileSync("app/(signed-in)/library/poster-link.tsx", "utf8")).toContain(
      "carryPoster(libraryEntryId, posterPath, event.currentTarget)",
    );
  });

  it("leaves the fixed chrome out of the root snapshot, exactly as before", () => {
    // The morph collapsing to one family must not disturb what is held still under it.
    expect(TAB_BAR).toContain('viewTransitionName: "phone-tab-bar"');
    expect(GLOBALS).toMatch(
      /::view-transition-group\(phone-tab-bar\)\s*\{[^}]*animation:\s*none/,
    );
  });
});

/**
 * ── The way back names where the reader came from — issue #292 ───────────────────────
 *
 * A detail page's only on-screen exit used to be a hard `‹ Library` link, so a reader who
 * opened a show from Up next was moved into a grid they never asked for. `backOrigin`
 * (`app/nav-route.ts`) is the rule that replaces it: **previous pathname in, label and
 * destination out**, and nothing else — no DOM, no component state, no history object.
 * It sits beside `isCurrentRoute` because the two answer the same question about a path,
 * and this suite is where they end up asserted together.
 *
 * All three properties below fail silently in the browser. A bar labelled from the wrong
 * origin is a working link to the wrong place; a bar with no fallback is either absent on
 * a reloaded page or points at nothing. Neither throws.
 */
const ORIGIN_SAMPLES = [
  "/up-next",
  "/coming-up",
  "/library",
  "/search",
  "/you",
  "/lists",
  "/lists/list-1",
  "/titles/entry-1",
  "/episodes/episode-1",
  "/catalogue/show/42",
  "/settings",
  "/import",
  "/welcome",
  "/librarian",
  "/",
  "",
] as const;

describe("where the back bar says the reader came from", () => {
  it("names each origin surface it can have arrived from", () => {
    expect(backOrigin("/up-next")).toEqual({ label: "Tonight", destination: "/up-next" });
    expect(backOrigin("/coming-up")).toEqual({ label: "Coming up", destination: "/coming-up" });
    expect(backOrigin("/library")).toEqual({ label: "Library", destination: "/library" });
    expect(backOrigin("/search")).toEqual({ label: "Search", destination: "/search" });
  });

  it("reads an origin through anything pushed under it", () => {
    // The same `startsWith` rule `isCurrentRoute` already applies for the tab bar: a
    // reader inside a section arrived from that section.
    expect(backOrigin("/up-next/anything")).toEqual({
      label: "Tonight",
      destination: "/up-next",
    });
    // And not by bare prefix — `/librarian` is not the library.
    expect(backOrigin("/librarian").destination).toBe("/up-next");
  });

  it("falls back to Tonight when there is no previous pathname", () => {
    // The reloaded detail page: the previous pathname is tracked as the app renders, so a
    // cold load has none. The home tab is an answer that works, against a bar that lies
    // or a bar that is absent.
    expect(backOrigin(null)).toEqual({ label: "Tonight", destination: "/up-next" });
    expect(backOrigin("")).toEqual({ label: "Tonight", destination: "/up-next" });
  });

  it("falls back to Tonight for a previous pathname that is not an origin", () => {
    for (const previous of ["/you", "/settings", "/titles/entry-1", "/episodes/episode-1"]) {
      expect(backOrigin(previous), previous).toEqual({
        label: "Tonight",
        destination: "/up-next",
      });
    }
  });

  it("never names a destination the reader was not on", () => {
    // The whole complaint this rule answers: `‹ Library` on a page reached from Up next.
    // Every answer is either the stated fallback or a surface the previous pathname was
    // itself on — there is no third case, and no destination computed from the id in the
    // address.
    for (const previous of ORIGIN_SAMPLES) {
      const { destination } = backOrigin(previous);

      if (destination === "/up-next") continue;
      expect(isCurrentRoute(previous, destination), previous).toBe(true);
    }
  });

  it("answers with a label for every destination it can name", () => {
    for (const previous of [...ORIGIN_SAMPLES, null]) {
      const { label, destination } = backOrigin(previous);

      expect(label, `${previous}`).not.toBe("");
      expect(destination.startsWith("/"), `${previous}`).toBe(true);
    }
  });
});

/**
 * The bar itself: one component for both detail routes, in every render each of them has.
 * A pending or failed render that lost its bar is a screen a reader cannot leave, and it
 * is the render nobody looks at until the day it matters.
 */
const BACK_BAR = readFileSync("app/(signed-in)/back-bar.tsx", "utf8");

describe("both detail routes leave by that bar", () => {
  for (const file of [
    // The loaded page draws it inside the hero, over the band (Charcoal, #403), so it is
    // `programme-note-content.tsx` that renders it, not the route's body.
    "app/(signed-in)/library/programme-note-content.tsx",
    "app/(signed-in)/titles/[entryId]/loading.tsx",
    "app/(signed-in)/titles/[entryId]/error.tsx",
    // The episode route draws its bar once, in the layout that wraps its page and both
    // of its boundaries.
    ]) {
    it(`${file} renders the shared bar`, () => {
      expect(readFileSync(file, "utf8")).toMatch(/<BackBar(?: overArtwork)? \/>/);
    });
  }

  it("walks history rather than following the link it draws", () => {
    // The link's `href` is what a reloaded page and a middle-click get. A reader who
    // arrived by navigating gets `history.back()` instead, so #276's restoration runs and
    // the rails they left come back where they were.
    expect(BACK_BAR).toContain("walkScreenBack(");
    expect(readFileSync("app/screen-change.ts", "utf8")).toContain("history.back()");
    expect(BACK_BAR).toContain("preventDefault()");
  });

  it("draws the label the rule gives it rather than one of its own", () => {
    // The chevron is the bar's; the word after it is the rule's. A hard-coded name here
    // is the whole of the complaint #292 answers, and it would read as a working link.
    expect(BACK_BAR).toContain("backOrigin(");
    expect(BACK_BAR).toContain("‹ {label}");
  });
});

/**
 * ── Is a press a re-press? — issue #323 ───────────────────────────────────────────────
 *
 * `isTabRepress` is the pure decision `use-up-next-repress.ts` binds to a click: whether
 * the reader pressing `href` is already standing on it. It is built on `isCurrentRoute`
 * rather than a second copy of its rule, so the two properties below are really one — a
 * re-press is exactly `isCurrentRoute`'s own "current" — asserted here in the tab's own
 * words rather than through the routing rule's.
 */
/**
 * ── The six surfaces that mount and may unmount fast — issue #333 ────────────────────
 *
 * `app/motion.ts`'s dividing line: what a finger can interrupt gets a transition, what it
 * cannot gets a keyframe. These six can all be cut short mid-arrival by the reader's own
 * press (Escape, the backdrop, Cancel, Dismiss, Done), so they get `@starting-style` with
 * `transition-behavior: allow-discrete` in `app/globals.css` instead of `rise-in`, the
 * keyframe every other surface keeps.
 */
const MARK_UP_TO_DIALOG = readFileSync(
  "app/(signed-in)/library/mark-up-to-dialog.tsx",
  "utf8",
);
const DELETE_LIST_DIALOG = readFileSync("app/(signed-in)/lists/delete-list-dialog.tsx", "utf8");
const WATCH_MENU = readFileSync("app/(signed-in)/library/watch-menu.tsx", "utf8");
const OFFLINE_BANNER = readFileSync("errors/offline-banner.tsx", "utf8");
const WRITE_FAILURE_TOAST = readFileSync("errors/write-failure-toast.tsx", "utf8");
const WRITE_FAILURE_STORE = readFileSync("errors/write-failure.ts", "utf8");
const SELECTION_ACTION_BAR = readFileSync(
  "app/(signed-in)/library/selection-action-bar.tsx",
  "utf8",
);

const SIX_SURFACES = [
  ["mark-up-to-dialog.tsx", MARK_UP_TO_DIALOG, "dialog-transition"],
  ["delete-list-dialog.tsx", DELETE_LIST_DIALOG, "dialog-transition"],
  ["watch-menu.tsx", WATCH_MENU, "dialog-transition"],
  ["offline-banner.tsx", OFFLINE_BANNER, "offline-banner-transition"],
  ["write-failure-toast.tsx", WRITE_FAILURE_TOAST, "write-failure-toast-transition"],
  ["selection-action-bar.tsx", SELECTION_ACTION_BAR, "selection-action-bar-transition"],
] as const;

const TRANSITION_UTILITIES = [
  "dialog-transition",
  "offline-banner-transition",
  "selection-action-bar-transition",
  "write-failure-toast-transition",
] as const;

describe("the six fast-mounting surfaces get a transition, not the arrival keyframe", () => {
  it("wires each surface to its own transition utility", () => {
    for (const [label, source, utility] of SIX_SURFACES) {
      expect(source, label).toContain(utility);
    }
  });

  it("draws none of the six with rise-in, stagger-rise or the arrive keyframe utilities", () => {
    for (const [label, source] of SIX_SURFACES) {
      expect(source, label).not.toMatch(/\brise-in\b/);
      expect(source, label).not.toMatch(/\bstagger-rise\b/);
      expect(source, label).not.toMatch(/(^|[^-])\barrive(-panel)?\b/);
    }
  });

  it("declares every transition utility in app/globals.css, off the timing ramp", () => {
    for (const utility of TRANSITION_UTILITIES) {
      const declaration = GLOBALS.match(new RegExp(`@utility ${utility} \\{[\\s\\S]*?\\n\\}`));
      expect(declaration, `@utility ${utility} not found`).not.toBeNull();
      const body = declaration![0];
      expect(body, utility).toContain("var(--dur-");
      // Every raw millisecond/second value inside the utility's own block, once every
      // `var(...)` reference is stripped out — the same check `duration-on-the-ramp.mjs`
      // makes for class names and style objects, applied here to the one place this
      // ticket writes CSS by hand instead of a class name.
      expect(body.replace(/var\([^)]*\)/g, ""), utility).not.toMatch(/\b\d+(\.\d+)?m?s\b/);
    }
  });

  it("gives each surface a starting style to transition in from", () => {
    for (const utility of TRANSITION_UTILITIES) {
      expect(GLOBALS, utility).toMatch(
        new RegExp(`@starting-style\\s*\\{[\\s\\S]*?\\.${utility}`),
      );
    }
  });

  it("defers the discrete display and overlay swap with allow-discrete", () => {
    // The dialogs and the banner/action-bar toggle `display` (natively via `open`, or via
    // `data-open`) rather than being unmounted in place, so both need the property in the
    // transition list with `allow-discrete` or the browser drops to `none` in one frame.
    expect(GLOBALS).toMatch(/overlay var\(--dur-\w+\) var\(--ease-[\w-]+\) allow-discrete/);
    expect(GLOBALS).toMatch(
      /display var\(--dur-fast\) var\(--ease-out-quart\) allow-discrete/,
    );
    expect(GLOBALS).toMatch(/display var\(--dur-slow\) var\(--ease-press\) allow-discrete/);
  });

  it("leaves the write-failure toast with no timer anywhere near it", () => {
    expect(WRITE_FAILURE_TOAST).not.toMatch(/setTimeout/);
    expect(WRITE_FAILURE_STORE).not.toMatch(/setTimeout/);
  });

  it("keeps raise/resolve/dismiss/standing exactly as they were", () => {
    expect(WRITE_FAILURE_STORE).toMatch(/raise\(lost\)/);
    expect(WRITE_FAILURE_STORE).toContain("dismiss: remove,");
    expect(WRITE_FAILURE_STORE).toContain("standing: () => raised.some(");
  });

  it("still shows and hides the offline banner and the action bar off existing state", () => {
    // Neither component gained a new prop, state or handler for this — `data-open` reads
    // off the same booleans (`connectivity`'s state, `selecting`) each already computed.
    expect(OFFLINE_BANNER).toContain('data-open={state === "online" ? undefined : "true"}');
    expect(SELECTION_ACTION_BAR).toContain('data-open={selecting ? "true" : undefined}');
  });

  it("drops travel under reduced motion but keeps every one of the six eventful", () => {
    const reducedBlocks = GLOBALS.match(
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}\n/g,
    )!.join("\n");
    for (const utility of TRANSITION_UTILITIES) {
      expect(reducedBlocks, utility).toContain(utility);
    }
    expect(reducedBlocks).toMatch(/transform:\s*none/);
  });

  it("leaves the grid stagger a keyframe, untouched", () => {
    expect(GLOBALS).toContain("@utility stagger-rise");
    expect(GLOBALS).toMatch(/@utility stagger-rise \{[\s\S]*?animation: rise-in/);
  });
});

describe("whether a press is a re-press of the tab already showing", () => {
  it("is a re-press when the reader is already exactly there", () => {
    expect(isTabRepress("/up-next", "/up-next")).toBe(true);
  });

  it("is a re-press from anything pushed under the destination too", () => {
    // The same prefix rule `isCurrentRoute` already applies for "current" styling — a
    // second, disagreeing rule here would be the drift its own docblock warns about.
    expect(isTabRepress("/up-next/anything", "/up-next")).toBe(true);
  });

  it("is not a re-press of a tab the reader is not on", () => {
    expect(isTabRepress("/library", "/up-next")).toBe(false);
  });

  it("is not a re-press by bare prefix — a section is not every address near it", () => {
    expect(isTabRepress("/up-nextish", "/up-next")).toBe(false);
  });

  it("agrees with isCurrentRoute for every sample the routing suite already covers", () => {
    for (const previous of ORIGIN_SAMPLES) {
      for (const destination of ["/up-next", "/coming-up", "/library", "/search"]) {
        expect(isTabRepress(previous, destination)).toBe(isCurrentRoute(previous, destination));
      }
    }
  });
});

/**
 * ── Both progress bars follow the mark — issue #335 ──────────────────────────────────
 *
 * The state already updates at the sweep's settle (`seasonWatchProgress` recomputes on the
 * watched count), so the only thing missing was a transition on the fill. #335 put it on
 * `width`; issue #407 moved it to a slide, because handoff §11.4 never animates a size.
 * A slide, never a scale: the fill is the clipped track's full width moved left, so its
 * rounded end stays round where a `scaleX` would flatten it.
 */
const POSTER_PROGRESS_BAR = readFileSync("app/poster-progress-bar.tsx", "utf8");
const TITLE_HERO = readFileSync("app/(signed-in)/library/title-hero.tsx", "utf8");

describe("both progress bars follow the mark instead of jumping after it", () => {
  it("declares a transform transition off the duration ramp, not a raw literal", () => {
    for (const [label, source] of [
      ["poster-progress-bar.tsx", POSTER_PROGRESS_BAR],
      ["title-hero.tsx", TITLE_HERO],
    ] as const) {
      expect(source, `${label} has no transform transition`).toMatch(/transition-transform/);
      expect(source, `${label} times it off a raw literal instead of the ramp`).toMatch(
        /duration-\[var\(--dur-[a-z]+\)\]/,
      );
    }
  });

  it("slides the fill, never sizes or scales it", () => {
    for (const [label, source] of [
      ["poster-progress-bar.tsx", POSTER_PROGRESS_BAR],
      ["title-hero.tsx", TITLE_HERO],
    ] as const) {
      expect(source, `${label} animates the fill's width`).not.toMatch(/transition-\[width\]/);
      expect(source, `${label} scales the fill`).not.toMatch(/scaleX\(|transition-\[scale\]/);
      expect(source, `${label} slides the fill`).toMatch(/translateX\(/);
    }
  });

  it("still reaches its new value under reduced motion, because the mark must survive", () => {
    // The established shape for this preference is to collapse the duration rather than remove the property: the fill
    // still lands on its new value, it just does not travel to get there.
    const reduced = GLOBALS.match(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\n\}/g,
    )!.join("\n");
    expect(reduced).toMatch(/\.progress-fill\s*\{[^}]*transition-duration:\s*1ms/);

    for (const [label, source] of [
      ["poster-progress-bar.tsx", POSTER_PROGRESS_BAR],
      ["title-hero.tsx", TITLE_HERO],
    ] as const) {
      expect(source, `${label} never wears the class the reduced-motion rule targets`).toMatch(
        /progress-fill/,
      );
    }
  });
});

/**
 * ── The rows displaced during a reorder get a spring — issue #337 ────────────────────
 *
 * `reorderable-title-list.tsx` used to close the gap a drag opens with a hand-written CSS
 * transition (`transform var(--dur-fast) ease`), which restarts from a standstill whenever
 * the drag reverses mid-gesture — the one surface in the app that moved under a finger on
 * anything but a spring. The fix is `app/motion.ts`'s own interruptible spring: the
 * displaced rows are `m.li` from `motion/react-m`, animated by Motion's `animate` prop
 * rather than by a CSS transition, so a target that changes mid-flight carries velocity
 * into the new one instead of restarting from rest. The dragged row's own tracking is
 * untouched — it still writes `transform` directly, the one value `shiftFor` never moves
 * for the row it belongs to, so it never competes with Motion for the same property.
 */
const REORDERABLE_TITLE_LIST = readFileSync(
  "app/(signed-in)/lists/[listId]/reorderable-title-list.tsx",
  "utf8",
);
const LIST_TITLE_ROW = readFileSync("app/(signed-in)/lists/[listId]/list-title-row.tsx", "utf8");

/** Block comments stripped, so a docblock's prose about the literal this ticket removed
 *  (quoted for the reader in backticks) cannot be mistaken for the literal surviving in
 *  code. */
function withoutComments(source: string): string {
  return source.replace(/\/\*\*[\s\S]*?\*\//g, "");
}

describe("the rows making way for a dragged row get a spring", () => {
  it("carries the row through Motion's mini component, not a bare <li>", () => {
    expect(LIST_TITLE_ROW).toContain('from "motion/react-m"');
    expect(LIST_TITLE_ROW).toMatch(/<m\.li\b/);
    expect(withoutComments(LIST_TITLE_ROW)).not.toMatch(/<li\b/);
  });

  it("animates the displaced rows on the motion module's own spring", () => {
    expect(LIST_TITLE_ROW).toMatch(/import \{ smooth \} from "@\/app\/motion"/);
    expect(LIST_TITLE_ROW).toMatch(/animate=\{[^}]*shift[^}]*\}/);
    expect(LIST_TITLE_ROW).toMatch(/transition=\{smooth\}/);
  });

  it("leaves no hand-written duration or easing literal in the reorder list", () => {
    for (const [label, source] of [
      ["reorderable-title-list.tsx", REORDERABLE_TITLE_LIST],
      ["list-title-row.tsx", LIST_TITLE_ROW],
    ] as const) {
      const code = withoutComments(source);
      expect(code, label).not.toMatch(/transition:\s*["'`]transform/);
      expect(code, label).not.toMatch(/\bease\b/);
    }
  });

  it("keeps the dragged row's own tracking a direct pointer read, unchanged", () => {
    expect(REORDERABLE_TITLE_LIST).toContain(
      "transform: `translateY(${dragState.translateY}px)`",
    );
  });

  it("reports no duration-ramp lint violation in either file", async () => {
    const eslint = new ESLint();
    const results = await eslint.lintFiles([
      "app/(signed-in)/lists/[listId]/reorderable-title-list.tsx",
      "app/(signed-in)/lists/[listId]/list-title-row.tsx",
    ]);
    const ruleIds = results.flatMap((result) => result.messages.map((message) => message.ruleId));
    expect(ruleIds).not.toContain("mediasafe/duration-on-the-ramp");
  });

  it("adds no reduced-motion branch of its own — MotionConfig's is the only one", () => {
    expect(REORDERABLE_TITLE_LIST).not.toMatch(/prefers-reduced-motion|useReducedMotion/);
    expect(LIST_TITLE_ROW).not.toMatch(/prefers-reduced-motion|useReducedMotion/);
  });
});

/**
 * ── The selection swap, and the guarantee that moves onto `inert` — issue #334 ───────
 *
 * Until this ticket `:root[data-selecting] .phone-tab-bar` was a single `display: none`,
 * an instant cut against the action bar's own transition. The tab bar now fades and rises
 * the way the six surfaces above do, and `display: none` lands at the *end* of that fade
 * instead of *being* the whole of it — so the accessibility guarantee that used to ride on
 * `display` alone moves to `tab-bar.tsx`, off the same `data-selecting` attribute the CSS
 * reacts to.
 */
describe("the tab bar crosses with the action bar instead of cutting, and inert carries the guarantee", () => {
  const restingBlock = GLOBALS.match(/\n\.phone-tab-bar \{[\s\S]*?\n\}/)![0];
  const selectingBlock = GLOBALS.match(
    /:root\[data-selecting\] \.phone-tab-bar \{[\s\S]*?\n\}/,
  )![0];

  it("still hides at rest behind data-selecting", () => {
    expect(selectingBlock).toMatch(/display:\s*none;/);
  });

  it("transitions opacity, transform and display off the timing ramp, not a raw literal", () => {
    for (const block of [restingBlock, selectingBlock]) {
      expect(block).toContain("var(--dur-");
      expect(block.replace(/var\([^)]*\)/g, "")).not.toMatch(/\b\d+(\.\d+)?m?s\b/);
    }
  });

  it("defers display with allow-discrete on both halves of the swap", () => {
    // Arriving back is the slow, confident half — shared with the six surfaces' own
    // arrival — and leaving is the fast, impatient half shared with their own close.
    expect(restingBlock).toMatch(
      /display var\(--dur-slow\) var\(--ease-press\) allow-discrete/,
    );
    expect(selectingBlock).toMatch(
      /display var\(--dur-fast\) var\(--ease-out-quart\) allow-discrete/,
    );
  });

  it("gives the tab bar a starting style to rise back in from", () => {
    expect(GLOBALS).toMatch(/@starting-style\s*\{\s*\.phone-tab-bar\s*\{/);
  });

  it("drops travel under reduced motion but keeps the swap eventful", () => {
    const reducedBlocks = GLOBALS.match(
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}\n/g,
    )!.join("\n");
    expect(reducedBlocks).toContain(".phone-tab-bar");
    // `display: none` and the fade itself are untouched — only travel drops, never the
    // event, the same contract the six surfaces above and the progress fills keep.
    expect(reducedBlocks).toMatch(/\.phone-tab-bar[^{]*\{[^}]*transform:\s*none/);
  });

  it("carries the accessibility guarantee itself, off the same attribute the CSS reacts to", () => {
    expect(TAB_BAR).toMatch(
      /import \{[^}]*SELECTING_ATTRIBUTE[^}]*\} from "\.\/phone-bar"/,
    );
    expect(TAB_BAR).toContain("MutationObserver");
    expect(TAB_BAR).toMatch(/\.inert\s*=\s*document\.documentElement\.hasAttribute\(\s*SELECTING_ATTRIBUTE\s*\)/);
  });

  it("shares the attribute name with the action bar rather than a second string literal", () => {
    expect(SELECTION_ACTION_BAR).toMatch(
      /import \{[^}]*SELECTING_ATTRIBUTE[^}]*\} from "@\/app\/phone-bar"/,
    );
    expect(SELECTION_ACTION_BAR).not.toContain('"data-selecting"');
  });
});

/**
 * Settings is inside You — the UI overhaul. It is reached from You alone, so a reader in
 * it keeps You marked on the bar, and its back bar names You rather than Up next.
 */
describe("Settings belongs to You", () => {
  it("marks You current anywhere in Settings", () => {
    expect(isCurrentRoute("/settings", "/you")).toBe(true);
    expect(isCurrentRoute("/settings/delete-account", "/you")).toBe(true);
    expect(isCurrentRoute("/settings", "/library")).toBe(false);
    // Not by bare prefix, here either.
    expect(isCurrentRoute("/settingsx", "/you")).toBe(false);
  });

  it("leaves Settings by a bar that names You", () => {
    const settings = readFileSync("app/(signed-in)/settings/page.tsx", "utf8");
    // Round since Charcoal (#405, handoff §8.9) — still the same bar, still naming You.
    expect(settings).toContain("<BackBar origin={YOU} round />");
    expect(readFileSync("app/(signed-in)/settings/settings-heading.tsx", "utf8")).toContain(
      'export const YOU = { label: "You", destination: "/you" } as const;',
    );
  });
});
