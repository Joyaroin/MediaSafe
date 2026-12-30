import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  WatchCredit,
  WhereToWatchLine,
  castHeading,
  Credits,
} from "@/app/(signed-in)/library/title-credits";
import { WHERE_TO_WATCH_FAILURE } from "@/app/(signed-in)/library/live-fact-copy";
import type { Phase } from "@/app/(signed-in)/library/retry-answer";
import { ERROR_RECOVERY_COMPACT } from "@/errors/recovery-buttons";
import type { WhereToWatch } from "@/tmdb/live-facts";

/**
 * The server markup of the title page's cast and *Where to watch* (#701, #714). What a
 * browser adds — a picture that fails, the presses, the sideways scrolling, how tall the line
 * is — is `tests/e2e/title-credits.spec.ts`.
 */

const NAMES = [
  "Edward Norton",
  "Brad Pitt",
  "Helena Bonham Carter",
  "Meat Loaf",
  "Jared Leto",
  "Zach Grenier",
  "Eion Bailey",
  "Christina Cabot",
];

const castOf = (photo: (i: number) => string | null) =>
  NAMES.map((name, i) => ({ id: i + 1, name, character: `Role ${i}`, profilePath: photo(i) }));

const crew = [{ id: 100, name: "David Fincher", job: "Director" }];

const cast = (
  credit: Parameters<typeof Credits>[0]["credit"],
  kind: Parameters<typeof Credits>[0]["kind"] = "show",
) => renderToStaticMarkup(createElement(Credits, { credit, kind }));

const line = (phase: Phase<WhereToWatch>) =>
  renderToStaticMarkup(createElement(WhereToWatchLine, { phase }));

const answer = (
  count: number,
  rentOrBuy = false,
  logo: (i: number) => string | null = (i) => `/logo${i}.jpg`,
): Phase<WhereToWatch> => ({
  kind: "loaded",
  value: {
    rentOrBuy,
    services: Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      name: `Service ${i + 1}`,
      logoPath: logo(i),
    })),
  },
});

const services = (count: number, logo?: (i: number) => string | null) =>
  line(answer(count, false, logo));

/** The line's own opening tag: what every state is drawn in. */
const frame = (markup: string) => markup.match(/<div role="group"[^>]*>/)![0].replace(/ aria-labelledby="[^"]*"/, "");

const count = (markup: string, piece: RegExp) => markup.match(piece)?.length ?? 0;
const images = (markup: string) => markup.match(/<img[^>]*>/g) ?? [];

describe("the cast", () => {
  it("draws a lazy face for each of eight with a photo, under the director", () => {
    const markup = cast({ crew, cast: castOf((i) => `/face${i}.jpg`) });

    expect(count(markup, /<li/g)).toBe(8);
    expect(images(markup)).toHaveLength(8);
    images(markup).forEach((img, i) => {
      expect(img).toContain(`src="https://image.tmdb.org/t/p/w185/face${i}.jpg"`);
      expect(img).toContain('loading="lazy"');
      expect(img).toContain('alt=""');
      expect(img).toContain('aria-hidden="true"');
    });
    expect(markup).not.toContain("data-initials");
    for (const name of NAMES) expect(markup).toContain(name);
    expect(markup).toContain("Role 7");
    expect(markup.indexOf("David Fincher (Director)")).toBeGreaterThan(-1);
    expect(markup.indexOf("David Fincher (Director)")).toBeLessThan(markup.indexOf("<ol"));
  });

  it("draws initials for each of eight without a photo", () => {
    const markup = cast({ crew, cast: castOf(() => null) });

    expect(images(markup)).toHaveLength(0);
    expect(count(markup, /data-initials/g)).toBe(8);
    expect(markup).toContain(">EN<");
    expect(markup).toContain(">HBC<");
  });

  it("draws no role line where TMDB has no character", () => {
    const one = { id: 1, name: "Brad Pitt", profilePath: null };
    const lines = (character: string | null) =>
      count(cast({ crew: [], cast: [{ ...one, character }] }), /line-clamp-2/g);

    expect(lines("Tyler Durden")).toBe(2);
    expect(lines(null)).toBe(1);
  });

  it("names the crew alone when there is no cast", () => {
    const markup = cast({ crew, cast: [] });

    expect(markup).toContain("David Fincher (Director)");
    expect(markup).not.toContain("<ol");
    expect(markup).not.toContain("Nothing listed");
  });

  it("says nothing is listed when there is neither", () => {
    expect(cast({ crew: [], cast: [] })).toContain("Nothing listed.");
  });
});

