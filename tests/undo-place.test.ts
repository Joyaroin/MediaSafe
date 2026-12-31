import { describe, expect, it } from "vitest";

import { overlaps, undoPlace, type Box, type UndoPlace } from "@/app/(signed-in)/library/undo-place";

/**
 * Where *Undo* stands — issue #770, spec #722 §8: its shared place above the tabs, unless it
 * would cover the pick's row of buttons, then the top of the screen.
 */

// ── The screen, as `app/globals.css`'s `message-stack` lays it out ───────────────────

/** `--tab-bar-height`, below `lg:`, and the gap from the window's foot from there. */
const TABS = 75;
const LG_FOOT = 24;
const EDGE = 12;
/** A card's row of buttons. */
const ROW_HEIGHT = 48;
/** The bar's padding and its own row of buttons: nothing shorter is a message. */
const LEAST = 64;
const BANNER = 36;
/** A failed save's toast, roughly, and the gap between two. */
const TOAST = 190;

interface Screen {
  readonly width: number;
  readonly height: number;
}

function stackFoot({ width, height }: Screen): number {
  return height - (width < 1024 ? TABS : LG_FOOT);
}

/** The message and the failed saves in the shared place: saves at the foot, *Undo* over them. */
function shared(screen: Screen, messageHeight: number, saves: number) {
  const phone = screen.width < 1024;
  const foot = stackFoot(screen);
  const room = foot - EDGE;
  const across = phone
    ? { left: EDGE, width: screen.width - 2 * EDGE }
    : { left: screen.width - 24 - 420, width: 420 };
  const list = Math.min(saves * TOAST, room - messageHeight - EDGE - (phone ? EDGE : 0));
  const savesBox: Box | null =
    saves === 0 ? null : { ...across, top: foot - list, height: list };
  const under = savesBox === null ? (phone ? EDGE : 0) : list + EDGE;
  const message: Box = { ...across, top: foot - under - messageHeight, height: messageHeight };
  return { message, saves: savesBox };
}

/** The row is inset like the card's words: `16px` of page and `20px` of card on a phone; from
 *  `lg:`, past the sidebar, within the card's left 60%. */
function row(screen: Screen, top: number): Box {
  if (screen.width < 1024) return { left: 36, width: screen.width - 72, top, height: ROW_HEIGHT };
  const card = Math.min(screen.width, 1348) - 196 - 80;
  return { left: 268, width: card * 0.6 - 32, top, height: ROW_HEIGHT };
}

const SIZES: readonly Screen[] = [
  ...[360, 375, 390, 412, 430].flatMap((width) =>
    Array.from({ length: (932 - 664) / 4 + 1 }, (_, i) => ({ width, height: 664 + i * 4 })),
  ),
  { width: 1024, height: 600 },
  { width: 1360, height: 900 },
];

function onScreen(box: Box, screen: Screen): boolean {
  return (
    box.left >= 0 && box.top >= 0 &&
    box.left + box.width <= screen.width && box.top + box.height <= screen.height
  );
}

/** Everything wrong with where the rule put a message, in words. */
function faults(
  place: UndoPlace,
  given: { message: Box; buttons: Box; offline: Box | null; screen: Screen; saves: Box | null },
): string[] {
  const { message, buttons, offline, screen, saves } = given;
  const wrong: string[] = [];
  const clear = (box: Box) =>
    !overlaps(box, buttons) && (offline === null || !overlaps(box, offline));
  const below = (offline === null ? 0 : offline.height) + EDGE;

  /* Under the row, with the failed saves at the foot given less room, if that leaves them
     enough. */
  const lowered = { ...message, top: buttons.top + buttons.height };
  const gives =
    saves !== null &&
    lowered.top > message.top &&
    lowered.top + lowered.height + EDGE + 96 <= saves.top + saves.height &&
    clear(lowered);

  if (place.at === "shared") {
    if (place.from === undefined) {
      /* It may stay only if it is clear there, or neither other place would be. */
      const room = buttons.top + buttons.height <= below ? screen.height : buttons.top - below;
      if (!clear(message) && (room >= LEAST || gives)) wrong.push("stayed over what it covers");
    } else {
      if (clear(message)) wrong.push("moved off a clear shared place");
      if (place.from !== lowered.top || !gives) wrong.push(`lowered to ${place.from}`);
      if (!onScreen(lowered, screen)) wrong.push("lowered off the screen");
    }
    return wrong;
  }

  const { box, savesFrom } = place;
  if (clear(message)) wrong.push("moved off a clear shared place");
  if (!onScreen(box, screen)) wrong.push("not wholly on screen");
  if (!clear(box)) wrong.push("at the top over the buttons or the offline message");
  if (box.top !== below) wrong.push(`not 12px down: ${box.top}`);
  if (box.left !== message.left || box.width !== message.width) wrong.push("moved sideways");
  if (box.height < LEAST || box.height > message.height) wrong.push(`height ${box.height}`);
  if (box.height < message.height && gives) wrong.push("cut, with room under the row");
  if (savesFrom !== box.top + box.height + EDGE) wrong.push("failed saves reach under it");
  if (saves !== null && saves.top + saves.height - savesFrom < 96) {
    wrong.push("no room left for a failed save");
  }
  return wrong;
}

