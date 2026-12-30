/**
 * What may spend the accent, which is coral — issue #310, held by issue #312's sweep
 * (`tests/accent-sweep.test.ts`), and re-cut by spec #638 (section 2).
 *
 * Coral means three things, and nothing else:
 *
 * - `THE_BUTTON_REGISTER` — **the one main action** on a surface.
 * - `HOW_FAR_YOU_ARE` — **your progress**. The Watching dot marks a show in progress. A progress bar drawn on a poster stays white,
 *   because coral has no contrast floor over artwork.
 * - `WHERE_YOU_ARE` — **the current destination's icon**.
 *
 * The logo's coral is not one of these: spec #638 gives it fixed colours of its own (#643).
 *
 * **A call site that reaches for `bg-accent` directly is silent about which reason it is
 * allowed to**, and that silence is what once let a select caret and two dialog frames
 * spend the emphasis on an unstated reason. Naming the meaning makes a new reason
 * impossible to add quietly — it would be a new export here.
 *
 * **The accent never sets text**: it does not clear the text floor in both schemes. So none
 * of the three offers a text class, and an icon takes its colour from its own export
 * (`…_ICON`), so that a sweep can tell an icon from a word.
 */

/** What a class list built from a meaning claims to a reader. */
export interface AccentMeaning {
  /** The sentence a reader should be able to finish after seeing the accent painted. */
  readonly claims: string;
}

/** A colour for an icon, and only an icon. */
export type AccentIcon = "text-accent";

/**
 * The one main action on a surface — `app/buttons.ts`'s filled buttons. Issue #357 narrowed
 * the register to the primary button, and a surface holds at most one, Search's per-row
 * *Add* excepted. Every other button is quiet, plain, destructive or an error's solid one.
 */
export const THE_BUTTON_REGISTER: AccentMeaning & {
  /** The filled face: a coral ground with `accent-ink` on it. */
  readonly solid: "bg-accent text-accent-ink";
} = {
  claims: "this is the primary button — the one main action on a surface, not a state",
  solid: "bg-accent text-accent-ink",
};
export const THE_BUTTON_REGISTER_ICON: AccentIcon = "text-accent";

/** How far you are: a progress bar, its segments, the heatmap, the line round *Up next*, and the Watching dot. */
export const HOW_FAR_YOU_ARE: AccentMeaning & {
  /** A shape with no text on it or in it: a bar's fill, a segment. */
  readonly fill: "bg-accent";
  /** An inset `1px` line, in place of a plate line: both are box-shadows. */
  readonly line: "inset-ring inset-ring-accent";
} = {
  claims: "this is how far you have got",
  fill: "bg-accent",
  line: "inset-ring inset-ring-accent",
};
export const HOW_FAR_YOU_ARE_ICON: AccentIcon = "text-accent";

/** Where you are. Only ever an icon: the label beside it stays `text`. */
export const WHERE_YOU_ARE: AccentMeaning = {
  claims: "this is the destination you are on",
};
export const WHERE_YOU_ARE_ICON: AccentIcon = "text-accent";
