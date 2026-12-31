/**
 * Tonight's pick, tossed aside (spec #638, section 7; #648).
 *
 * When the last hold ends and the pick's title has nothing left to watch, or its mark has
 * moved it past what the time choice takes, or the reader put it away, a copy goes to
 * the left, turning and fading, over the card React draws in its place, which rises from
 * behind it. The copy is plain DOM, as `app/poster-flight.ts`'s is: it has to outlive the
 * card, and the last title's card goes with the whole surface when the server's
 * render is the empty screen. It is put inside the page (`data-toss-stage`), so it leaves
 * with the page. Nothing in it can be pressed, focused or read out.
 *
 * The times and the movements are `app/globals.css`'s (`toss-away`, `toss-rise`,
 * `toss-fade`), so nothing here types a duration.
 *
 * A pick that leaves so is also what *Not tonight* waits on (`followsToss`), moved or not.
 */

import { milliseconds } from "@/app/poster-flight";

interface Toss {
  /** The library entry whose card was tossed. */
  readonly entryId: string;
  readonly copy: HTMLElement;
  /** Takes the copy away and lands whatever was arriving behind it. */
  cut(): void;
}

let tossing: Toss | null = null;

/** The page a card was tossed on, until a card arrives or the fade starts to show: what
 *  replaces the card there fades in. A page left and come back to is another element, and
 *  owes nothing. */
let emptyOwed: HTMLElement | null = null;

/** The last pick to leave, and until when the next card has a rise's time to itself. */
let left: { readonly entryId: string; readonly until: number } | null = null;

export function tossPick(entryId: string): void {
  left = { entryId, until: performance.now() + riseTime() };
  const card = document.querySelector<HTMLElement>(`[data-featured="${entryId}"]`);
  if (card !== null) tossCard(card, entryId);
}

function tossCard(card: HTMLElement, entryId: string): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  /* One thing travels at a time: with a row's poster on its way to a tab, the card just
     changes. */
  if (document.querySelector(".poster-flight") !== null) return;

  const stage = card.closest<HTMLElement>("[data-toss-stage]");
  if (stage === null) return;
  const box = card.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return;
  const stageBox = stage.getBoundingClientRect();

  tossing?.cut();

  const copy = leavingCopy(card);
  Object.assign(copy.style, {
    left: `${box.left - stageBox.left}px`,
    top: `${box.top - stageBox.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
  stage.append(copy);

  /* A row's hold can end while the card is still in the air. The poster's flight is as it
     always is, and the toss gives way. */
  const flights = new MutationObserver(() => {
    if (document.querySelector(".poster-flight") !== null) toss.cut();
  });
  flights.observe(document.body, { childList: true });

  const gone = () => {
    flights.disconnect();
    copy.remove();
    if (tossing === toss) tossing = null;
  };
  const toss: Toss = {
    entryId,
    copy,
    cut() {
      for (const arriving of stage.querySelectorAll(".toss-rise, .toss-fade")) {
        for (const animation of arriving.getAnimations()) animation.finish();
      }
      emptyOwed = null;
      gone();
    },
  };
  tossing = toss;
  emptyOwed = stage;

  /* Read off the animation rather than `animationend`, which one that is cancelled or never
     starts does not send (`settleWhenDrawn` has the same reason). */
  void Promise.allSettled(copy.getAnimations().map((animation) => animation.finished)).then(gone);
}

/** How long a card takes to rise. */
export function riseTime(): number {
  return milliseconds(getComputedStyle(document.documentElement).getPropertyValue("--dur-travel"));
}

/**
 * Whether a card mounting now has just taken another pick's place, so that *Not tonight* on it
 * ignores presses for `riseTime()`: it stands where the last card's was, and the press may be
 * the second of two. It goes by the clock and not by the rise, which reduced motion and a
 * poster in flight do without, and which a hidden tab holds back.
 */
export function followsToss(entryId: string): boolean {
  return left !== null && left.entryId !== entryId && performance.now() < left.until;
}

/** Whether a card mounting now takes a tossed card's place, and so rises from behind it. */
export function risesFromToss(entryId: string): boolean {
  return tossing !== null && tossing.copy.isConnected && tossing.entryId !== entryId;
}

/**
 * A card is on the screen. If it is the one in the air — its write was lost and it is back —
 * the copy goes at once, and the card just changes.
 */
export function cardArrived(entryId: string): void {
  if (tossing?.entryId === entryId) tossing.cut();
  emptyOwed = null;
}

/** Whether what is mounting where the card was fades in after the toss. */
export function fadesInAfterToss(): boolean {
  return emptyOwed?.isConnected === true;
}

/**
 * The fade has started to show, so it is spent: a toss is followed by one. The empty screen can
 * come after the toss is over, from a slow save. Its sentence is then hidden for the fade's delay,
 * the toss's own time, and fades in as it does behind a toss.
 */
export function fadeStarted(): void {
  emptyOwed = null;
}

/** The card as it looked, as a picture: no heading, no `id`, nothing to press or focus. */
function leavingCopy(card: HTMLElement): HTMLElement {
  const copy = card.cloneNode(true) as HTMLElement;

  /* Over by the end of the hold, and a copy would play them again: a line rolling out and
     the season's light. */
  for (const spent of copy.querySelectorAll(".roll-out, [data-season-light]")) {
    spent.remove();
  }
  /* The screen keeps one `h1`, the next card's. */
  for (const heading of copy.querySelectorAll("h1, h2")) {
    const plain = document.createElement("div");
    for (const attribute of heading.attributes) plain.setAttribute(attribute.name, attribute.value);
    plain.append(...heading.childNodes);
    heading.replaceWith(plain);
  }
  for (const element of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    for (const name of ["id", "aria-labelledby", ...CARD_HOOKS]) element.removeAttribute(name);
  }
  /* Out of the cache, in the first frame. */
  for (const image of copy.querySelectorAll("img")) image.decoding = "sync";

  copy.inert = true;
  copy.setAttribute("aria-hidden", "true");
  copy.setAttribute("data-tossed", "");
  copy.classList.remove("toss-rise");
  copy.classList.add("toss-away");
  return copy;
}

/** What the live card is found by. The copy is not the card, so it carries none of them. */
const CARD_HOOKS = [
  "data-featured",
  "data-tonight-text",
  "data-held-tick",
  "data-joined",
  "data-card-action",
  "data-pick-actions",
];