describe("where Undo stands on Tonight", () => {
  it("is clear of the buttons wherever they are, at every size and every height", () => {
    const wrong: string[] = [];
    let moved = 0;
    let stayed = 0;

    for (const screen of SIZES) {
      for (const offline of [null, { top: 0, left: 0, width: screen.width, height: BANNER }]) {
        for (const count of [0, 1, 5]) {
          /* Every height a message can be, up to half the screen. */
          for (let height = LEAST; height <= screen.height / 2; height += 7) {
            const { message, saves } = shared(screen, height, count);
            /* Every place a scroll can leave the row. */
            for (let top = -ROW_HEIGHT; top <= screen.height; top += 11) {
              const buttons = row(screen, top);
              const given = { message, buttons, offline, saves, screen };
              const place = undoPlace(given);
              if (place.at === "top") moved += 1;
              else stayed += 1;
              const found = faults(place, given);
              if (found.length > 0 && wrong.length < 5) {
                wrong.push(
                  `${screen.width}×${screen.height}, ${height} high, ${count} saves, ` +
                    `${offline === null ? "online" : "offline"}, row at ${top}: ${found.join("; ")}`,
                );
              }
            }
          }
        }
      }
    }

    expect(wrong).toEqual([]);
    /* The sweep reached both places. */
    expect(moved).toBeGreaterThan(10_000);
    expect(stayed).toBeGreaterThan(10_000);
  });

  it("shares no pixel with the buttons: touching them is not covering them", () => {
    const screen = { width: 390, height: 844 };
    const { message } = shared(screen, 120, 0);
    const place = (top: number) =>
      undoPlace({ message, buttons: row(screen, top), offline: null, saves: null, screen }).at;

    expect(place(message.top - ROW_HEIGHT)).toBe("shared");
    expect(place(message.top - ROW_HEIGHT + 1)).toBe("top");
    expect(place(message.top + message.height - 1)).toBe("top");
    expect(place(message.top + message.height)).toBe("shared");
  });

  it("keeps the shared place where there is no pick", () => {
    for (const screen of SIZES) {
      for (const count of [0, 5]) {
        const { message, saves } = shared(screen, 120, count);
        const offline = { top: 0, left: 0, width: screen.width, height: BANNER };
        expect(undoPlace({ message, buttons: null, offline, saves, screen })).toEqual({
          at: "shared",
        });
      }
    }
  });

  it("sits under a row at the top of the screen, the failed saves giving way", () => {
    const screen = { width: 360, height: 664 };
    const { message, saves } = shared(screen, 147, 5);

    const place = undoPlace({ message, buttons: row(screen, 1), offline: null, saves, screen });

    expect(place).toEqual({ at: "shared", from: 49 });
  });

  it("goes under the offline message when failed saves push it up behind that", () => {
    const screen = { width: 360, height: 664 };
    const { message, saves } = shared(screen, 120, 5);
    const offline = { top: 0, left: 0, width: 360, height: 60 };
    expect(message.top).toBeLessThan(60);

    const place = undoPlace({ message, buttons: row(screen, 526), offline, saves, screen });

    expect(place).toMatchObject({ at: "top", box: { top: 72, height: 120 } });
  });

  it("is cut to end above the buttons where it is taller than the room over them", () => {
    const screen = { width: 844, height: 390 };
    const { message } = shared(screen, 200, 0);

    const place = undoPlace({ message, buttons: row(screen, 170), offline: null, saves: null, screen });

    expect(place).toMatchObject({ at: "top", box: { top: 12, height: 158 } });
  });

  /* The browser's `DOMRect` keeps its sides on its prototype, so a spread of one is empty. */
  it("reads a box measured in the browser, whose sides are not its own properties", () => {
    class Measured {
      get top() { return 500; }
      get left() { return 12; }
      get width() { return 366; }
      get height() { return 120; }
    }
    const screen = { width: 390, height: 844 };

    const place = undoPlace({
      message: new Measured(),
      buttons: row(screen, 520),
      offline: null,
      saves: null,
      screen,
    });

    expect(place).toEqual({
      at: "top",
      box: { top: 12, left: 12, width: 366, height: 120 },
      savesFrom: 144,
    });
  });
});
