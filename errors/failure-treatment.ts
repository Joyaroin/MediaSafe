/**
 * The failure treatment, written once.
 *
 * A failure that replaces a region — or a page — has a fixed shape (spec #638, section 3):
 * a `1px` `danger` line, a warning sign in `danger` (`errors/warning-sign.tsx`) beside a Row
 * heading in `text`, and the prose at `text-note` capped at `62ch`. No text is in `danger`.
 *
 * An empty state has the outlined panel's `hair` line and no sign, so the two are told
 * apart before a word is read. `errors/standalone-sign-in-instruction.tsx` is not an error
 * and keeps that plain panel.
 *
 * It is written here for the same reason `recovery-buttons.ts` exists, and that file's
 * reasoning is the argument: *a class string copied three times is a treatment that drifts
 * into three treatments the first time one of them is adjusted.* That is not hypothetical
 * here — it had already happened. The sign-out block was first written by hand at
 * `text-bill-sm`, which was then the **write-failure toast's** heading step, so two
 * documented treatments were mixed on one screen; and the read-failure boundary was capping its prose
 * at `60ch`, which is the **zero-match** state's measure, not its own.
 *
 * These are class strings and not components, deliberately, on the grounds `app/globals.css`
 * states: there is no component library in this repository yet and the omission is not an
 * oversight. Naming the treatment is the smallest thing that stops the drift without
 * deciding that question.
 *
 * The **write-failure toast is not one of these** and must not be made one. It is a
 * different treatment at a different heading step on a solid ground inside a border, and
 * the two are separated on purpose: one says a region did not load, the other says
 * something you did was lost.
 */

/** The block itself: the outlined panel's shape, with a `danger` line for its `hair` one. */
export const FAILURE_SECTION = "rounded-[var(--radius-6)] danger-line p-5";

/** The headline, at Row size — the type table's step for failure headings (handoff §5.3).
 *  The sign sits beside it, and `wrap-anywhere` lets a long title name wrap there. */
export const FAILURE_HEADING = "flex items-start gap-2.5 text-row font-semibold wrap-anywhere text-text";

/**
 * The sentences. `62ch` is the measure the type table gives read-failure prose.
 * `text-text` rather than `text-dim`: the sentence explaining what went wrong is
 * the thing the reader is here to read, so it is not the quietest text on screen.
 */
export const FAILURE_PROSE = "mt-2 max-w-[62ch] text-note leading-relaxed text-text";
