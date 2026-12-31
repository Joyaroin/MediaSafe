export interface ActionOffer {
  /** The title a watch was just recorded against, named in full. */
  readonly title: string;
  /** The episode, named in full — absent for a film, or for a change to the title itself.
   *  An episode is never referred to by number alone. */
  readonly episode?: string;
  /** The episode as the screen writes it, `S2 E2` (`episodeCode`). A screen reader hears
   *  `episode` instead. */
  readonly code?: string;
  /** TMDB's `poster_path`, drawn on the message. Absent or `null` where there is none. */
  readonly posterPath?: string | null;
  readonly undoLabel?: string;
  /**
   * For a single watch, take back the newest one, including when a tick found a watch
   * already saved. A painted stroke takes back the rows written under its own key.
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

/**
 * What a message says, for every message: under the title on screen, where it has no full
 * stop, and aloud, where the episode is named in full (#857).
 */
export function actionWords(offer: ActionOffer): { readonly line: string; readonly spoken: string } {
  const said = (offer.message ?? "Watched.").replace(/\.$/, "");
  return {
    line: [said, offer.code].filter(Boolean).join(" · "),
    spoken: [offer.title, offer.episode, said, "You can undo this."].filter(Boolean).join(". "),
  };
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
