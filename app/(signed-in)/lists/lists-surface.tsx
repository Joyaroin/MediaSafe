"use client";

import type { ListOverview } from "@/db/access";
import { CreateListForm } from "./create-list-form";
import { EmptyLists } from "./empty-lists";
import { ListRow } from "./list-row";

/**
 * The lists — the create form and a row per list — drawn by Library's Lists tab (issue
 * #357). It was also drawn by `/lists` under its own heading until the UI overhaul made that
 * route a redirect here.
 *
 * Draws the server's read as it is given, with no copy of its own (#878): a write that busts
 * the `lists` tag while this screen is up, *Try again* on a lost rename or take-off among
 * them, sends the rows again, and a copy would not take them. A new list arrives the same
 * way. Delete is no longer here: it moved to the list's own page with Charcoal (issue #402),
 * which navigates back to a fresh render of this screen.
 */
export function ListsPanel({ lists }: { readonly lists: readonly ListOverview[] }) {
  return (
    <>
      <div className="px-gutter pt-3 lg:px-10">
        <CreateListForm />
      </div>

      {lists.length === 0 ? (
        <EmptyLists />
      ) : (
        <ul className="flex flex-col gap-2 px-gutter pt-4 pb-6 lg:px-10">
          {lists.map((list) => (
            <ListRow key={list.id} list={list} />
          ))}
        </ul>
      )}
    </>
  );
}
