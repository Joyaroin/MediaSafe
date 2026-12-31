"use client";

import {
  NO_ACTION_TOAST,
  dismissAction,
  raiseAction,
  type ActionOffer,
  type ActionToastState,
} from "./action-toast";

/** How long a message stays. Its line runs out in the same time (`action-toast-toasts.tsx`). */
export const ACTION_TOAST_DURATION_MS = 6000;

interface ActionPress {
  show(offer: ActionOffer): void;
  dismiss(): void;
}

export interface ActionToastStore {
  /**
   * Claim the slot as the reader presses, before waiting for the write.
   *
   * **Once for every attempt at the write, never once for the write**: *Try again* is a
   * press too, and the newest press wins. A press kept from the attempt that failed has
   * lost the slot to whatever was pressed since, and could offer no Undo when it lands.
   */
  begin(): ActionPress;
  dismiss(id: string): boolean;
  subscribe(onChange: () => void): () => void;
  get(): ActionToastState;
}

export function createActionToastStore(): ActionToastStore {
  let state: ActionToastState = NO_ACTION_TOAST;
  const listeners = new Set<() => void>();
  let latestPress = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function publish(next: ActionToastState): void {
    state = next;
    for (const listener of listeners) listener();
  }

  function dismiss(id: string): boolean {
    const next = dismissAction(state, id);
    if (next === state) return false;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    publish(next);
    return true;
  }

  return {
    begin() {
      const press = ++latestPress;
      const id = `action-toast-${press}`;
      let shown = false;
      if (state.offer) dismiss(state.offer.id);

      return {
        show(offer) {
          if (press !== latestPress || shown) return;
          shown = true;
          timer = setTimeout(() => dismiss(id), ACTION_TOAST_DURATION_MS);
          publish(raiseAction(id, offer));
        },
        dismiss: () => void dismiss(id),
      };
    },

    dismiss,

    subscribe(onChange) {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },

    get() {
      return state;
    },
  };
}

export const actionToasts = createActionToastStore();
