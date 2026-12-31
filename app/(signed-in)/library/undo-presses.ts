/**
 * A press is the button's it began on, and no other's (#857). The *Undo* message slides in, goes
 * by itself and can be replaced, so what is under a finger as it lifts may not be what it came
 * down on, and the browser makes the click on whatever is there by then.
 *
 * So one that began on a button of the message runs that button if it ends where the button was
 * drawn, though the card has moved on, and runs nothing if the message has gone. One that began
 * anywhere else runs no button of the message.
 *
 * A click with no press before it is the keyboard's or a screen reader's, and is taken.
 */

const BUTTON = "[data-undo-bar] button";

/** Hears every press while the messages are mounted. Answers with how to stop. */
export function keepPressesToTheirButton(): () => void {
  let press: { readonly button: HTMLElement | null; readonly drawn?: DOMRect } | null = null;

  function began(event: PointerEvent): void {
    if (!event.isPrimary) return;
    const button = (event.target as Element).closest<HTMLElement>(BUTTON);
    press = { button, drawn: button?.getBoundingClientRect() };
  }

  /** It became a scroll, so no click comes. */
  function lost(): void {
    press = null;
  }

  function clicked(event: MouseEvent): void {
    if (event.detail === 0 || press === null) return;
    const { button, drawn } = press;
    press = null;
    if ((event.target as Element).closest(BUTTON) === button) return;

    event.preventDefault();
    event.stopPropagation();
    const { clientX: x, clientY: y } = event;
    if (drawn && x >= drawn.left && x <= drawn.right && y >= drawn.top && y <= drawn.bottom) {
      button?.click();
    }
  }

  const capture = { capture: true };
  window.addEventListener("pointerdown", began, capture);
  window.addEventListener("pointercancel", lost, capture);
  window.addEventListener("click", clicked, capture);
  return () => {
    window.removeEventListener("pointerdown", began, capture);
    window.removeEventListener("pointercancel", lost, capture);
    window.removeEventListener("click", clicked, capture);
  };
}
