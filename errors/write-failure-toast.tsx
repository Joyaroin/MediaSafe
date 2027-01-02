"use client";

import { useState, useSyncExternalStore } from "react";

import { PLAIN_BUTTON } from "@/app/buttons";
import { focusMain } from "@/app/focus-main";
import { ERROR_RECOVERY_COMPACT } from "./recovery-buttons";
import { ReferenceLine } from "./reference-line";
import { WarningSign } from "./warning-sign";
import { type RaisedWriteFailure, writeFailures } from "./write-failure";

/**
 * A persistent toast, `raised`, inside a `1px` inset `danger` line at `--radius-6` —
 * `420px` bottom-right on desktop, full-bleed above the tab bar on phone. A warning sign
 * beside the heading at Control size (`text-bill-xs`, sans 600) in `text`, the affected
 * title and episode named in full, a solid `text` *Try again*, a plain *Dismiss*, and a
 * copyable reference id. It does not auto-dismiss.
 *
 * **Framed in `danger`, not the accent — Charcoal, issue #397.** `danger` says *something
 * you did was lost*, and the line and the words say it together, so it is never colour
 * alone.
 *
 * **Its first caller is the add on the search screen** —
 * `app/(signed-in)/search/catalogue-result.tsx`, issue #55 — and that it was built before
 * the caller existed is the point. This file used to name step 4's optimistic watch mark
 * as the first place in the product where a write can be lost. It is not: adding a title
 * is a write too, and it is optimistic for the same reason.
 *
 * The API is `errors/write-failure.ts`:
 *
 * ```ts
 * const raised = writeFailures.raise({
 *   title: "Severance",
 *   episode: "Season 2, Episode 4 — Woe's Hollow",
 *   reference: referenceFor(error),
 *   retry: () => void markWatched(episodeId),
 * });
 *
 * // When the write eventually lands, the caller takes its own toast down.
 * raised.resolve();
 * ```
 *
 * Note what the call cannot pass: a message. The toast writes its own sentences from the
 * title and the episode, so there is no route by which an exception's text reaches the
 * screen — exactly one technical string is allowed anywhere, and it is the
 * reference id.
 *
 * ── It leaves visibly now, and that is this file's own state, not the store's — #333 ──
 *
 * `writeFailures` still raises, resolves and dismisses exactly as it always did — nothing
 * here changes when a failure leaves `writeFailures.get()`'s array. What changes is when
 * this component lets the DOM node *for* it go: `useRetainedFailures` below keeps a
 * failure rendered, with `data-leaving="true"` and `write-failure-toast-transition`
 * (`app/globals.css`) doing the fading, until the element's own animations have finished, or
 * at once where it has none. React's own unmount is immediate and cannot be told to wait for a CSS
 * transition, which is the one thing a toast that "gains an entrance and an exit" needs.
 */
function useRetainedFailures(
  current: readonly RaisedWriteFailure[],
): {
  readonly retained: readonly RaisedWriteFailure[];
  readonly isLeaving: (id: string) => boolean;
  readonly settle: (id: string) => void;
} {
  const [retained, setRetained] = useState(current);
  // React's own "adjust state during rendering" shape, not an effect: comparing against
  // the previous `current` here (rather than in a `useEffect`) is what lets a failure
  // that both arrives and leaves inside one tick — raised, then immediately resolved —
  // still get one render with it present, instead of an effect running one paint late.
  const [previousCurrent, setPreviousCurrent] = useState(current);

  if (current !== previousCurrent) {
    setPreviousCurrent(current);
    const retainedIds = new Set(retained.map((failure) => failure.id));
    const arriving = current.filter((failure) => !retainedIds.has(failure.id));
    // Never removes here — a failure that dropped out of `current` stays in `retained`
    // exactly until `settle` below takes it out, which is what gives it somewhere to play
    // its exit. Removing it here the moment `current` changed would be the bug this hook
    // exists to fix, one line further down.
    if (arriving.length > 0) setRetained((prev) => [...prev, ...arriving]);
  }

  const currentIds = new Set(current.map((failure) => failure.id));

  return {
    retained,
    isLeaving: (id) => !currentIds.has(id),
    settle: (id) => setRetained((previous) => previous.filter((failure) => failure.id !== id)),
  };
}

export function WriteFailureToasts() {
  const failures = useSyncExternalStore(
    writeFailures.subscribe,
    writeFailures.get,
    writeFailures.get,
  );
  const { retained, isLeaving, settle } = useRetainedFailures(failures);

  if (retained.length === 0) return null;

  return (
    <div
      // Focus can be on the region itself, which goes with the last message.
      ref={restoreFailureFocus}
      role="region"
      aria-label="Failed saves"
      tabIndex={0}
      className="min-h-0 space-y-px overflow-y-auto overscroll-y-contain"
    >
      {retained.map((failure) => (
        <WriteFailureToast
          key={failure.id}
          failure={failure}
          leaving={isLeaving(failure.id)}
          onLeft={() => settle(failure.id)}
        />
      ))}
    </div>
  );
}

function restoreFailureFocus(going: HTMLDivElement | null) {
  if (!going) return;
  return () => {
    if (going.contains(document.activeElement)) focusMain();
  };
}

function WriteFailureToast({
  failure,
  leaving,
  onLeft,
}: {
  readonly failure: RaisedWriteFailure;
  readonly leaving: boolean;
  /** The exit is over, or there is none; this failure's own node can go now. */
  readonly onLeft: () => void;
}) {
  /* The exit is asked of the element, not waited for as an event: one taken away before it was
     drawn has none to play, and no event would ever end it. */
  function leave(toast: HTMLDivElement | null) {
    if (!toast) return;
    const exit = toast.getAnimations().map((animation) => animation.finished);
    void Promise.allSettled(exit).then(onLeft);
  }

  return (
    <div
      ref={leaving ? leave : restoreFailureFocus}
      // Assertive, unlike the offline banner: this is the result of something the reader
      // just did, and it says that the thing did not happen.
      role="alert"
      inert={leaving || undefined}
      data-leaving={leaving ? "true" : undefined}
      className="write-failure-toast-transition pointer-events-auto rounded-[var(--radius-6)] bg-raised danger-line p-4"
    >
      <h2 className="flex items-center gap-2 text-bill-xs font-semibold text-text">
        <WarningSign className="h-4 w-4" />
        That did not save
      </h2>

      {/* Named in full, both of them, and set as their own block rather than folded into
          the sentence. Episodes have real names — "Season 2, Episode 4 —
          Woe's Hollow" — and a sentence with one of those inside it collides with its own
          punctuation and stops being readable at exactly the moment it matters. */}
      <p className="mt-3 text-item text-text wrap-anywhere">{failure.title}</p>
      {failure.episode ? (
        <p className="text-item text-dim wrap-anywhere">{failure.episode}</p>
      ) : null}

      <p className="mt-3 text-note leading-relaxed text-dim">
        Your change did not reach MediaSafe. Nothing else was affected.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-3">
        {/* Retrying does not take the toast down — whether the retry succeeded is the
            caller's to know, and it says so by resolving. */}
        {failure.retry ? (
          <button type="button" onClick={failure.retry} className={ERROR_RECOVERY_COMPACT}>
            Try again
          </button>
        ) : null}

        <button
          type="button"
          onClick={() => writeFailures.dismiss(failure.id)}
          className={PLAIN_BUTTON}
        >
          Dismiss
        </button>
      </div>

      {failure.reference === null ? null : (
        <div className="mt-3">
          <ReferenceLine reference={failure.reference} />
        </div>
      )}
    </div>
  );
}
