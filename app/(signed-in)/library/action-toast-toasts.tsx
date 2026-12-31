"use client";

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
} from "react";

import { THE_BUTTON_REGISTER } from "@/app/accent-meaning";
import { focusMain } from "@/app/focus-main";
import { posterSrc } from "@/app/poster";

import { actionWords, type RaisedAction } from "./action-toast";
import { ACTION_TOAST_DURATION_MS, actionToasts } from "./action-toast-store";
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

const UNDO = `${THE_BUTTON_REGISTER.solid} not-disabled:hover:filled-pointed inline-flex min-h-[max(44px,2.75rem)] shrink-0 items-center justify-center gap-[7px] whitespace-nowrap rounded-[var(--radius-full)] px-4 text-note font-semibold`;
/* Its ring is drawn inside it: outside, the card's edge would cut it off. */
const ALSO =
  "block min-h-[max(44px,2.75rem)] w-full rounded-b-[var(--radius-undo)] border-t border-hair px-4 py-2 text-note font-medium hover:quiet-fill focus-visible:outline-offset-[-3px]";
const noEarlier = () => 0;
const noSubscription = () => () => {};

function UndoBar({
  offer,
  leaving,
  onLeft,
}: {
  readonly offer: RaisedAction;
  /** Its offer is gone, and it is fading out. */
  readonly leaving: boolean;
  readonly onLeft: () => void;
}) {
  function run(action: () => void): void {
    if (offer.canRun?.() === false) return;
    if (!actionToasts.dismiss(offer.id)) return;
    focusMain();
    action();
  }

  const also = offer.also;
  const countEarlier = also?.count ?? noEarlier;
  const live = useSyncExternalStore(also?.subscribe ?? noSubscription, countEarlier, countEarlier);
  /* A message that is leaving keeps what it said: pressing *Also mark* takes the count to 0. */
  const [count, setCount] = useState(live);
  if (!leaving && count !== live) setCount(live);

  const [broken, setBroken] = useState(false);
  const poster = offer.posterPath && !broken ? posterSrc(offer.posterPath, 44) : null;

  const card = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (leaving && card.current?.contains(document.activeElement)) focusMain();
  }, [leaving]);

  const undo = useRef<HTMLButtonElement>(null);
  const focusUndoWhenRemoved = useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (document.activeElement === button) undo.current?.focus({ preventScroll: true });
    };
  }, []);

  /* While the card slides in, *Undo* is not yet where it lands. A press there is *Undo*'s all the
     same: the box round the card doesn't slide, so nothing behind it can be pressed. */
  function pressOnTheWay(event: MouseEvent<HTMLDivElement>) {
    const button = undo.current;
    if (!button || !card.current || (event.target as Element).closest("button")) return;
    const slid = event.currentTarget.getBoundingClientRect().top - card.current.getBoundingClientRect().top;
    const { left, right, top, bottom } = button.getBoundingClientRect();
    const { clientX: x, clientY: y } = event;
    if (x >= left && x <= right && y >= top + slid && y <= bottom + slid) run(offer.undo);
  }

  return (
    <div
      ref={whileShown}
      data-undo-bar=""
      data-leaving={leaving || undefined}
      aria-hidden={leaving || undefined}
      onClick={pressOnTheWay}
      onAnimationEnd={(event) => {
        if (event.animationName === "undo-leave") onLeft();
      }}
      className="undo-bar pointer-events-auto flex shrink-0 flex-col"
    >
      <div
        ref={card}
        className="undo-card @container relative min-h-0 overflow-x-hidden overflow-y-auto rounded-[var(--radius-undo)]"
      >
        <div
          className={`flex min-h-[64px] items-center gap-3 pr-2.5 ${poster ? "@max-[340px]:pl-[18px]" : "pl-[18px]"}`}
        >
          {poster ? (
            <span className="relative w-[44px] shrink-0 self-stretch bg-sunk @max-[340px]:hidden">
              {/* The picture is out of the flow, so that its own shape never makes the row taller. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={poster}
                alt=""
                aria-hidden="true"
                onError={() => setBroken(true)}
                className="absolute inset-0 h-full w-full object-cover"
              />
            </span>
          ) : null}
          <div aria-hidden="true" className="min-w-0 flex-1 py-2">
            <p className="truncate text-note leading-5 font-semibold">{offer.title}</p>
            <p className="truncate text-meta leading-[1.125rem] text-dim">{actionWords(offer).line}</p>
          </div>
          <button
            ref={undo}
            type="button"
            tabIndex={leaving ? -1 : undefined}
            onClick={() => run(offer.undo)}
            aria-label={offer.undoLabel}
            className={UNDO}
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-[18px] w-[18px]"
            >
              <path d="M8.5 5 4 9.5 8.5 14M4.5 9.5H15a5 5 0 0 1 0 10h-3" />
            </svg>
            Undo
          </button>
        </div>
        {also && count > 0 ? (
          <button
            ref={focusUndoWhenRemoved}
            type="button"
            tabIndex={leaving ? -1 : undefined}
            onClick={() => { if (also.count() > 0) run(also.run); }}
            className={ALSO}
          >
            Also mark {count.toLocaleString("en-GB")} earlier
          </button>
        ) : null}
        <span
          aria-hidden="true"
          data-undo-time=""
          className="undo-time"
          style={{ animationDuration: `${ACTION_TOAST_DURATION_MS}ms` }}
        />
      </div>
    </div>
  );
}

/** Whether a message that is going is seen to go. With reduced motion it is simply gone. */
const fades = () => window.matchMedia("(prefers-reduced-motion: no-preference)").matches;

export function ActionToasts() {
  const { offer } = useSyncExternalStore(
    actionToasts.subscribe,
    actionToasts.get,
    actionToasts.get,
  );
  /* What is drawn outlives its offer while it leaves. A newer offer takes its place at once. */
  const [drawn, setDrawn] = useState(offer);
  if (offer ? drawn !== offer : drawn !== null && !fades()) setDrawn(offer);
  const shown = offer ?? drawn;

  return (
    <>
      <span role="status" className="sr-only">
        {offer ? <span key={offer.id}>{actionWords(offer).spoken}</span> : null}
      </span>
      {shown ? (
        <UndoBar key={shown.id} offer={shown} leaving={offer === null} onLeft={() => setDrawn(null)} />
      ) : null}
    </>
  );
}
