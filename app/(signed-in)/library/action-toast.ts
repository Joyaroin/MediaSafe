export interface ActionOffer {
  /** The title a watch was just recorded against, named in full. */
  readonly title: string;
  /** The episode, named in full — absent for a film, or for a change to the title itself.
   *  An episode is never referred to by number alone. */
  readonly episode?: string;
  readonly undoLabel?: string;
  /**
   * Take back the watch this toast is about. Always the newest one — in the glossary's
   * sense of *Undo* — and never *Unwatch*: this toast offers no way to remove every watch
   * of the thing, only the one the press just made.
   */
  readonly undo: () => void;
  readonly canRun?: () => boolean;
  /**
   * A second action beside Undo, when the write that raised the toast suggests one —
   * issue #357's *Also mark N earlier*, offered after marking an episode that has
   * unwatched episodes before it. Absent on every other toast.
   */
  readonly also?: {
    readonly count: () => number;
    readonly subscribe: (onChange: () => void) => () => void;
    readonly run: () => void;
  };
  /**
   * The one sentence the toast says about the write — *Watched.* unless the write that
   * raised it says otherwise (issue #357's *Taken off a list.*). A plain sentence, never an
   * exception's text: the error discipline's rule for every user-facing string.
   */
  readonly message?: string;
}

export interface RaisedAction extends ActionOffer {
  readonly id: string;
}

export interface ActionToastState {
  readonly offer: RaisedAction | null;
}

export const NO_ACTION_TOAST: ActionToastState = { offer: null };

export function raiseAction(id: string, offer: ActionOffer): ActionToastState {
  return { offer: { ...offer, id } };
}

export function dismissAction(state: ActionToastState, id: string): ActionToastState {
  if (state.offer?.id !== id) return state;
  return NO_ACTION_TOAST;
}
