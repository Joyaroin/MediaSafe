/**
 * How many Not started shows Tonight's group holds — issue #551, the spec's "up to three".
 */
export const NOT_STARTED_ON_TONIGHT = 3;

/**
 * How many the page asks `cachedNotStartedShows` for — issue #765: the newest 48, which
 * Tonight's pick and shelf will choose from (spec #722 §7). Always asked, so there is one
 * cache entry per account and day.
 */
export const NOT_STARTED_POOL_SIZE = 48;
