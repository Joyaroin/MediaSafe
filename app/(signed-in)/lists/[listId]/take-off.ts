"use client";

import { useRef, useState, type Dispatch, type SetStateAction } from "react";

import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";
import {
  addTitleToListAction,
  removeTitleFromListAction,
  type AddTitleToListActionOutcome,
  type RemoveFromListActionOutcome,
} from "@/app/(signed-in)/lists/actions";
import type { ListDetailTitleRow } from "@/db/access";
import { referenceFor } from "@/errors/reference";
import { rethrowFromWrite } from "@/errors/signed-out";
import { writeFailures, type WriteFailureHandle } from "@/errors/write-failure";
import { createListOrder, type ListOrder } from "./list-order";

/**
 * Taking a title off a list — issue #357; there was no way to before. Shared by both of
 * list detail's views, so the icon grid and the reorderable list offer the same act.
 *
 * Optimistic: the row goes on the press and the rows after it close up. A lost write puts
 * it back and raises the write-failure toast (one per title, never one per attempt); a
 * landed one raises the action toast, whose Undo puts the title back where it was.
 * `list-order.ts` keeps what is on screen.
 */
export function useTakeOff(
  props: {
    readonly listId: string;
    readonly listName: string;
  } & (
    | {
        /** The list's order, shared with its other writes. */
        readonly list: ListOrder;
      }
    | {
        /** With no `list`, this hook is the only writer and keeps the order itself. */
        readonly order: readonly ListDetailTitleRow[];
        readonly setOrder: Dispatch<SetStateAction<readonly ListDetailTitleRow[]>>;
      }
  ),
): (title: ListDetailTitleRow) => void {
  const { listId, listName } = props;
  const [list] = useState(() =>
    "list" in props ? props.list : createListOrder(props.order, props.setOrder),
  );
  const lost = useRef(new Map<string, { handle: WriteFailureHandle; does: Press }>());
  const removing = useRef(new Set<string>());

  /* One alert per title, and it is the newest press's. Each press here sends one write, and
     writes are answered in the order sent, so a loss being raised is of a press newer than
     the alert standing. */

  function raiseLost(
    title: ListDetailTitleRow,
    does: Press,
    reference: string | null,
    retry: () => void,
  ) {
    const raised = lost.current.get(title.titleId);
    if (raised?.handle.standing()) {
      if (raised.does === does) return;
      raised.handle.resolve();
    }
    lost.current.set(title.titleId, {
      does,
      handle: writeFailures.raise({ title: title.name, reference, retry }),
    });
  }

  function settleLost(title: ListDetailTitleRow) {
    lost.current.get(title.titleId)?.handle.resolve();
    lost.current.delete(title.titleId);
  }

  /** `cameOff` is a retry's: where the attempt that was lost took the title from, for when
   *  the order held here no longer has it. */
  async function takeOff(title: ListDetailTitleRow, cameOff = 0) {
    const { titleId } = title;
    const position = list.shown().findIndex((one) => one.titleId === titleId) + 1 || cameOff;
    if (position === 0 || removing.current.has(titleId)) return;
    const bar = actionToasts.begin();

    removing.current.add(titleId);
    const answer = list.send({ kind: "take-off", titleId });
    const outcome = await attemptRemove(listId, titleId).finally(() => removing.current.delete(titleId));
    // Where the server had it, which a move lost on the way here may not have been.
    const had = answer(outcome.ok) || position;
    if (!outcome.ok) {
      raiseLost(title, "take off", outcome.reference, () => void takeOff(title, position));
      return;
    }

    settleLost(title);
    bar.show({
      title: title.name,
      message: `Taken off ${listName}.`,
      undo: () => void putBack(title, had),
    });
  }

  /** Undo: the title goes back in at the position it came off, in one write. */
  async function putBack(title: ListDetailTitleRow, position: number) {
    const answer = list.send({ kind: "add", title, position });
    const added = await attemptAdd(listId, title.titleId, position);
    answer(added.ok);
    if (!added.ok) {
      raiseLost(title, "put back", added.reference, () => void putBack(title, position));
      return;
    }

    settleLost(title);
  }

  return (title) => void takeOff(title);
}

/** A press on a title, by what losing it leaves undone. */
type Press = "take off" | "put back";

async function attemptRemove(
  listId: string,
  titleId: string,
): Promise<RemoveFromListActionOutcome> {
  try {
    return await removeTitleFromListAction(listId, titleId);
  } catch (error) {
    rethrowFromWrite(error);
    return { ok: false, reference: referenceFor(error, { surface: "lists" }) };
  }
}

async function attemptAdd(
  listId: string,
  titleId: string,
  place: number,
): Promise<AddTitleToListActionOutcome> {
  try {
    return await addTitleToListAction(listId, titleId, place);
  } catch (error) {
    rethrowFromWrite(error);
    return { ok: false, reference: referenceFor(error, { surface: "lists" }) };
  }
}
