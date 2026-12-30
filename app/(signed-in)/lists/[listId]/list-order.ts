"use client";

import { useLayoutEffect, useState } from "react";

import type { ListDetailTitleRow } from "@/db/access";

/**
 * Who owns a list's order on screen — issue #756. One rule: **once every answer is in, the
 * order on screen is the server's.**
 *
 * So no write remembers the order from before itself, to be put back if it is lost. What is
 * held is the server's order as far as the answers say, and the writes still out; the screen
 * is the first with the second made to it. A lost write drops out and the rest still stand.
 * Next sends a tab's Server Actions one at a time, so they are answered in the order sent.
 *
 * Every write to a list's titles from its page goes through here: a move (`reorder.ts`), and
 * taking a title off and putting it back (`take-off.ts`).
 */

export interface ListMove {
  readonly kind: "move";
  readonly titleId: string;
  readonly position: number;
  /** An Undo's, sending the title back to where it came off: the reader did not choose it. */
  readonly back?: true;
}

export type ListChange =
  | ListMove
  | { readonly kind: "take-off"; readonly titleId: string }
  | { readonly kind: "add"; readonly title: ListDetailTitleRow };

export interface ListOrder {
  /** What is on screen. */
  shown(): readonly ListDetailTitleRow[];
  /**
   * A write going out: on screen at once. Call the result with whether it landed. It answers
   * with the place the server had the title before this write, `0` if it did not hold it.
   */
  send(change: ListChange): (landed: boolean) => number;
  /** The newest move of this title still out, if one is. */
  moving(titleId: string): ListMove | undefined;
  /** A write that was not shown while it was out, and landed. */
  landed(change: ListChange): void;
  /**
   * The page was read again: this is what the server holds. A landed write's answer brings
   * such a read, which also covers what no answer here can say: a write whose answer was
   * lost after the server did it, and one sent from a page of this list since left.
   */
  read(titles: readonly ListDetailTitleRow[]): void;
}

export function createListOrder(
  seed: readonly ListDetailTitleRow[],
  show: (order: readonly ListDetailTitleRow[]) => void,
): ListOrder {
  let lastRead = seed;
  let server: readonly ListDetailTitleRow[] = [...seed];
  const out: { readonly change: ListChange }[] = [];

  const shown = () => out.reduce((titles, one) => changed(titles, one.change), server);

  return {
    shown,

    moving: (titleId) =>
      out
        .map(({ change }) => change)
        .filter((change) => change.kind === "move")
        .findLast((change) => change.titleId === titleId),

    send(change) {
      const write = { change };
      out.push(write);
      show(shown());

      return (landed) => {
        out.splice(out.indexOf(write), 1);
        const titleId = change.kind === "add" ? change.title.titleId : change.titleId;
        const had = server.findIndex((one) => one.titleId === titleId) + 1;
        if (landed) server = changed(server, change);
        show(shown());
        return had;
      };
    },

    landed(change) {
      server = changed(server, change);
      show(shown());
    },

    read(titles) {
      if (titles === lastRead) return;
      lastRead = titles;
      server = titles;
      show(shown());
    },
  };
}

/** A list page's order: `read` is the page's own server read, and `list` takes its writes. */
export function useListOrder(read: readonly ListDetailTitleRow[]): {
  readonly order: readonly ListDetailTitleRow[];
  readonly list: ListOrder;
} {
  const [order, setOrder] = useState(read);
  const [list] = useState(() => createListOrder(read, setOrder));

  useLayoutEffect(() => list.read(read), [list, read]);

  return { order, list };
}

/**
 * What the server does with a write, in `db/access.ts`: `reorderListMembership` refuses a
 * title the list does not hold and a place outside `1..count`; `removeTitleFromList` closes
 * the gap, and finds nothing to do for a title already off; `addTitleToList` puts a title at
 * the end, and leaves one already there where it is. Positions are renumbered `1..length`,
 * so a row's printed number and what is persisted never disagree.
 */
function changed(
  titles: readonly ListDetailTitleRow[],
  change: ListChange,
): readonly ListDetailTitleRow[] {
  const copy = titles.slice();

  if (change.kind === "add") {
    if (copy.some((one) => one.titleId === change.title.titleId)) return titles;
    copy.push(change.title);
  } else {
    const from = copy.findIndex((one) => one.titleId === change.titleId);
    if (from === -1) return titles;
    if (change.kind === "move" && (change.position < 1 || change.position > copy.length)) {
      return titles;
    }
    const [moved] = copy.splice(from, 1);
    if (change.kind === "move") copy.splice(change.position - 1, 0, moved);
  }

  return copy.map((one, index) => ({ ...one, position: index + 1 }));
}
