import { actionToasts } from "@/app/(signed-in)/library/action-toast-store";

const MESSAGE = "Put away until tomorrow.";

export function offerPutAwayUndo(
  title: string,
  undo: () => void,
  posterPath: string | null = null,
): void {
  actionToasts.begin().show({ title, message: MESSAGE, posterPath, undo });
}

export function dismissPutAwayUndo(): void {
  const { offer } = actionToasts.get();
  if (offer?.message === MESSAGE) actionToasts.dismiss(offer.id);
}
