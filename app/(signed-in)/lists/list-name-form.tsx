"use client";

import { useRef, useState } from "react";

import { LIST_NAME_MAX_LENGTH, type ListSummary } from "@/db/access";
import { newestChanges } from "@/errors/newest-change";
import { GHOST_RECOVERY, IN_FLIGHT, NOT_YET_ARMED } from "@/errors/recovery-buttons";
import { WarningSign } from "@/errors/warning-sign";

/**
 * The name field, the duplicate-name message, and the optimistic write, shared by the two
 * places a list gets named: the Lists page's own `create-list-form.tsx` (issue #146) and
 * title detail's *Add to list* dialog (`add-to-list-control.tsx`, issue #147). Both are
 * the same interaction — type a name, press *New list*, land on a `ListSummary` or a
 * duplicate-name message — differing only in **which write lands** and **what a lost
 * write's toast should name**, which is why `submit` and `toastTitle` are the two things
 * a caller supplies rather than this component knowing either.
 *
 * ── `toastTitle`, not a fixed field ────────────────────────────────────────────────────
 *
 * `create-list-form.tsx` names its toast after the list being made — there is no other
 * title on that screen. The *Add to list* dialog names its toast after the film or show
 * being added, because `AGENTS.md`'s toast is `title: titleName`-shaped and a reader who
 * just typed a list name is still thinking about the title they came here to file, not
 * the list. Passing a callback rather than a string is what lets the second caller ignore
 * the name it was just handed and answer with something else entirely.
 *
 * ── No `try`/`catch` here ──────────────────────────────────────────────────────────────
 *
 * `submit` is handed the outcome type directly; whether it wraps its own Server Action
 * call in a `try`/`catch` — the way `add-to-list-control.tsx`'s `createAndAdd` does, for
 * the request never reaching the server at all — is each caller's own call, the same
 * shape `catalogue-result.tsx`'s `add()` already uses.
 * This component only runs what it is given.
 */
export type ListNameOutcome =
  | { readonly ok: true; readonly list: ListSummary }
  | { readonly ok: false; readonly reason: "duplicate" }
  | { readonly ok: false; readonly reason: "failed"; readonly reference: string | null };

