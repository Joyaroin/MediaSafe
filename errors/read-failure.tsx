"use client";

import {
  FAILURE_HEADING,
  FAILURE_PROSE,
  FAILURE_SECTION,
} from "./failure-treatment";
import { ERROR_RECOVERY } from "./recovery-buttons";
import { ReferenceLine } from "./reference-line";
import { WarningSign } from "./warning-sign";

/**
 * The read-failure treatment (issue #397, handoff §9; spec #638, section 3): inline,
 * left-aligned, in the failure panel (`failure-treatment.ts`), a warning sign beside a
 * Row-size sans heading in `text`, the sentence that says nothing else was affected, a solid
 * *Try again*, and a dim tabular reference id.
 *
 * ── Why it must never read as an empty state ──────────────────────────────────────
 *
 * An empty state has none of the `danger` line, the sign and *Try again*. Its words say the
 * place is *empty*; this one's say the place *did not load*, and only this one carries a
 * reference id.
 *
 * `tvtracker` is the reason. A failed read there returned `[]` and rendered the empty
 * library, so a database that was down and a library that was empty were the same screen.
 * The rule makes them structurally separate in the data path; this component is what
 * makes them separate on the glass. Do not drop the sign, *Try again* or the reference.
 */
export function ReadFailure({
  reference,
  retry,
}: {
  /** The Sentry event id, or `null` when Sentry is not configured. */
  reference: string | null;
  retry: () => void;
}) {
  return (
    <section className={FAILURE_SECTION}>
      <h2 className={FAILURE_HEADING}>
        <WarningSign />
        This did not load
      </h2>

      <p className={FAILURE_PROSE}>
        Something went wrong while MediaSafe was reading this. Nothing in your library has
        changed, and nothing has been lost. Try again — and if it keeps happening, the
        reference below identifies this exact failure.
      </p>

      <div className="mt-6 flex flex-wrap items-center gap-4">
        <button type="button" onClick={retry} className={ERROR_RECOVERY}>
          Try again
        </button>

        {reference === null ? null : <ReferenceLine reference={reference} />}
      </div>
    </section>
  );
}
