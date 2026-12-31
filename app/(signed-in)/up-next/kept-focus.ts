"use client";

import { useLayoutEffect, useMemo, useRef, type FocusEvent, type KeyboardEvent } from "react";

/**
 * Keyboard focus on a control that Tonight takes away is handed to what took its place
 * (#648): a press on the card or a row swaps its button for the held tick, the hold swaps
 * the tick back, a finished title swaps the whole card, and a finished row closes. Without
 * this the reader is dropped at the top of the page each time.
 *
 * Only the keyboard's focus is carried. A pointer's press moves nothing.
 */

/** Focus was on something that has just unmounted; the next to mount takes it. */
let owed = false;

export function useKeptFocus<T extends HTMLElement>(
  /** What takes the focus here, or `null` while it cannot yet: a button still disabled. */
  pick: (root: T) => HTMLElement | null,
  /** For a root that closes while still drawn: whether it is closing, and where its focus
   *  goes then. */
  closing?: { readonly now: boolean; to(root: T): HTMLElement | null },
) {
  const root = useRef<T>(null);
  /** What the keyboard has focused in here, until focus leaves it of its own accord. */
  const held = useRef<Element | null>(null);

  useLayoutEffect(() => {
    const node = root.current;
    /* Anything detached: it stands for the control that went with the last one. */
    if (owed) held.current = document.createElement("span");
    owed = false;
    return () => {
      const active = document.activeElement;
      if (held.current !== null && (active === document.body || node?.contains(active))) {
        owed = true;
        /* For this commit alone. A page left for another must not leave a debt behind. */
        queueMicrotask(() => {
          owed = false;
        });
      }
      held.current = null;
    };
  }, []);

  useLayoutEffect(() => {
    const active = document.activeElement;
    if (held.current === null || root.current === null) return;
    if (closing?.now) {
      if (active === document.body || root.current.contains(active)) {
        closing.to(root.current)?.focus({ preventScroll: true });
      }
      held.current = null;
      return;
    }
    if (held.current === active) return;
    /* The reader is somewhere else by now. */
    if (active !== null && active !== document.body) {
      held.current = null;
      return;
    }
    const next = pick(root.current);
    if (next === null) return;
    next.focus({ preventScroll: true });
    held.current = next;
  });

  /* React sends no `blur` for an element its own commit removes, so a `blur` heard here is
     the reader moving on. */
  const handlers = useMemo(
    () => ({
      onFocus(event: FocusEvent) {
        held.current = event.target.matches(":focus-visible") ? event.target : null;
      },
      onBlur() {
        held.current = null;
      },
      onKeyDown(event: KeyboardEvent) {
        held.current = event.target as Element;
      },
      onPointerDown() {
        held.current = null;
      },
    }),
    [],
  );

  return [root, handlers] as const;
}

/**
 * The same for a part that goes altogether, with nothing mounting in its place (#778): when
 * it is `gone`, keyboard focus that was in it is handed to what `next` finds. The component
 * that calls this stays, so a page left for another moves nothing.
 */
export function useFocusHandedOn(gone: boolean, next: () => HTMLElement | null) {
  /** The keyboard was last in here. */
  const held = useRef(false);

  useLayoutEffect(() => {
    if (!gone || !held.current) return;
    held.current = false;
    /* The reader is somewhere else by now. */
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    next()?.focus({ preventScroll: true });
  });

  return useMemo(
    () => ({
      onFocus(event: FocusEvent) {
        held.current = event.target.matches(":focus-visible");
      },
      onBlur() {
        held.current = false;
      },
      onKeyDown() {
        held.current = true;
      },
      onPointerDown() {
        held.current = false;
      },
    }),
    [],
  );
}
