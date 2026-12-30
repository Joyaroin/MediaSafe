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
import { attemptReorder } from "./reorder";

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
  const lost = useRef(new Map<string, WriteFailureHandle>());
  const removing = useRef(new Set<string>());
  /** The titles an Undo is putting back now, and the place each is going to. */
  const returning = useRef(new Map<string, number>());

  function raiseLost(title: ListDetailTitleRow, reference: string | null, retry: () => void) {
    if (lost.current.get(title.titleId)?.standing()) return;
    lost.current.set(title.titleId, writeFailures.raise({ title: title.name, reference, retry }));
  }

  function settleLost(title: ListDetailTitleRow) {
    lost.current.get(title.titleId)?.resolve();
    lost.current.delete(title.titleId);
  }

  /** `cameOff` is a retry's: where the attempt that was lost took the title from, for when
   *  the order held here no longer has it. */
  async function takeOff(title: ListDetailTitleRow, cameOff = 0) {
    const { titleId } = title;
    const position = list.shown().findIndex((one) => one.titleId === titleId) + 1 || cameOff;
    if (position === 0 || removing.current.has(titleId)) return;
    const press = actionToasts.begin();
    // Taken off again before it was back: the place it is going to is the one it came off.
    const goingTo = returning.current.get(titleId);

    removing.current.add(titleId);
    const answer = list.send({ kind: "take-off", titleId });
    const outcome = await attemptRemove(listId, titleId).finally(() => removing.current.delete(titleId));
    // Where the server had it, which a move lost on the way here may not have been.
    const had = answer(outcome.ok) || position;
    if (!outcome.ok) {
      raiseLost(title, outcome.reference, () => void takeOff(title, position));
      return;
    }

    settleLost(title);
    press.show({
      title: title.name,
      message: `Taken off ${listName}.`,
      undo: () => void putBack(title, goingTo ?? had),
    });
  }

  /** Undo: the title goes back in at the position it came off. */
  async function putBack(title: ListDetailTitleRow, position: number) {
    returning.current.set(title.titleId, position);
    await addBack(title, position).finally(() => returning.current.delete(title.titleId));
  }

  async function addBack(title: ListDetailTitleRow, position: number) {
    const move = { kind: "move", titleId: title.titleId, position } as const;
    const add = list.send({ kind: "add", title });
    const ahead = list.send(move);

    const added = await attemptAdd(listId, title.titleId);
    // The move is not sent yet. It goes below, behind whatever was sent since the add.
    ahead(false);
    add(added.ok);
    if (!added.ok) {
      raiseLost(title, added.reference, () => void putBack(title, position));
      return;
    }

    // The reader has moved it since Undo. Their move was sent first, and this one would
    // override it.
    if (list.moving(title.titleId)) return settleLost(title);

    // The title is back on the list — at its end, which is where an add lands. A lost move
    // leaves it there, where the server has it.
    const answer = list.send(move);
    const placed = await attemptReorder(listId, title.titleId, position);
    const held = answer(placed.ok);
    if (!placed.ok) {
      // Taken off again while the add was out, it has no place to lose.
      if (held) raiseLost(title, placed.reference, () => void moveBack(title, position));
      return;
    }

    settleLost(title);
  }

  /** The retry for a put-back whose add landed and whose move did not. */
  async function moveBack(title: ListDetailTitleRow, position: number) {
    const placed = await attemptReorder(listId, title.titleId, position);
    if (!placed.ok) return raiseLost(title, placed.reference, () => void moveBack(title, position));
    list.landed({ kind: "move", titleId: title.titleId, position });
    settleLost(title);
  }

  return (title) => void takeOff(title);
}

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

async function attemptAdd(listId: string, titleId: string): Promise<AddTitleToListActionOutcome> {
  try {
    return await addTitleToListAction(listId, titleId);
  } catch (error) {
    rethrowFromWrite(error);
    return { ok: false, reference: referenceFor(error, { surface: "lists" }) };
  }
}
