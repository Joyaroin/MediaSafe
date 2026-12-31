import { describe, expect, it } from "vitest";

import {
  changePutAway,
  readPutAway,
  writePutAway,
} from "@/app/(signed-in)/up-next/put-away-cookie";

const id = (n: number) => `fa15b0a0-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (text: string) => new Date(text);
const beforeFive = at("2026-12-31T09:59:00Z");
const five = at("2026-12-31T10:00:00Z");
const toronto = "America/Toronto";
const add = (n: number) => ({ add: id(n) });

describe("Not tonight's cookie", () => {
  it.each([
    ["America/Toronto", "2026-01-20T00:00:00-05:00", "2026-01-20T10:00:00Z"],
    ["America/Toronto", "2026-01-20T04:59:00-05:00", "2026-01-20T10:00:00Z"],
    ["America/Toronto", "2026-01-20T05:00:00-05:00", "2026-01-21T10:00:00Z"],
    ["America/Toronto", "2026-01-20T23:59:00-05:00", "2026-01-21T10:00:00Z"],
    ["America/Toronto", "2026-03-07T23:59:00-05:00", "2026-03-08T09:00:00Z"],
    ["America/Toronto", "2026-10-31T23:59:00-04:00", "2026-11-01T10:00:00Z"],
    ["Pacific/Auckland", "2026-01-20T00:00:00+13:00", "2026-01-19T16:00:00Z"],
    ["Pacific/Auckland", "2026-01-20T04:59:00+13:00", "2026-01-19T16:00:00Z"],
    ["Pacific/Auckland", "2026-01-20T05:00:00+13:00", "2026-01-20T16:00:00Z"],
    ["Pacific/Auckland", "2026-01-20T23:59:00+13:00", "2026-01-20T16:00:00Z"],
    ["Pacific/Auckland", "2026-04-04T23:59:00+13:00", "2026-04-04T17:00:00Z"],
    ["Pacific/Auckland", "2026-09-26T23:59:00+12:00", "2026-09-26T16:00:00Z"],
  ])("in %s, a press at %s lasts until %s", (zone, pressed, until) => {
    const entries = changePutAway([], add(1), at(pressed), zone);
    const cookie = writePutAway(entries, at(pressed), true);
    const expires = at(until);
    expect(cookie).toContain(`Expires=${expires.toUTCString()}`);
    expect(readPutAway(cookie, new Date(+expires - 1)).map((entry) => entry.id)).toEqual([id(1)]);
    expect(readPutAway(cookie, expires)).toEqual([]);
  });
});

describe("what is read and written", () => {
  it.each([null, "", "other=value", "mediasafe.put_away= ", "mediasafe.put_away=<****>%",
    "mediasafe.put_away=" + "x".repeat(20_000)])("ignores a missing or unusable cookie", (header) => {
    expect(readPutAway(header, beforeFive)).toEqual([]);
  });

  it("takes the newest 60 valid distinct ids, even if the input holds more", () => {
    const expiry = (Number(five) / 1000).toString(36);
    const ids = Array.from({ length: 61 }, (_, index) => id(index + 1));
    const header = `other=one; mediasafe.put_away=~${expiry}.${ids.join(".")}.****.${id(2)}.${id(61)}%0A`;
    const read = readPutAway(header, beforeFive);
    expect(read.map((entry) => entry.id)).toEqual([...ids.slice(2), id(2)]);
    const kept = changePutAway(read, add(62), beforeFive, toronto);
    expect(readPutAway(writePutAway(kept, beforeFive, false), beforeFive).map((entry) => entry.id))
      .toEqual([...ids.slice(3), id(2), id(62)]);
  });

  it("only adds ids and removes only the titles passed by the caller", () => {
    const putAway = [1, 2, 3].reduce(
      (entries, n) => changePutAway(entries, add(n), beforeFive, toronto),
      readPutAway(null, beforeFive),
    );
    const cookie = writePutAway(putAway, beforeFive, true);
    expect(cookie).toContain("SameSite=Lax");
    expect(cookie).toMatch(/; Secure$/);
    expect(writePutAway(putAway, beforeFive, false)).not.toContain("Secure");

    const afterUndo = changePutAway(readPutAway(cookie, beforeFive), { remove: [id(2)] }, beforeFive, toronto);
    expect(afterUndo.map((entry) => entry.id)).toEqual([id(1), id(3)]);
    const afterBringBack = changePutAway(afterUndo, { remove: [id(1), id(3)] }, beforeFive, toronto);
    const cleared = writePutAway(afterBringBack, beforeFive, false);
    expect(cleared).toContain("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
    expect(readPutAway(cleared, beforeFive)).toEqual([]);
  });

  it("keeps the title away across midnight until its own 05:00", () => {
    const late = at("2026-12-31T04:59:00Z");
    const midnight = at("2026-12-31T05:00:00Z");
    const cookie = writePutAway(changePutAway([], add(1), late, toronto), late, false);
    expect(readPutAway(cookie, late).map((entry) => entry.id)).toEqual([id(1)]);
    expect(readPutAway(cookie, midnight).map((entry) => entry.id)).toEqual([id(1)]);
    expect(readPutAway(cookie, five)).toEqual([]);
  });

  it("never writes a title from yesterday again when writing to an open page after 05:00", () => {
    const yesterday = changePutAway([], add(1), beforeFive, toronto);
    expect(yesterday.map((entry) => entry.id)).toEqual([id(1)]);
    const morning = changePutAway(yesterday, add(2), five, toronto);
    const cookie = writePutAway(morning, five, true);
    expect(cookie).not.toContain(id(1));
    expect(morning.map((entry) => entry.id)).toEqual([id(2)]);
    expect(readPutAway(cookie, five).map((entry) => entry.id)).toEqual([id(2)]);
  });

  it("keeps each title's morning if the device changes zones between presses", () => {
    const started = changePutAway([], add(1), beforeFive, toronto);
    const moved = changePutAway(started, add(2), beforeFive, "Pacific/Auckland");
    const cookie = writePutAway(moved, beforeFive, true);
    expect(readPutAway(cookie, beforeFive).map((entry) => entry.id)).toEqual([id(1), id(2)]);
    expect(readPutAway(cookie, five).map((entry) => entry.id)).toEqual([id(2)]);
  });
});
