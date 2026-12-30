"use client";

import { useState, useSyncExternalStore } from "react";

import { createArrival } from "./signed-out";

/**
 * What sign-in says to a reader a lost write sent there — issue #697.
 *
 * Not `SignInFailure`: nothing failed about signing in, and there is no reference id. It
 * is a sentence in the page's own note text, above whatever `SignInSurface` draws, so the
 * installed app's instruction has it too.
 */
export function SignedOutNote() {
  const [arrival] = useState(createArrival);
  // The server has no tab storage to read, so it draws none and the browser corrects it.
  const lost = useSyncExternalStore(arrival.subscribe, arrival.read, () => false);

  return (
    // Always there, so a screen reader hears the sentence arrive in it.
    <div role="status">
      {lost ? (
        <p className="mt-3.5 text-note leading-relaxed text-dim">
          You were signed out, so your last change was not saved. Sign in and make it again.
        </p>
      ) : null}
    </div>
  );
}
