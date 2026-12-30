import { describe, expect, it } from "vitest";

import { longestWordEm, titleNameSize } from "@/app/(signed-in)/library/name-size";

/**
 * A title page's name below `lg:` (issue #719): as large as lets its longest word fit beside
 * the poster, never over Title size, never under 1.625rem, and 1.625rem over 26 characters.
 * That the estimate covers the letters as drawn is `tests/e2e/type.spec.ts`'s, in a browser.
 */

const SIZED = /^clamp\(1\.625rem, calc\(100cqw \/ ([\d.]+)\), var\(--text-bill-xl\)\)$/;

/** The room beside the poster: the screen less two 22px gutters, the 108px poster and 1rem. */
const room = (width: number, font: number) => width - 152 - font;

/** What the browser makes of the rule, at a screen's width and a browser's font size. */
function sizeAt(name: string, width: number, font: number): number {
  const size = titleNameSize(name);
  if (size === "1.625rem") return 1.625 * font;
  if (size === "var(--text-bill-xl)") return 2.8 * font;
  const em = Number(SIZED.exec(size)![1]);
  return Math.min(Math.max(room(width, font) / em, 1.625 * font), 2.8 * font);
}

const NAMES = [
  "Up",
  "Severance",
  "Westworld",
  "Wednesday",
  "Mindhunter",
  "Homecoming",
  "Donaudampfschifffahrtsgesellsc",
  "Mindhunter: Homecoming Two",
  "Mindhunter: Homecoming Four",
  "Преступление и наказание",
];

describe("a title's name size", () => {
  it("is between 1.625rem and Title size, and the largest the longest word fits, everywhere", () => {
    for (const font of [9, 12, 16, 20, 26, 32]) {
      for (let width = 320; width < 1024; width += 1) {
        for (const name of NAMES) {
          const size = sizeAt(name, width, font);
          const what = `${name}, ${width} wide, ${font}px`;
          expect(size, what).toBeGreaterThanOrEqual(1.625 * font);
          expect(size, what).toBeLessThanOrEqual(2.8 * font);
          if ([...name].length > 26) {
            expect(size, what).toBe(1.625 * font);
          } else if (size > 1.625 * font && size < 2.8 * font) {
            expect(size * longestWordEm(name), what).toBeCloseTo(room(width, font), 6);
          }
        }
      }
    }
  });

  it("is always 1.625rem over 26 characters, and not at 26", () => {
    expect([..."Mindhunter: Homecoming Two"]).toHaveLength(26);
    expect(titleNameSize("Mindhunter: Homecoming Two")).toMatch(SIZED);
    expect([..."Mindhunter: Homecoming Four"]).toHaveLength(27);
    expect(titleNameSize("Mindhunter: Homecoming Four")).toBe("1.625rem");
    /* Short words alone would fit at any size. */
    expect(titleNameSize("a ".repeat(2000))).toBe("1.625rem");
  });

  it("counts the characters the page shows, not the spaces round and between them", () => {
    expect(titleNameSize("  Mindhunter:   Homecoming  Two ")).toBe(
      titleNameSize("Mindhunter: Homecoming Two"),
    );
  });

  it("is sized by the widest word, not by the whole name", () => {
    expect(longestWordEm("I am Mindhunter or so")).toBe(longestWordEm("Mindhunter"));
    /* Fewer letters, wider word. */
    expect(longestWordEm("illicit WOMAN")).toBe(longestWordEm("WOMAN"));
  });

  it("gives a name with no letters Title size", () => {
    for (const name of ["", "   ", "\n\t"]) {
      expect(titleNameSize(name)).toBe("var(--text-bill-xl)");
    }
    for (const name of ["****", "<>"]) {
      expect(sizeAt(name, 390, 16)).toBe(2.8 * 16);
    }
  });

  it("counts a letter it doesn't know as wide, and an accented one as its letter", () => {
    expect(longestWordEm("Щ")).toBeGreaterThan(longestWordEm("W") - 0.01);
    expect(longestWordEm("ЩЩЩ")).toBeCloseTo(3 * longestWordEm("Щ"), 2);
    expect(longestWordEm("🎬🎬")).toBe(longestWordEm("ЩЩ"));
    expect(longestWordEm("Amélie")).toBe(longestWordEm("Amelie"));
    /* The same name written as letters and combining marks. */
    expect(longestWordEm("Amélie".normalize("NFD"))).toBe(longestWordEm("Amélie"));
    expect(titleNameSize("é".normalize("NFD").repeat(26))).toMatch(SIZED);
  });

  it("splits where the browser may break, and nowhere it may not", () => {
    expect(longestWordEm("Spider-Man")).toBe(longestWordEm("Spider-"));
    expect(longestWordEm("Alien—Romulus")).toBe(longestWordEm("Romulus"));
    /* One letter before the hyphen, or a digit after it: kept whole. */
    expect(longestWordEm("X-Men")).toBeGreaterThan(longestWordEm("Men"));
    expect(longestWordEm("Catch-22")).toBeGreaterThan(longestWordEm("Catch-"));
    /* A space that doesn't break. */
    expect(longestWordEm("Toy\u00A0Story")).toBeGreaterThan(longestWordEm("Story"));
    /* Chinese and Japanese break between any two characters. */
    expect(longestWordEm("千と千尋の神隠し")).toBe(longestWordEm("神"));
    /* Korean is kept to its words (`title-hero.tsx`). */
    expect(longestWordEm("오징어 게임")).toBe(longestWordEm("오징어"));
  });
});
