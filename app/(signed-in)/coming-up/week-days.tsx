import { PosterBlock } from "@/app/skeleton";
import { Poster } from "@/app/poster";
import { calendarDay, type TimelineRow } from "../up-next/upcoming-grouping";
import { DayPress } from "./day-press";

/**
 * The next 7 days across the top of Coming up (spec #722, section 11; issue #775). A day
 * shows its weekday (*Today* for the first), its number, the posters of its first rows, and
 * how many more it has. A day with something on it is a button (`day-press.tsx`); a day
 * with nothing is words alone, with no fill.
 *
 * **It counts nothing of its own.** The rows are the ones the list draws, handed in by
 * `page.tsx`, and a day's count is how many of them are dated on it. `today` is handed in for
 * the same reason: no clock is read here.
 */
export function WeekDays({
  rows,
  today,
}: {
  rows: readonly TimelineRow[];
  /** The reader's own day, `YYYY-MM-DD`, from `page.tsx`. */
  today: string;
}) {
  // With no rows the list says so (`upcoming-nothing.tsx`), and there are no days to draw.
  if (rows.length === 0) return null;

  const now = calendarDay(today);

  return (
    <ol aria-label="The next 7 days" className={STRIP}>
      {Array.from({ length: DAYS }, (_, ahead) => {
        const date = new Date((now + ahead) * 86_400_000);
        const day = date.toISOString().slice(0, 10);
        const on = rows.filter((row) => row.day === day);
        const isToday = ahead === 0;
        const spoken = [
          isToday ? "Today, " : "",
          `${inWords(date, "weekday", "long")} ${date.getUTCDate()} `,
          inWords(date, "month", "long"),
          `, ${countInWords(on.length)}`,
        ].join("");
        const face = (
          <>
            <span className={WEEKDAY}>{isToday ? "Today" : inWords(date, "weekday", "short")}</span>
            <span className={NUMBER} data-numeric>
              {date.getUTCDate()}
            </span>
            <span className={POSTERS}>
              {on.length === 0 ? (
                <span className={`aspect-[2/3] ${POSTER_WIDTH}`} />
              ) : (
                on.slice(0, 2).map((row, index) => (
                  <Poster
                    key={row.key}
                    posterPath={row.posterPath}
                    name={row.titleName}
                    width={40}
                    aboveFold
                    className={`${POSTER_WIDTH} [--poster-radius:var(--radius-1)] ${index === 1 ? "hidden lg:block" : ""}`}
                  />
                ))
              )}
            </span>
            {/* A phone draws one poster and a computer two, so each counts its own rest. */}
            <span className={MORE} data-numeric>
              {on.length > 1 ? <span className="lg:hidden">{`+${on.length - 1}`}</span> : null}
              {on.length > 2 ? <span className="hidden lg:inline">{`+${on.length - 2}`}</span> : null}
            </span>
          </>
        );
        const edge = isToday ? TODAY_EDGE : "hair-line";

        return (
          <li key={day} className={CELL}>
            {on.length === 0 ? (
              <div className={`${FRAME} ${edge}`}>
                <span className="sr-only">{spoken}</span>
                <span aria-hidden="true" className="contents">
                  {face}
                </span>
              </div>
            ) : (
              <DayPress day={day} label={spoken} className={`${FRAME} ${edge} quiet-fill pressable`}>
                {face}
              </DayPress>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * The same 7 frames while the dates are read, so the list does not move when they arrive:
 * each holds its lines and its poster at the sizes a day draws them.
 */
export function WeekDaysLoading() {
  return (
    <div aria-hidden="true" className={`route-pending-hold ${STRIP}`}>
      {Array.from({ length: DAYS }, (_, ahead) => (
        <div key={ahead} data-week-day className={CELL}>
          <div className={`${FRAME} hair-line`}>
            <span className={WEEKDAY}>{NO_BREAK_SPACE}</span>
            <span className={NUMBER}>{NO_BREAK_SPACE}</span>
            <span className={POSTERS}>
              <PosterBlock className={POSTER_WIDTH} />
            </span>
            <span className={MORE} />
          </div>
        </div>
      ))}
    </div>
  );
}

const DAYS = 7;

/** A line with nothing to read on it, as tall as one with words. */
const NO_BREAK_SPACE = "\u00a0";

/**
 * 7 equal columns as wide as the list under them. Each is a container, so a day's words
 * stop growing with the browser's font where the column can't hold them: all 7 fit at 320.
 */
const STRIP = "grid grid-cols-7 gap-[4px] px-gutter pt-3 pb-1 lg:max-w-3xl lg:gap-2";
/** A cell is a stacking context, so the focused one is raised: its ring reaches past the gap,
 *  and the next day would be drawn over it. */
const CELL = "@container relative min-w-0 focus-within:z-10";
const FRAME = "flex h-full w-full flex-col items-center rounded-[var(--radius-4)] py-2";
/** An inset line, so today's takes no room. */
const TODAY_EDGE = "shadow-[inset_0_0_0_2px_var(--color-text)]";
const WEEKDAY = "text-[length:min(var(--text-label),32cqi)] leading-snug text-dim";
const NUMBER = "bill-title text-[length:min(var(--text-bill-lg),55cqi)] text-text";
const POSTERS = "mt-1.5 flex w-full items-start justify-center gap-[4px] px-[3px]";
const POSTER_WIDTH = "w-full max-w-8 shrink-0 lg:w-[calc(50%-2px)] lg:max-w-10";
const MORE = "mt-1 h-[1lh] text-[length:min(var(--text-label),32cqi)] leading-snug text-text";

function inWords(date: Date, part: "weekday" | "month", length: "short" | "long"): string {
  return date.toLocaleDateString("en-GB", { [part]: length, timeZone: "UTC" });
}

function countInWords(count: number): string {
  if (count === 0) return "no titles";
  return count === 1 ? "1 title" : `${count} titles`;
}
