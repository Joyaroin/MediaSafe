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
import { tossPick } from "./card-toss";
import {
  cardHolds,
  endUndrawnHolds,
  filmSubject,
  heldMarks,
  showsOf,
  tonightFacts,
  tonightScreen,
  tossesPick,
  type TonightData,
  type TonightScreen,
} from "./tonight-screen";
import type { TimeChoice } from "./tonight-pick";

const UNWATCHED: WatchMarkView = { watched: false, watches: 0, phase: "unwatched", pending: false };

/** A store nothing has been written to: what the server renders from. */
const UNSEEN = { read: () => null };

/**
 * `tonight-screen.ts` over the app's own marks store, and the tossed card (#648): the pick
 * is copied and thrown aside when the **last** hold ends and it has nothing left to watch,
 * whichever card or row that hold was on, or a mark on the card has moved it to an episode
 * the time choice doesn't take, or the reader put it away. It is done as the store changes, while
 * the DOM still shows the old card and before the next one asks whether it rises from behind
 * it.
 *
 * `time` is the newest choice pressed; the screen's own `time` is the one it was worked out
 * under, which waits for the last hold.
 *
 * A closed *Been a while* draws no rows and a choice or *Not tonight* can leave titles out, so a mark on
 * one of those that is in its hold, or starts one (the alert's *Try again*), has its hold
 * ended here (`endUndrawnHolds`).
 */
export function useTonightScreen(
  data: TonightData,
  beenAWhileOpen: boolean,
  time: TimeChoice,
  putAway: ReadonlySet<string>,
): TonightScreen {
  const subscribe = useCallback((onChange: () => void) => subscribeAll(data, onChange), [data]);
  const facts = useSyncExternalStore(
    subscribe,
    () => tonightFacts(data, watchMarks),
    () => tonightFacts(data, UNSEEN),
  );

  const [last, setLast] = useState<TonightScreen | null>(null);
  const screen = useMemo(() => {
    void facts;
    return tonightScreen(data, watchMarks, last, beenAWhileOpen, time, putAway);
  }, [data, facts, last, beenAWhileOpen, time, putAway]);
  if (screen !== last) setLast(screen);

  const drawn = useRef(screen);
  const open = useRef(beenAWhileOpen);
  const chosen = useRef(time);
  const puttingAway = useRef(putAway);
  useLayoutEffect(() => {
    drawn.current = screen;
    open.current = beenAWhileOpen;
    chosen.current = time;
    puttingAway.current = putAway;
  }, [screen, beenAWhileOpen, time, putAway]);

  /** The card has shown a mark's tick since nothing was last held. */
  const cardHeld = useRef(false);
  useEffect(() => {
    const look = () => {
      const now = heldMarks(data, watchMarks, drawn.current, open.current);
      const pick = drawn.current.pick?.libraryEntryId;
      if (now > 0 && pick !== undefined && cardHolds(data, watchMarks, pick)) cardHeld.current = true;
      return now;
    };
    let held = look();
    return subscribeAll(data, () => {
      const last = held;
      held = look();
      if (held > 0) return;
      const had = cardHeld.current;
      cardHeld.current = false;
      const pick = drawn.current.pick?.libraryEntryId;
      if (last === 0 || pick === undefined) return;
      if (puttingAway.current.has(pick) || tossesPick(data, watchMarks, pick, had, chosen.current)) {
        tossPick(pick);
      }
    });
  }, [data]);

  useEffect(() => {
    const end = () => endUndrawnHolds(data, watchMarks, drawn.current, beenAWhileOpen, putAway);
    end();
    return subscribeAll(data, end);
  }, [data, screen, beenAWhileOpen, putAway]);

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
