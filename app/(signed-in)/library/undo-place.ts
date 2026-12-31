/**
 * Where the *Undo* message stands — issue #770, spec #722 §8. One function of boxes, with no
 * DOM in it, so `tests/undo-place.test.ts` sweeps it. `use-undo-place.ts` measures the boxes.
 *
 * Its place is the shared one, above the tabs. **On Tonight it never covers the pick's row of
 * buttons**: when it would there, it is at the top of the screen instead, `12px` down, or
 * `12px` under the offline message.
 */

export interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export type UndoPlace =
  | { readonly at: "shared" }
  | {
      readonly at: "top";
      readonly box: Box;
      /** How high up the failed saves, at the foot, may reach. */
      readonly savesFrom: number;
    };

const SHARED: UndoPlace = { at: "shared" };

/** The space kept at the top, and between the message and what is under it. */
const EDGE = 12;
/** The bar's padding and its row of buttons: its words scroll, and there is nothing shorter. */
const LEAST = 64;
/** What a message cut to fit still leaves of the failed saves: a lost write is never silent. */
const SAVES_LEAST = 96;

/** Whether two boxes share any pixel. Touching is not sharing. */
export function overlaps(a: Box, b: Box): boolean {
  return (
    a.left < b.left + b.width && b.left < a.left + a.width &&
    a.top < b.top + b.height && b.top < a.top + a.height
  );
}

export function undoPlace({
  message,
  buttons,
  offline,
  saves,
  screen,
}: {
  /** The message in its shared place. */
  readonly message: Box;
  /** The card's row of buttons, whatever is drawn in it; `null` on every other screen. */
  readonly buttons: Box | null;
  /** The offline message, when it is up. */
  readonly offline: Box | null;
  /** The failed saves, when there are any. */
  readonly saves: Box | null;
  readonly screen: { readonly width: number; readonly height: number };
}): UndoPlace {
  if (buttons === null) return SHARED;
  const covers = (box: Box) =>
    overlaps(box, buttons) || (offline !== null && overlaps(box, offline));
  if (!covers(message)) return SHARED;

  const top = (offline === null ? 0 : offline.top + offline.height) + EDGE;
  /* Side by side as in the shared place, named one by one: a `DOMRect` spreads to nothing. */
  const atTop = (height: number) => ({ top, left: message.left, width: message.width, height });
  let height = Math.min(message.height, screen.height - EDGE - top);
  /* Too tall for the room over the row: it ends where the row begins, and its words scroll. */
  if (overlaps(atTop(height), buttons)) height = buttons.top - top;
  if (saves !== null) {
    height = Math.min(height, saves.top + saves.height - SAVES_LEAST - EDGE - top);
  }
  if (height < Math.min(LEAST, message.height)) return SHARED;

  return { at: "top", box: atTop(height), savesFrom: top + height + EDGE };
}
