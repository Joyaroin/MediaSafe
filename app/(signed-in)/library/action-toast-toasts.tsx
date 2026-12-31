"use client";

import { useCallback, useRef, useSyncExternalStore } from "react";

import { focusMain } from "@/app/focus-main";

import type { RaisedAction } from "./action-toast";
import { actionToasts } from "./action-toast-store";
import { keepOffThePick } from "./keep-off-the-pick";

/** The bar, while it is up: kept off the pick's buttons, and its focus kept when it goes. */
function whileShown(bar: HTMLDivElement | null) {
  if (!bar) return;
  const stop = keepOffThePick(bar);
  return () => {
    stop();
    if (bar.contains(document.activeElement)) focusMain();
  };
}

const BUTTON =
  "min-h-11 max-w-full shrink-0 rounded-[var(--radius-full)] px-2 text-note font-semibold hover:bg-ground/10 focus-visible:outline-ground focus-visible:outline-offset-0 sm:px-3";
const noEarlier = () => 0;
const noSubscription = () => () => {};

function UndoBar({ offer }: { readonly offer: RaisedAction }) {
  function run(action: () => void): void {
    if (offer.canRun?.() === false) return;
    if (!actionToasts.dismiss(offer.id)) return;
    focusMain();
    action();
  }

  const also = offer.also;
  const countEarlier = also?.count ?? noEarlier;
  const count = useSyncExternalStore(also?.subscribe ?? noSubscription, countEarlier, countEarlier);
  const undo = useRef<HTMLButtonElement>(null);
  const focusUndoWhenRemoved = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) undo.current?.focus({ preventScroll: true });
    };
  }, []);

  return (
    <div
      ref={whileShown}
      data-undo-bar=""
      className="undo-bar pointer-events-auto flex shrink-0 flex-col rounded-[var(--radius-5)] bg-text px-4 pt-3 pb-1 text-ground shadow-[0_16px_40px_rgb(0_0_0/0.25)]"
    >
      <div aria-hidden="true" className="min-h-0 overflow-y-auto">
        <p className="line-clamp-2 text-item font-semibold wrap-anywhere">{offer.title}</p>
        {offer.episode ? (
          <p className="line-clamp-2 text-note wrap-anywhere">{offer.episode}</p>
        ) : null}
        <p className="line-clamp-2 text-note wrap-anywhere">{offer.message ?? "Watched."}</p>
      </div>
      <div className="-mr-1 flex shrink-0 flex-wrap items-center justify-end">
        {also && count > 0 ? (
          <button
            ref={focusUndoWhenRemoved}
            type="button"
            onClick={() => { if (also.count() > 0) run(also.run); }}
            className={BUTTON}
          >
            Also mark {count.toLocaleString("en-GB")} earlier
          </button>
        ) : null}
        <button
          ref={undo}
          type="button"
          onClick={() => run(offer.undo)}
          aria-label={offer.undoLabel}
          className={BUTTON}
        >
          Undo
        </button>
      </div>
    </div>
  );
}

export function ActionToasts() {
  const { offer } = useSyncExternalStore(
    actionToasts.subscribe,
    actionToasts.get,
    actionToasts.get,
  );
  const said = (offer?.message ?? "Watched.").replace(/\.$/, "");
  const announcement = offer
    ? [offer.title, offer.episode, said, "You can undo this."].filter(Boolean).join(". ")
    : "";

  return (
    <>
      <span role="status" className="sr-only">
        {offer ? <span key={offer.id}>{announcement}</span> : null}
      </span>
      {offer ? <UndoBar key={offer.id} offer={offer} /> : null}
    </>
  );
}
