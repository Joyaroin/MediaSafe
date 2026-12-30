/**
 * The title hero's poster measure, on the element that is the flex item — shared by the
 * hero (`title-hero.tsx`) and its pending frame (`titles/[entryId]/pending-poster.tsx`).
 *
 * It was two literals with a comment saying they must move together, and they had not:
 * the frame drew the poster at `w-[34%] max-w-[140px]` against the hero's `108px`, so a
 * poster that morphed in from a list jumped a second time when the read resolved (UI
 * overhaul). One constant is what keeps the two the same size.
 */
export const HERO_POSTER_MEASURE = "w-[108px] shrink-0 lg:w-[200px]";

/** The `width` the hero's `Poster` is given, at both screen sizes: its artwork's file and, with
 *  none, the size of its initials. */
export const HERO_POSTER_WIDTH = 200;

/**
 * The head of a title's page and of its loading screen is one grid cell that the poster and the
 * words share: the poster hangs from its top and the words sit at its foot. So the poster's
 * place depends on the width of the screen alone, and the words' box can be as wide as the row.
 * The offsets are in `px`, so a larger browser font does not move the poster either.
 */
export const HERO_POSTER_PLACE =
  "col-start-1 row-start-1 self-start justify-self-start ml-gutter mt-[164px] lg:ml-10 lg:mt-[184px]";

/** The words' own box: the row's full width, at its foot, padded past the poster. */
export const HERO_WORDS_PLACE =
  "col-start-1 row-start-1 min-w-0 self-end pl-[calc(var(--spacing-gutter)+108px+1rem)] pr-gutter lg:pl-[272px] lg:pr-10";
