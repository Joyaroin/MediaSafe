"use client";

import { useRef, useState } from "react";

import { GHOST_RECOVERY_COMPACT } from "@/errors/recovery-buttons";
import { referenceFor } from "@/errors/reference";
import { writeFailures, type WriteFailureHandle } from "@/errors/write-failure";
import { askAuth } from "@/lib/auth-client";

/**
 * Sign out other devices — issue #124, the second third of the Account section.
 *
 * *Adham chose to stay signed in on the current device, which makes the
 * usual label a lie.* This ends every session but this one, and the label says exactly
 * that rather than "sign out everywhere".
 *
 * ── Revocation is real, and for the same reason `SignOutButton` already establishes ────
 *
 * `authClient.revokeOtherSessions()` posts to Better Auth's own `/revoke-other-sessions`,
 * which deletes every session row for this account except the one the request itself
 * carries. `lib/auth.ts` turns off the session cookie cache precisely so there is no
 * signed copy of a revoked session left to keep answering yes — the same fact
 * `SignOutButton`'s docblock gives, and it holds here without repeating the mechanism.
 * Nothing here is a cookie trick; it is a row on another device actually gone.
 *
 * ── No count, no list — and no failure state to roll back to ───────────────────────────
 *
 * Both are forbidden outright: *no session list — that is admin chrome.* This
 * control has one thing to say either way — it worked, or it did not — and the response
 * body is not even read for a count. Pressing it with nothing else signed in is not
 * checked for separately: Better Auth's endpoint deletes zero rows exactly as happily as
 * it deletes several, so "no other sessions" and "several, now gone" are the same success
 * with nothing to tell apart.
 *
 * ── Why a failure raises the toast rather than the inline region `SignOutButton` uses ──
 *
 * The acceptance criteria ask for it directly — *a failed revocation raises the
 * persistent toast* — and the blast radius supports it: unlike a failed sign-out, the
 * reader's own session is never in question here, so this page keeps working and nothing
 * about it looks broken. That is exactly AGENTS.md's *one write was lost* row, not its
 * *a sign-in did not happen* row.
 *
 * ── `title` carries this control's own label, deliberately ─────────────────────────────
 *
 * `errors/write-failure.ts`'s `LostWrite` names its required field `title` for *the
 * affected title* and `welcome-surface.tsx` documents the case where that shape cannot
 * represent an account-level write — read on its own, this looks like the same case, and
 * the honest move would be `welcome-surface.tsx`'s inline treatment instead.
 *
 * It is not the same case, and this is checked rather than assumed: issue #123, the
 * sibling ticket building Settings' Profile field in this same step, gives the identical
 * failure the identical shape — *a failed save raises the persistent toast **naming what
 * failed**, with no episode* — for `user.name`, which is no more a library title than a
 * revoked session is. Two step-7 tickets independently reusing the toast for a titleless
 * write, in the same words, is a pattern rather than one ticket's imprecise phrasing:
 * Settings' account-level writes name *what failed* in the slot `welcome-surface.tsx` was
 * written for a title, superseding that earlier precedent for this newer set of controls
 * rather than being a mistaken departure from it. `title` here is that name, not a title
 * from the library — "Sign out other devices", not "Severance" — and the toast reads as a
 * labelled failure rather than a mis-attributed one.
 */
export function SignOutOtherDevicesButton() {
  const [inFlight, setInFlight] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const raised = useRef<WriteFailureHandle | null>(null);
  const running = useRef(false);

  async function revoke(): Promise<void> {
    // The message's *Try again* stays pressable while one of these runs.
    if (running.current) return;
    running.current = true;
    setSucceeded(false);
    setInFlight(true);

    const { error } = await askAuth((client) => client.revokeOtherSessions());

    running.current = false;
    setInFlight(false);

    if (error) {
      // One toast per lost write, not one per attempt (AGENTS.md) — but only while the
      // reader can still see it, the same guard `display-name-control.tsx` and
      // `add-to-list-control.tsx` use. (`RatingControl` and `AbandonControl` were the two
      // named here until both were retired; the guard is the same one they used.)
      if (raised.current?.standing()) return;
      raised.current = writeFailures.raise({
        title: "Sign out other devices",
        reference: referenceFor(
          new Error("Revoking other sessions did not reach the server."),
        ),
        retry: () => void revoke(),
      });
      return;
    }

    raised.current?.resolve();
    raised.current = null;
    setSucceeded(true);
  }

  return (
    <div>
      <button
        type="button"
        onClick={() => void revoke()}
        disabled={inFlight}
        className={`${GHOST_RECOVERY_COMPACT} w-full`}
      >
        {inFlight ? "Signing out other devices" : "Sign out other devices"}
      </button>

      {succeeded ? (
        <p className="mt-2 text-meta text-dim">Other devices are signed out.</p>
      ) : null}
    </div>
  );
}
