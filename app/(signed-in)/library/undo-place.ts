/**
 * Where the *Undo* message stands — issue #770, spec #722 §8. One function of boxes, with no
 * DOM in it, so `tests/undo-place.test.ts` sweeps it. `keep-off-the-pick.ts` measures the boxes.
 *
 * Its place is the shared one, above the tabs. **On Tonight it never covers the pick's row of
 * buttons**: when it would there, it is at the top of the screen instead, `12px` down, or
 * `12px` under the offline message. Failed saves can push the shared place so high that a
 * scrolled row has no room over it: then they give way, and the message stands under the row.
 */

export interface Box {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export type UndoPlace =
  | {
      readonly at: "shared";
      /** How high up the stack may reach, where the failed saves give way to stand the
       *  message under the row. Without it, the stack is as it is. */
      readonly from?: number;
    }
  | {
      readonly at: "top";
      readonly box: Box;
      /** How high up the failed saves, at the foot, may reach. */
      readonly savesFrom: number;
    };

const SHARED: UndoPlace = { at: "shared" };

/** The space kept at the top, and between the message and what is under it. */
const EDGE = 12;
/** The message's row: the poster, the two lines and *Undo* (`action-toast-toasts.tsx`). Nothing
 *  is shorter. One with a second button, cut to fit, scrolls to it. */
export const LEAST = 64;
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

  const under = offline === null ? 0 : offline.top + offline.height;
  const top = under + EDGE;
  /* Side by side as in the shared place, named one by one: a `DOMRect` spreads to nothing. */
  const boxAt = (at: number, height: number) =>
    ({ top: at, left: message.left, width: message.width, height });
  /* The lowest the message may reach and still leave some of the failed saves. */
  const foot = saves === null ? Infinity : saves.top + saves.height - SAVES_LEAST - EDGE;
  const atTop = (height: number): UndoPlace =>
    ({ at: "top", box: boxAt(top, height), savesFrom: top + height + EDGE });

  const whole = Math.min(message.height, screen.height - EDGE - top, foot - top);
  if (whole === message.height && !covers(boxAt(top, whole))) return atTop(whole);

  /* Too tall for the room over the row. Under it, where the failed saves can give way. */
  const row = buttons.top + buttons.height;
  if (saves !== null && row > message.top && row >= under && row + message.height <= foot) {
    return { at: "shared", from: row };
  }

  /* Or cut to end where the row begins. */
  const cut = overlaps(boxAt(top, whole), buttons) ? buttons.top - top : whole;
  return cut < Math.min(LEAST, message.height) ? SHARED : atTop(cut);
}
