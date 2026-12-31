import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";

const MESSAGE = "Put away until tomorrow.";

export function offerPutAwayUndo(title: string, undo: () => void): void {
  actionToasts.begin().show({ title, message: MESSAGE, undo });
}

export function dismissPutAwayUndo(): void {
  const { offer } = actionToasts.get();
  if (offer?.message === MESSAGE) actionToasts.dismiss(offer.id);
}
