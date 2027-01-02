"use client";

import { reorderListAction, type ReorderListOutcome } from "@/app/(signed-in)/lists/actions";
import type { ListDetailTitleRow } from "@/db/access";
import { newestChanges } from "@/errors/newest-change";
import { referenceFor } from "@/errors/reference";
import { rethrowFromWrite } from "@/errors/signed-out";
import type { ListOrder } from "./list-order";

/**
 * Moving a title to a new place in a list — the save behind `reorderable-title-list.tsx`'s
 * drag and arrow keys. `list-order.ts` puts it on screen and takes it off again if lost.
 *
 * One message for a title's place, shared across visits.
 */
export function useReorder({
  listId,
  list,
}: {
  readonly listId: string;
  readonly list: ListOrder;
}): (title: ListDetailTitleRow, position: number) => void {
  async function move(title: ListDetailTitleRow, position: number) {
    const { titleId } = title;
    const part = `list-title:${listId}:${titleId}:position`;
    const message = newestChanges.inOrder(part);
    const answer = list.send({ kind: "move", titleId, position });
    const outcome = await attemptReorder(listId, titleId, position);
    answer(outcome.ok);

    if (outcome.ok) {
      message.landed([part, `list-delete:${listId}`]);
      return;
    }
    if ("reason" in outcome) {
      message.landed();
      return;
    }

    message.lost(String(position), {
      title: title.name,
      reference: outcome.reference,
      retry: () => void move(title, position),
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