export function ListNameForm({
  fieldId,
  fieldClassName = "",
  inputClassName,
  formClassName = "",
  pendingLabel,
  submitClassName = GHOST_RECOVERY,
  toastTitle,
  titleId = "",
  submit,
  onCreated,
}: {
  /** `id`/`htmlFor` pair for the field — the two callers sit on the same page as each
   *  other's rows in neither case, but a shared id would still collide were that to
   *  change. */
  readonly fieldId: string;
  /** Classes on the field's own wrapper — `create-list-form.tsx` leaves this bare so the
   *  field sizes to its input; the dialog passes `flex-1` to fill the modal's width. */
  readonly fieldClassName?: string;
  /** Classes on the input itself — the two callers fix the width from opposite ends
   *  (`w-48` fixed versus `w-full` filling `fieldClassName`'s `flex-1`). */
  readonly inputClassName: string;
  /** Extra classes on the `<form>` — only the dialog needs a top margin under its own
   *  heading. */
  readonly formClassName?: string;
  readonly pendingLabel: string;
  /**
   * The submit button's **treatment only**. `IN_FLIGHT` is appended below rather than
   * being part of this string, so a caller cannot lose the disabled-while-working
   * behaviour by supplying its own look — which is exactly what the first version of this
   * prop did: it defaulted to `` `${GHOST_RECOVERY} ${IN_FLIGHT}` ``, so
   * `create-list-form.tsx`'s pill silently dropped `IN_FLIGHT` and had to hand-roll the
   * same two `disabled:` classes to get it back. Two copies of one behaviour, one of them
   * invisible from here.
   *
   * Defaults to the ghost treatment every caller used before the linen redesign, and
   * defaulted rather than required for the same reason `Wordmark`'s name register is:
   * turn 9 redrew the Lists screen and did not redraw title detail's *Add to list*
   * dialog, so the caller it never touched keeps exactly what it had without being
   * edited to say so.
   */
  readonly submitClassName?: string;
  readonly toastTitle: (attemptedName: string) => string;
  /** The title a new list is for, where there is one: each title keeps its own message. */
  readonly titleId?: string;
  readonly submit: (name: string) => Promise<ListNameOutcome>;
  readonly onCreated?: (list: ListSummary) => void;
}) {
  const [name, setName] = useState("");
  const [duplicate, setDuplicate] = useState(false);
  const [inFlight, setInFlight] = useState(false);
  const sending = useRef(false);

  const trimmed = name.trim();
  const disabled = inFlight || trimmed.length === 0;

  // A declaration, not a `useCallback`: handed to the toast as `retry`, and a `const`
  // cannot be referenced inside its own initialiser.
  async function attempt(nextName: string, retried = false): Promise<void> {
    if (sending.current) return;
    sending.current = true;
    const message = newestChanges.inOrder(`list-creation:${titleId}:${nextName}`, [
      `list-creation:${nextName}`,
    ]);
    setInFlight(true);
    setDuplicate(false);

    let outcome: ListNameOutcome;
    try {
      outcome = await submit(nextName);
    } finally {
      sending.current = false;
      setInFlight(false);
    }

    if (outcome.ok) {
      message.landed();
      setName("");
      onCreated?.(outcome.list);
      return;
    }

    if (outcome.reason === "duplicate") {
      if (retried) message.landed();
      setDuplicate(true);
      return;
    }

    message.lost("create", {
      title: toastTitle(nextName),
      reference: outcome.reference,
      retry: () => void attempt(nextName, true),
    });
  }

  function onSubmit(event: React.FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (disabled) return;
    void attempt(trimmed);
  }

  return (
    <form onSubmit={onSubmit} className={`flex items-start gap-2.5 ${formClassName}`}>
      <div className={fieldClassName}>
        <label htmlFor={fieldId} className="sr-only">
          List name
        </label>
        {/* The field: `48px` (handoff §6), `field-well`'s inset ring rather than a border —
            `search-surface.tsx` has the reason, which is that a `2px` focus border would
            move the contents of a fixed-height field by a pixel and an inset shadow costs
            no layout. `aria-invalid` turns that same ring `danger` (`app/globals.css`). */}
        <div className="field-well flex h-12 items-center px-3.5">
          <input
            id={fieldId}
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              setDuplicate(false);
            }}
            maxLength={LIST_NAME_MAX_LENGTH}
            disabled={inFlight}
            aria-invalid={duplicate}
            aria-describedby={duplicate ? `${fieldId}-duplicate` : undefined}
            placeholder="Name a new list"
            autoComplete="off"
            className={`bg-transparent text-note text-text placeholder:text-dim focus:outline-none ${inputClassName}`}
          />
        </div>

        {/* Under the field, in `text` at 14/500, with the warning sign. The field's `danger`
            ring says it too. */}
        {duplicate ? (
          <p id={`${fieldId}-duplicate`} role="alert" className="mt-2 flex items-start gap-2 text-item font-medium wrap-anywhere text-text">
            <WarningSign className="mt-0.5 h-4 w-4" />
            You already have a list called &ldquo;{trimmed}&rdquo;.
          </p>
        ) : null}
      </div>

      {/* The disabled state here and not in `submitClassName` — every treatment needs it,
          so no caller gets the chance to leave it out. Two of them, because the button is
          disabled for two reasons: a write on the wire (`IN_FLIGHT`), or no name typed yet
          (`NOT_YET_ARMED`, handoff §8.5: *not armed until something is typed*). */}
      <button
        type="submit"
        disabled={disabled}
        className={`${submitClassName} ${inFlight ? IN_FLIGHT : NOT_YET_ARMED}`}
      >
        {inFlight ? pendingLabel : "New list"}
      </button>
    </form>
  );
}
