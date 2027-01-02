"use client";

import { newestChanges } from "@/errors/newest-change";
import type { TitleKind } from "@/tmdb/mirror";

/**
 * One message for a title's place in the library, whichever screen it was asked on — issues
 * #222, #550 and #861. `inOrder` (`errors/newest-change.ts`) keeps it: it is about the press
 * made last, an older press's answer changes nothing once a newer one's is in, and a newer
 * add or removal that lands takes it away.
 *
 * `"use client"` for `errors/write-failure.ts`'s reason: module state on the server is shared
 * by every account.
 */

/**
 * What a lost press leaves undone — issue #550.
 *
 *  - `add` — put the title in the library, and nothing else.
 *  - `seen-all` — record it as watched: the unowned title page's *I've seen it* and Search's
 *    *Seen it all* / *Seen it*.
 *  - `switch-back` — take a `seen-all` back: Search's *Not started*, or *Seen it* pressed off.
 *
 * The same one lost again says nothing new. A different one takes the message's place, so
 * its *Try again* is what was asked last: a lost *Add — watched* is never answered by a
 * plain add's retry, which would leave the watches out and read as landed.
 */
export type AddIntention = "add" | "seen-all" | "switch-back";

/**
 * Number a press that adds to or removes from the library, as it is made. Tell it how the
 * press went: `landed()`, or `lost(intention, write)`.
 */
export function libraryPress(kind: TitleKind, tmdbId: number, changes = newestChanges) {
  const press = changes.inOrder(`library:${kind}:${tmdbId}`);
  return {
    landed: () => press.landed(),
    lost: (intention: AddIntention, write: Parameters<typeof press.lost>[1]) =>
      press.lost(intention, write),
  };
}
