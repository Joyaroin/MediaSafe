import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Credits, Services } from "@/app/(signed-in)/library/title-credits";

/**
 * The server markup of the title page's cast and *Where to watch* (#701). What a browser
 * adds — a picture that fails, the *more* press, the sideways row — is
 * `tests/e2e/title-credits.spec.ts`.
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

const cast = (credit: Parameters<typeof Credits>[0]["credit"]) =>
  renderToStaticMarkup(createElement(Credits, { credit }));

const services = (count: number, logo: (i: number) => string | null = (i) => `/logo${i}.jpg`) =>
  renderToStaticMarkup(
    createElement(Services, {
      providers: Array.from({ length: count }, (_, i) => ({
        id: i + 1,
        name: `Service ${i + 1}`,
        logoPath: logo(i),
      })),
    }),
  );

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
  const SOURCE = "In Canada · Data by JustWatch";

  it("says nothing is listed for none, and keeps the region and JustWatch", () => {
    const markup = services(0);

    expect(markup).toContain("Nothing listed for streaming.");
    expect(markup).toContain(SOURCE);
    expect(markup).not.toContain("<li");
    expect(markup).not.toContain("<button");
  });

  it.each([
    { total: 1, shown: 1, more: null },
    { total: 3, shown: 3, more: null },
    { total: 4, shown: 3, more: "1 more" },
    { total: 8, shown: 3, more: "5 more" },
  ])("shows $shown of $total services", ({ total, shown, more }) => {
    const markup = services(total);

    expect(images(markup)).toHaveLength(shown);
    images(markup).forEach((img, i) => {
      expect(img).toContain(`src="https://image.tmdb.org/t/p/w92/logo${i}.jpg"`);
      expect(img).toContain('loading="lazy"');
      expect(img).toContain('alt=""');
      expect(img).toContain('aria-hidden="true"');
    });
    expect(markup).toContain(`Service ${shown}`);
    expect(markup).not.toContain(`Service ${shown + 1}`);
    expect(markup).toContain(SOURCE);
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
});
