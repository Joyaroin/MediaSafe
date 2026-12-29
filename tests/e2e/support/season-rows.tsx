/**
 * The season bar's own server markup, for as many seasons as `up-next-season-progress.spec.ts`
 * wants on one page. Run with `tsx`, apart from Playwright, whose own JSX is not React's.
 */
import { renderToStaticMarkup } from "react-dom/server";

import { SeasonBar } from "@/app/(signed-in)/up-next/season-bar";
import type { SeasonProgress } from "@/app/(signed-in)/up-next/up-next-mark";

const seasons = JSON.parse(process.argv[2]) as SeasonProgress[];

process.stdout.write(
  JSON.stringify(
    seasons.map((progress) => renderToStaticMarkup(<SeasonBar progress={progress} joined={false} />)),
  ),
);
