"use client";

import { useRef } from "react";

import { reorderListAction, type ReorderListOutcome } from "@/app/(signed-in)/lists/actions";
import type { ListDetailTitleRow } from "@/db/access";
import { referenceFor } from "@/errors/reference";
import { rethrowFromWrite } from "@/errors/signed-out";
import { writeFailures, type WriteFailureHandle } from "@/errors/write-failure";
import type { ListOrder } from "./list-order";

/**
 * Moving a title to a new place in a list — the save behind `reorderable-title-list.tsx`'s
 * drag and arrow keys. `list-order.ts` puts it on screen and takes it off again if lost.
 *
 * One alert per title, as `take-off.ts` has. A title moved somewhere else and lost replaces
 * its alert, as `catalogue/lost-add.ts` does, since the old *Try again* would send the old
 * place; the same move lost again raises no second one. A move that lands takes down its own
 * title's alert and no other.
 */
export function useReorder({
  listId,
  list,
}: {
  readonly listId: string;
  readonly list: ListOrder;
}): (title: ListDetailTitleRow, position: number) => void {
  const lost = useRef(new Map<string, { handle: WriteFailureHandle; position: number }>());

  async function move(title: ListDetailTitleRow, position: number) {
    const { titleId } = title;
    const answer = list.send({ kind: "move", titleId, position });
    const outcome = await attemptReorder(listId, titleId, position);
    answer(outcome.ok);

    const raised = lost.current.get(titleId);
    if (outcome.ok) {
      raised?.handle.resolve();
      lost.current.delete(titleId);
      return;
    }

    if (raised?.handle.standing()) {
      if (raised.position === position) return;
      raised.handle.resolve();
    }
    lost.current.set(titleId, {
      position,
      handle: writeFailures.raise({
        title: title.name,
        reference: outcome.reference,
        retry: () => void move(title, position),
      }),
    });
  }

  return (title, position) => void move(title, position);
}

export async function attemptReorder(
  listId: string,
  titleId: string,
  newPosition: number,
): Promise<ReorderListOutcome> {
  try {
    return await reorderListAction(listId, titleId, newPosition);
  } catch (error) {
    rethrowFromWrite(error);
    return { ok: false, reference: referenceFor(error, { surface: "lists" }) };
  }
}