describe("where to watch", () => {
  const STATES: [string, Phase<WhereToWatch>][] = [
    ["loading", { kind: "loading" }],
    ["failed", { kind: "failed", reference: "a".repeat(32) }],
    ["failed with no reference", { kind: "failed", reference: null }],
    ["neither streamed nor sold", answer(0)],
    ["rent or buy only", answer(0, true)],
    ...[1, 3, 4, 8].map((n): [string, Phase<WhereToWatch>] => [`${n} services`, answer(n)]),
  ];

  it.each(STATES)("is one 44px line that never wraps: %s", (_, phase) => {
    const markup = line(phase);

    expect(frame(markup)).toBe(frame(line({ kind: "loading" })));
    const classes = frame(markup).match(/class="([^"]*)"/)![1]!.split(" ");
    expect(classes).toEqual(
      expect.arrayContaining(["h-11", "overflow-x-auto", "overflow-y-hidden", "whitespace-nowrap"]),
    );
    expect(markup).not.toMatch(/flex-wrap|line-clamp|whitespace-normal/);
    expect(markup).toMatch(/<h2[^>]*class="sr-only"[^>]*>Where to watch<\/h2>/);
  });

  it("holds a grey logo and a grey bar while it loads, and is named for a screen reader", () => {
    const markup = line({ kind: "loading" });

    expect(count(markup, /pending-bar/g)).toBe(2);
    expect(markup).toMatch(/<div role="status"[^>]*><span class="sr-only">Where to watch<\/span>/);
    expect(markup).not.toContain("Watch on");
  });

  it("says it is not streaming only where nothing is listed at all", () => {
    expect(services(0)).toContain("Not streaming in Canada");
    expect(services(0)).not.toContain("Rent or buy only");
    expect(line(answer(0, true))).toContain("Rent or buy only");
    expect(line(answer(0, true))).not.toContain("Not streaming");
    for (const markup of [services(0), line(answer(0, true))]) {
      expect(markup).not.toContain("Watch on");
      expect(markup).not.toContain("<li");
      expect(markup).not.toContain("<button");
    }
  });

  it("says nothing of renting or buying beside a service", () => {
    const markup = line(answer(1, true));

    expect(markup).toContain("Service 1");
    expect(markup).not.toContain("Rent or buy only");
  });

  it.each([
    { total: 1, shown: 1, more: null },
    { total: 3, shown: 3, more: null },
    { total: 4, shown: 3, more: "1 more" },
    { total: 8, shown: 3, more: "5 more" },
  ])("shows $shown of $total services", ({ total, shown, more }) => {
    const markup = services(total);

    expect(markup).toContain(">Watch on<");
    expect(images(markup)).toHaveLength(shown);
    images(markup).forEach((img, i) => {
      expect(img).toContain(`src="https://image.tmdb.org/t/p/w92/logo${i}.jpg"`);
      expect(img).toContain('loading="lazy"');
      expect(img).toContain('alt=""');
      expect(img).toContain('aria-hidden="true"');
    });
    expect(markup).toContain(`Service ${shown}`);
    expect(markup).not.toContain(`Service ${shown + 1}`);
    if (more === null) expect(markup).not.toContain("<button");
    else expect(markup).toMatch(new RegExp(`<button[^>]*>${more}</button>`));
  });

  it("leaves a service with no logo its name alone, with no box", () => {
    const markup = services(2, (i) => (i === 0 ? null : "/logo.jpg"));
    const [first, second] = markup.match(/<li[^>]*>.*?<\/li>/g)!;

    expect(first).toContain("Service 1");
    expect(count(first, /<span/g)).toBe(1);
    expect(second).toContain("<img");
    expect(count(second, /<span/g)).toBe(2);
  });

  /** A failed read never looks like an answer (`AGENTS.md`). */
  it("says it did not load, with the sign, Try again and the reference, and no answer", () => {
    const reference = "b".repeat(32);
    const markup = line({ kind: "failed", reference });

    const order = [
      "data-warning-sign",
      WHERE_TO_WATCH_FAILURE,
      "Try again",
      `Reference ${reference}`,
    ].map((piece) => markup.indexOf(piece));
    expect(order.every((at) => at > -1)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(markup).toContain(ERROR_RECOVERY_COMPACT);
    expect(markup).not.toMatch(/Not streaming|Rent or buy|Watch on/);
    expect(line({ kind: "failed", reference: null })).not.toContain("Reference");
  });
});

describe("the credit for where to watch", () => {
  it("names the region and JustWatch", () => {
    expect(renderToStaticMarkup(createElement(WatchCredit))).toContain(
      "Where to watch is for Canada, from JustWatch.",
    );
  });
});

describe("the cast's heading and row", () => {
  const credit = { crew, cast: castOf(() => null) };

  it("is headed Cast only when there is no crew to name", () => {
    expect(castHeading(credit)).toBe("Cast & crew");
    expect(castHeading({ ...credit, crew: [] })).toBe("Cast");
    expect(castHeading({ crew: [], cast: [] })).toBe("Cast");
    expect(castHeading({ crew, cast: [] })).toBe("Cast & crew");
  });

  it("is a list from lg for a show, and a wrapping row for a film", () => {
    expect(cast(credit, "show")).toContain("lg:block");
    expect(cast(credit, "show")).not.toContain("lg:flex-wrap");
    expect(cast(credit, "film")).toContain("lg:flex-wrap");
    expect(cast(credit, "film")).not.toMatch(/lg:block|lg:w-auto|lg:h-14/);
  });
});
