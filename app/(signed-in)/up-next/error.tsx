"use client";

import { ReadFailure } from "@/errors/read-failure";
import { referenceForBoundary } from "@/errors/reference";
import { UpNextHeading } from "./up-next-heading";
import { NavTransition } from "../nav-transition";

/**
 * Up next did not load. The same shape `app/(signed-in)/library/error.tsx` and
 * `app/(signed-in)/titles/[entryId]/error.tsx` already use, for the identical reason:
 * `app/error.tsx` would replace the whole page, telling a reader something failed without
 * telling them it was the deck.
 *
 * This is the surface `AGENTS.md`'s rule bites hardest on: a failed read here must never
 * be mistaken for `up-next-nothing.tsx`'s *nothing queued for tonight* — the exact failure
 * `tvtracker` shipped for its whole life, on the one screen this app opens on.
 */
export default function UpNextReadFailure({
  error,
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  const reference = referenceForBoundary(error);

  return (
    <NavTransition>
      <main className="flex w-full flex-1 flex-col">
        <div className="px-gutter pt-5 lg:px-10 lg:pt-8">
          <UpNextHeading />
        </div>

        <div className="px-gutter py-5 lg:px-10">
          <ReadFailure reference={reference} retry={retry} />
        </div>
      </main>
    </NavTransition>
  );
}
