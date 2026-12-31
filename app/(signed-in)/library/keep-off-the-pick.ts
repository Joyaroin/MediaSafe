import { undoPlace, type Box } from "./undo-place";

/**
 * Stands the *Undo* message where `undoPlace` says (issue #770): as it appears, and again
 * when the screen changes under it. Otherwise it stays, so it never jumps while a reader
 * aims at it. A scroll is not a change of screen.
 *
 * What it measures, by what each is found by: the pick's row of buttons
 * (`tonight-featured.tsx`), the offline message (`errors/offline-banner.tsx`) and the failed
 * saves (`errors/write-failure-toast.tsx`), which share the message's stack.
 */
export function keepOffThePick(bar: HTMLElement): () => void {
  const stack = bar.parentElement!;
  const savesList = () => stack.querySelector<HTMLElement>('[aria-label="Failed saves"]');

  function place(): void {
    const list = savesList();
    const scrolled = list?.scrollTop ?? 0;
    /* Back to its shared place, to be measured there. */
    delete bar.dataset.at;
    for (const name of ["position", "top", "left", "width", "max-height", "margin"]) {
      bar.style.removeProperty(name);
    }
    stack.style.removeProperty("max-height");

    const row = pickRow();
    const offline = offlineHeight();
    const answer = undoPlace({
      message: bar.getBoundingClientRect(),
      buttons: row && laidOut(row),
      offline: offline === 0 ? null : { top: 0, left: 0, width: window.innerWidth, height: offline },
      saves: list && list.getBoundingClientRect(),
      screen: { width: window.innerWidth, height: window.innerHeight },
    });

    if (answer.at === "top") {
      const { top, left, width, height } = answer.box;
      bar.dataset.at = "top";
      Object.assign(bar.style, {
        position: "fixed",
        top: `${top}px`,
        left: `${left}px`,
        width: `${width}px`,
        maxHeight: `${height}px`,
        margin: "0",
      });
      /* The failed saves stay at the foot, in the room the message leaves them. */
      roomTo(answer.savesFrom);
    } else if (answer.from !== undefined) {
      roomTo(answer.from);
    }
    if (list) list.scrollTop = scrolled;
  }

  /** The stack is anchored at its foot, so this is how high its top may be. */
  function roomTo(top: number): void {
    stack.style.maxHeight = `${Math.max(0, stack.getBoundingClientRect().bottom - top)}px`;
  }

  /* What says the screen changed: the row, or where it is in the page, the offline message
     and the window. */
  function screenNow(): readonly unknown[] {
    const row = pickRow();
    const box = row && laidOut(row);
    return [
      row,
      box && box.top + window.scrollY,
      box?.left,
      box?.width,
      offlineHeight(),
      window.innerWidth,
      window.innerHeight,
    ];
  }

  const savesHigh = () => savesList()?.offsetHeight ?? 0;
  place();
  let screen = screenNow();
  let saves = savesHigh();

  function look(): void {
    const next = screenNow();
    const changed = next.some((value, at) => value !== screen[at]);
    /* Failed saves push the shared place up and let it down. At the top they don't move it. */
    const pushed = savesHigh() !== saves && bar.dataset.at === undefined;
    screen = next;
    if (changed || pushed) place();
    saves = savesHigh();
    watchCard();
  }

  const changes = new MutationObserver(look);
  changes.observe(document.body, { childList: true, subtree: true });
  /* What changes size with no change to the document. The offline message stays in the page
     while it fades out. The card and the stack take their heights from the window's, and WebKit
     can say *resize* while both still have the old ones. */
  const sizes = new ResizeObserver(look);
  const banner = document.querySelector("[data-offline-banner]");
  if (banner) sizes.observe(banner);
  sizes.observe(stack);
  let card: Element | null = null;
  watchCard();

  /** The pick's card as it is now: another pick is another element. */
  function watchCard(): void {
    const next = pickRow()?.closest("[data-featured]") ?? null;
    if (next === card) return;
    if (card) sizes.unobserve(card);
    if (next) sizes.observe(next);
    card = next;
  }

  window.addEventListener("resize", look);

  return () => {
    changes.disconnect();
    sizes.disconnect();
    window.removeEventListener("resize", look);
    stack.style.removeProperty("max-height");
  };
}

/** The pick's row on this screen. A tossed card's copy is not one (`card-toss.ts`). */
function pickRow(): HTMLElement | null {
  const rows = document.querySelectorAll<HTMLElement>("[data-pick-actions]");
  return [...rows].find((row) => row.offsetHeight > 0) ?? null;
}

function offlineHeight(): number {
  return document.querySelector("[data-offline-banner]")?.getBoundingClientRect().height ?? 0;
}

/** Keep fractional pixels and measure the card where its rise will end. */
function laidOut(element: HTMLElement): Box {
  const card = element.closest<HTMLElement>(".toss-rise");
  if (card === null) return element.getBoundingClientRect();

  const style = card.style;
  const transform = style.getPropertyValue("transform");
  const priority = style.getPropertyPriority("transform");
  style.setProperty("transform", "none", "important");
  try {
    return element.getBoundingClientRect();
  } finally {
    if (transform) style.setProperty("transform", transform, priority);
    else style.removeProperty("transform");
  }
}
