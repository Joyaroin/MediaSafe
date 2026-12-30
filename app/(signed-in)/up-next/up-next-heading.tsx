/**
 * Tonight's heading and the reader's own date under it (issue #766, spec #722 §1), above
 * the pick's card. The failed screen draws it without a date: it has no reader's time zone.
 *
 * It said *Up next* until Charcoal slice 5 (issue #399) renamed the destination; *Up next*
 * is still the label on the episode a show is waiting on (`CONTEXT.md`).
 *
 * Shared with the failed state, so a failed read still reads as *Tonight, which did not
 * load* rather than a bare error on a blank page. Spacing is the caller's.
 *
 * `tabIndex` so focus can be put on it, from a card with no successor
 * (`tonight-arrivals.tsx`); it is in no tab order.
 */
export function UpNextHeading({ date }: { date?: string }) {
  return (
    <>
      <h1 tabIndex={-1} className="screen-title text-screen text-text">
        Tonight
      </h1>
      {date === undefined ? null : <p className="mt-1 text-meta text-dim">{date}</p>}
    </>
  );
}

/** `2026-12-30` → `Wednesday 30 December`. The day is already the reader's, so it is read
 *  and written in UTC. */
export function headingDate(day: string): string {
  const at = new Date(`${day}T00:00:00Z`);
  const part = (format: Intl.DateTimeFormatOptions) =>
    at.toLocaleDateString("en-GB", { ...format, timeZone: "UTC" });
  return `${part({ weekday: "long" })} ${part({ day: "numeric", month: "long" })}`;
}
