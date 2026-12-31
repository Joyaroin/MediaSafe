"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { watchMarks, type WatchMarkView } from "@/app/(signed-in)/library/watch-marks";
import { tossCard } from "./card-toss";
import {
  endHolds,
  filmSubject,
  finishedOnTonight,
  heldMarks,
  showsOf,
  tonightFacts,
  tonightScreen,
  type TonightData,
} from "./tonight-screen";
import type { TonightAnswer } from "./tonight-pick";

const UNWATCHED: WatchMarkView = { watched: false, watches: 0, phase: "unwatched", pending: false };

/** A store nothing has been written to: what the server renders from. */
const UNSEEN = { read: () => null };

/**
 * `tonight-screen.ts` over the app's own marks store, and the tossed card (#648): the pick
 * is copied and thrown aside when the **last** hold ends and it has nothing left to watch,
 * whichever card or row that hold was on. It is done as the store changes, while the DOM
 * still shows the old card and before the next one asks whether it rises from behind it.
 *
 * A closed *Been a while* draws no rows, so a mark on one of its shows that is in its hold,
 * or starts one (the alert's *Try again*), has its hold ended here.
 */
export function useTonightScreen(data: TonightData, beenAWhileOpen: boolean): TonightAnswer {
  const subscribe = useCallback((onChange: () => void) => subscribeAll(data, onChange), [data]);
  const facts = useSyncExternalStore(
    subscribe,
    () => tonightFacts(data, watchMarks),
    () => tonightFacts(data, UNSEEN),
  );

  const [last, setLast] = useState<TonightAnswer | null>(null);
  const screen = useMemo(() => {
    void facts;
    return tonightScreen(data, watchMarks, last, beenAWhileOpen);
  }, [data, facts, last, beenAWhileOpen]);
  if (screen !== last) setLast(screen);

  const drawn = useRef(screen);
  const open = useRef(beenAWhileOpen);
  useLayoutEffect(() => {
    drawn.current = screen;
    open.current = beenAWhileOpen;
  }, [screen, beenAWhileOpen]);

  useEffect(() => {
    let held = heldMarks(data, watchMarks, drawn.current, open.current);
    return subscribeAll(data, () => {
      const now = heldMarks(data, watchMarks, drawn.current, open.current);
      const last = held;
      held = now;
      const pick = drawn.current.pick?.libraryEntryId;
      if (last === 0 || now > 0 || pick === undefined) return;
      if (!finishedOnTonight(data, watchMarks, pick)) return;
      const card = document.querySelector<HTMLElement>(`[data-featured="${pick}"]`);
      if (card !== null) tossCard(card, pick);
    });
  }, [data]);

  useEffect(() => {
    if (beenAWhileOpen) return;
    const end = () => endHolds(data, watchMarks, drawn.current.beenAWhile);
    end();
    return subscribeAll(data, end);
  }, [data, screen.beenAWhile, beenAWhileOpen]);

  return screen;
}

function subscribeAll(data: TonightData, onChange: () => void): () => void {
  const offs: (() => void)[] = [];
  for (const [libraryEntryId, show] of showsOf(data)) {
    for (const { episodeId } of show.queue.episodes) {
      offs.push(watchMarks.subscribe({ libraryEntryId, episodeId }, UNWATCHED, onChange));
    }
  }
  for (const film of data.films) {
    offs.push(watchMarks.subscribe(filmSubject(film.libraryEntryId), UNWATCHED, onChange));
  }
  return () => {
    for (const off of offs) off();
  };
}
