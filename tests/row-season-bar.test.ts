import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { RowSeasonBar } from "@/app/(signed-in)/up-next/row-season-bar";

/**
 * A Tonight row's season (issue #769): the bar's fill and "N of M" come from one number.
 * That the row's number moves with a mark, a rewind and a new season is asked in a browser,
 * `tests/e2e/up-next-rows.spec.ts`.
 */
const drawn = (watched: number, released: number) => {
  const html = renderToStaticMarkup(createElement(RowSeasonBar, { progress: { watched, released } }));
  return {
    fill: /transform:([^"]*)"/.exec(html)?.[1],
    count: /data-row-count[^>]*>(.*?)<\/span>/.exec(html)?.[1].replace(/<!-- -->/g, ""),
  };
};

describe("RowSeasonBar", () => {
  it.each([
    [0, 10, "translateX(-100%)", "0 of 10"],
    [1, 10, "translateX(calc(clamp(4px, 10%, 100% - 4px) - 100%))", "1 of 10"],
    [10, 10, "translateX(0%)", "10 of 10"],
    // A show with an empty queue can have nothing aired in its season.
    [0, 0, "translateX(-100%)", "0 of 0"],
  ])("draws %i of %i", (watched, released, fill, count) => {
    expect(drawn(watched, released)).toEqual({ fill, count });
  });
});
