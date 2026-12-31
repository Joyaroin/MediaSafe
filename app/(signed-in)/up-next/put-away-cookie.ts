export const PUT_AWAY_COOKIE = "mediasafe.put_away";

export interface PutAwayEntry {
  readonly id: string;
  readonly until: number;
}

export type PutAwayChange =
  | { readonly add: string }
  | { readonly remove: readonly string[] };

const LIMIT = 60;
/** An entry that ends later than this from now is ignored. A real one is at most 25 hours ahead:
 *  the next 05:00, on the day the clocks go back. The rest is room for clocks that differ. */
const FURTHEST_END_MS = 48 * 3_600_000;
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function validId(id: string): boolean {
  return id.length === 36 && ID.test(id);
}

function current(entries: Iterable<PutAwayEntry>, now: Date): PutAwayEntry[] {
  const newest = new Map<string, PutAwayEntry>();
  for (const { id, until } of entries) {
    if (!validId(id) || !Number.isInteger(until) || until <= +now) continue;
    if (until > +now + FURTHEST_END_MS) continue;
    const key = id.toLowerCase();
    newest.delete(key);
    newest.set(key, { id: key, until });
    if (newest.size > LIMIT) newest.delete(newest.keys().next().value!);
  }
  return [...newest.values()];
}

/** Read either browser cookies or the request's Cookie header. Oldest id first. */
export function readPutAway(header: string | null, now: Date): PutAwayEntry[] {
  const prefix = `${PUT_AWAY_COOKIE}=`;
  const raw = header?.split(";").map((pair) => pair.trimStart()).find((pair) => pair.startsWith(prefix));
  return current(decode(raw?.slice(prefix.length)), now);
}

/** A clock marker precedes each run of ids with the same 05:00. */
function* decode(value: string | undefined): Iterable<PutAwayEntry> {
  let until = 0;
  for (const part of value?.split(".") ?? []) {
    if (part.startsWith("~")) {
      const stamp = part.slice(1);
      until = /^[0-9a-z]{1,9}$/.test(stamp) ? Number.parseInt(stamp, 36) * 1000 : 0;
    } else {
      yield { id: part, until };
    }
  }
}

export function changePutAway(
  entries: readonly PutAwayEntry[],
  change: PutAwayChange,
  now: Date,
  zone: string,
): PutAwayEntry[] {
  if ("remove" in change) {
    const ids = new Set(change.remove);
    return current(entries, now).filter(({ id }) => !ids.has(id));
  }
  return current([...entries, { id: change.add, until: nextFive(now, zone) }], now);
}

export function writePutAway(entries: readonly PutAwayEntry[], now: Date, secure: boolean): string {
  const live = current(entries, now);
  let group = 0;
  let end = 0;
  const value: string[] = [];
  for (const { id, until } of live) {
    if (until !== group) value.push(`~${(until / 1000).toString(36)}`);
    value.push(id);
    group = until;
    end = Math.max(end, until);
  }
  return [
    `${PUT_AWAY_COOKIE}=${value.join(".")}`,
    "Path=/",
    "SameSite=Lax",
    `Expires=${new Date(end).toUTCString()}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

/** Advance the local calendar, then work out the offset on the morning that ends it. */
function nextFive(now: Date, zone: string): number {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });
  function wallTime(at: Date): number {
    const fields = Object.fromEntries(format.formatToParts(at).map(({ type, value }) => [type, +value]));
    return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second);
  }
  const day = 86_400_000;
  const local = wallTime(now);
  const midnight = Math.floor(local / day) * day;
  const morning = midnight + 5 * 3_600_000;
  function instant(wall: number): number {
    const options = [wall - day, wall + day]
      .map((sample) => wall - (wallTime(new Date(sample)) - sample))
      .sort((a, b) => a - b);
    return options.find((option) => wallTime(new Date(option)) === wall) ?? options[1];
  }
  const today = instant(morning);
  return today > +now ? today : instant(morning + day);
}
