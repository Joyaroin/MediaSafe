"use client";

import { ReadFailure } from "@/errors/read-failure";
import { referenceForBoundary } from "@/errors/reference";
import { BackToListsBar } from "../back-to-lists-bar";
import { NavTransition } from "../../nav-transition";

/**
 * A list did not load. The segment boundary for `[listId]` — same shape as
 * `titles/[entryId]/error.tsx`: the root boundary (`app/error.tsx`) would replace the
 * whole page rather than saying which surface failed, and `lists/error.tsx` covers the
 * index but not a row's own contents underneath it.
 *
 * The back link stays on screen through the failure, same reasoning as the title-detail
 * boundary: a list that failed to load is still a page you should be able to leave.
 */
export default function ListDetailReadFailure({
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
        <BackToListsBar />

        <div className="px-gutter py-5">
          <ReadFailure reference={reference} retry={retry} />
        </div>
      </main>
    </NavTransition>
  );
}
