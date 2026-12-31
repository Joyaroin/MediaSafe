import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  changePutAway,
  readPutAway,
  writePutAway,
} from "@/app/(signed-in)/up-next/put-away-cookie";
import { createPutAwayStore, putAwayStore } from "@/app/(signed-in)/up-next/put-away-store";
import { usePutAway } from "@/app/(signed-in)/up-next/use-put-away";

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

  it("ignores an entry that ends more than 48 hours from now, and keeps one that ends then", () => {
    const hours = (count: number) => new Date(+five + count * 3_600_000);
    const holding = (until: Date) =>
      `mediasafe.put_away=~${(Number(until) / 1000).toString(36)}.${id(1)}`;
    expect(readPutAway(holding(hours(48)), five).map((entry) => entry.id)).toEqual([id(1)]);
    expect(readPutAway(holding(new Date(+hours(48) + 1000)), five)).toEqual([]);

    /* The furthest a real one ends: pressed at 05:00 on the day before the clocks go back. */
    const pressed = at("2026-10-31T05:00:00-04:00");
    const [real] = changePutAway([], add(1), pressed, toronto);
    expect(real.until - +pressed).toBe(25 * 3_600_000);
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

/** A browser's cookies as `document.cookie` keeps them, for one name. */
function browser(takes: "every write" | "no write" | "throws" = "every write") {
  let jar = "";
  let now = beforeFive;
  const device = {
    now: () => now,
    zone: () => toronto,
    secure: () => false,
    readCookies: () => jar,
    writeCookie(cookie: string) {
      if (device.takes === "throws") throw new Error("Refused");
      if (device.takes === "every write") jar = cookie.split(";")[0]!;
    },
    takes,
    /** Another tab's press, straight into the cookie. */
    elsewhere(change: Parameters<typeof changePutAway>[1]) {
      jar = writePutAway(changePutAway(readPutAway(jar, now), change, now, toronto), now, false)
        .split(";")[0]!;
    },
    saved: () => readPutAway(jar, now).map((entry) => entry.id),
    at: (next: Date) => void (now = next),
  };
  return device;
}

describe("the one list of what is put away", () => {
  const ids = (store: ReturnType<typeof createPutAwayStore>) => store.get()?.map((entry) => entry.id);

  it("tells the screen that is open when an Undo from an earlier one lands", () => {
    const store = createPutAwayStore(browser());
    const leave = store.subscribe(() => {});
    store.open([]);
    store.edit(add(1));
    const undo = () => store.edit({ remove: [id(1)] });
    leave();

    let heard = 0;
    store.subscribe(() => (heard += 1));
    store.open([]);
    expect(ids(store)).toEqual([id(1)]);
    undo();
    expect(heard).toBe(1);
    expect(ids(store)).toEqual([]);
  });

  it("takes in what another tab put away as Tonight opens, and never writes over it", () => {
    const device = browser();
    const store = createPutAwayStore(device);
    store.open([]);
    store.edit(add(1));
    device.elsewhere(add(2));
    store.edit(add(3));
    expect(ids(store)).toEqual([id(1), id(3)]);
    expect(device.saved()).toEqual([id(1), id(2), id(3)]);
    store.open([]);
    expect(ids(store)).toEqual([id(1), id(2), id(3)]);
  });

  it.each(["no write", "throws"] as const)("keeps its own list when the cookie takes %s", (takes) => {
    const device = browser(takes);
    const store = createPutAwayStore(device);
    store.open([]);
    store.edit(add(1));
    store.open([]);
    expect(ids(store)).toEqual([id(1)]);

    /* Written later, a title doesn't push out the ones the cookie never took. */
    device.takes = "every write";
    store.edit(add(2));
    store.open([]);
    expect(ids(store)).toEqual([id(1), id(2)]);

    /* And still not past its own 05:00. */
    device.at(five);
    store.open([]);
    expect(ids(store)).toEqual([]);
  });

  it("keeps what the server drew when the cookies can't be read", () => {
    const store = createPutAwayStore({
      ...browser(),
      readCookies: () => {
        throw new Error("Refused");
      },
    });
    const drawn = changePutAway([], add(1), beforeFive, toronto);
    store.open(drawn);
    expect(store.get()).toEqual(drawn);
  });

  describe("on the server", () => {
    afterEach(() => vi.unstubAllGlobals());

    function Listed({ initial }: { initial: ReturnType<typeof readPutAway> }) {
      return createElement("p", null, usePutAway(initial).map((entry) => entry.id).join(" "));
    }
    const drawnFor = (n: number) =>
      renderToStaticMarkup(
        createElement(Listed, { initial: changePutAway([], add(n), beforeFive, toronto) }),
      );

    it("draws each request's own cookie and keeps none of it", () => {
      expect(drawnFor(1)).toBe(`<p>${id(1)}</p>`);
      expect(putAwayStore.get()).toBeNull();
      expect(drawnFor(2)).toBe(`<p>${id(2)}</p>`);
      expect(putAwayStore.get()).toBeNull();
    });

    it("draws the request's own cookie whatever the store holds", () => {
      vi.stubGlobal("document", { cookie: "" });
      vi.stubGlobal("location", { protocol: "https:" });
      putAwayStore.edit(add(9));
      expect(putAwayStore.get()).toHaveLength(1);
      expect(drawnFor(1)).toBe(`<p>${id(1)}</p>`);
    });
  });
});
