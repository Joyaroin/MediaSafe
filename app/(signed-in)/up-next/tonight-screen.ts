import type { WatchMarkView, WatchMarks } from "@/app/(signed-in)/library/watch-marks";
import {
  isPendingEntry,
  type TonightFilm,
  type TonightNotStartedShow,
  type TonightShow,
  type UpNextPendingEntry,
} from "@/db/access";
import {
  offerOf,
  pickTonight,
  showFits,
  type PickShow,
  type TimeChoice,
  type TonightAnswer,
} from "./tonight-pick";
import { readUpNextMark, stillOnRail } from "./up-next-mark";

/**
 * **What Tonight draws** — issue #766: `tonight-pick.ts`'s answer over the page's reads and
 * the marks store. No React and no module store, so `tests/tonight-screen.test.ts` drives it
 * with a store of its own.
 *
 * ── Nothing changes place while any mark is held ─────────────────────────────────────
 *
 * That is one number, `heldMarks`: how many of the titles on screen have a mark still in
 * its hold. It is read from the store, in the same pass as everything else, so it is already
 * up on the render a press causes. While it is above zero the last screen stands whole, a
 * choice of *How long have you got?* (#771) waiting with everything else.
 *
 * Only the pick and the rows are counted: a hold is ended by the card or row that draws it
 * (`useHold`), so a mark nothing draws would hold the screen for good. *Start something new*
 * has no ticks (`tonight-shelf.tsx`), so what is on it is never counted. Nor is a row of a
 * closed *Been a while* (#778): it isn't drawn, and `endUndrawnHolds` ends its hold, as it
 * does a title's that the time choice has taken off the screen (#771).
 */
export interface TonightData {
  /** `UpNextRails.ongoing`: titles still arriving, then at most twelve. */
  readonly ongoing: readonly (TonightShow | UpNextPendingEntry)[];
  readonly oldFriends: readonly TonightShow[];
  readonly notStarted: readonly TonightNotStartedShow[];
  readonly films: readonly TonightFilm[];
}

/** The answer, and the time choice it was worked out under: the one the screen shows, which
 *  is not the newest one pressed while a mark is held. */
export type TonightScreen = TonightAnswer & { readonly time: TimeChoice };

type Reader = Pick<WatchMarks, "read">;

const NOTHING_PUT_AWAY: ReadonlySet<string> = new Set();

export function filmSubject(libraryEntryId: string) {
  return { libraryEntryId, episodeId: null };
}

/** Whether a film is still to watch: it goes once its mark is recorded and its hold over. */
export function filmStanding(view: WatchMarkView | null): boolean {
  return !(view !== null && view.watched && view.phase === "settled");
}

/** Every show on Tonight's reads, once each, by id. Arriving titles have no episodes. */
export function showsOf(data: TonightData): ReadonlyMap<string, TonightShow> {
  const shows = new Map<string, TonightShow>();
  for (const entry of [...data.ongoing, ...data.oldFriends, ...data.notStarted]) {
    if (!isPendingEntry(entry) && !shows.has(entry.libraryEntryId)) {
      shows.set(entry.libraryEntryId, entry);
    }
  }
  return shows;
}

/** Whether a title has nothing left to watch and its hold is over. */
export function finishedOnTonight(data: TonightData, marks: WatchMarks, id: string): boolean {
  const show = showsOf(data).get(id);
  if (show !== undefined) return !stillOnRail(marks, id, show.queue);
  if (!data.films.some((film) => film.libraryEntryId === id)) return false;
  return !filmStanding(marks.read(filmSubject(id)));
}

/** How many holds are on among the titles `screen` draws with a tick. */
export function heldMarks(
  data: TonightData,
  marks: WatchMarks,
  screen: TonightAnswer,
  beenAWhileOpen: boolean,
): number {
  const drawn = new Set([
    screen.pick?.libraryEntryId,
    ...screen.keepWatching,
    ...(beenAWhileOpen ? screen.beenAWhile : []),
  ]);
  let held = 0;
  for (const [id, show] of showsOf(data)) {
    if (drawn.has(id) && readUpNextMark(marks, id, show.queue).phase === "marking") held += 1;
  }
  for (const film of data.films) {
    const view = marks.read(filmSubject(film.libraryEntryId));
    if (drawn.has(film.libraryEntryId) && view?.watched && view.phase === "marking") held += 1;
  }
  return held;
}

/**
 * Ends the holds of these shows' marks, for rows that aren't drawn and so can't end them:
 * a closed *Been a while*'s. The watch stays as it is.
 */
export function endHolds(data: TonightData, marks: WatchMarks, ids: readonly string[]): void {
  const shows = showsOf(data);
  for (const libraryEntryId of ids) {
    const show = shows.get(libraryEntryId);
    if (show === undefined) continue;
    const { marked, phase } = readUpNextMark(marks, libraryEntryId, show.queue);
    if (phase === "marking" && marked !== null) {
      marks.settle({ libraryEntryId, episodeId: marked.episodeId });
    }
  }
}

/** The length a show has on offer now, as the pick's rule is asked about it. */
function pickShow(marks: WatchMarks, entry: TonightShow | UpNextPendingEntry): PickShow {
  const { libraryEntryId } = entry;
  if (isPendingEntry(entry)) return { libraryEntryId, offer: "arriving" };
  if (!stillOnRail(marks, libraryEntryId, entry.queue)) return { libraryEntryId, offer: "finished" };
  const { episode } = readUpNextMark(marks, libraryEntryId, entry.queue);
  return { libraryEntryId, offer: offerOf(entry, { episode, finished: false }) };
}

/**
 * Ends the holds of marks nothing draws, so that none is left to hold the screen later: the
 * rows of a closed *Been a while*, and titles put away or left out by the time choice. Only a
 * mark made again from its alert, or a screen mounted in the middle of a hold, puts one there.
 */
export function endUndrawnHolds(
  data: TonightData,
  marks: WatchMarks,
  screen: TonightScreen,
  beenAWhileOpen: boolean,
  putAway: ReadonlySet<string> = NOTHING_PUT_AWAY,
): void {
  if (!beenAWhileOpen) endHolds(data, marks, screen.beenAWhile);
  const { time } = screen;
  if (time === "any" && putAway.size === 0) return;

  const drawn = new Set([screen.pick?.libraryEntryId, ...screen.keepWatching, ...screen.beenAWhile]);
  const leftOut = [...showsOf(data)].filter(
    ([id, show]) => !drawn.has(id) && (putAway.has(id) || !showFits(pickShow(marks, show), time)),
  );
  endHolds(data, marks, leftOut.map(([id]) => id));

  for (const { libraryEntryId } of data.films) {
    if ((time === "any" || time === "film") && !putAway.has(libraryEntryId)) continue;
    const view = marks.read(filmSubject(libraryEntryId));
    if (drawn.has(libraryEntryId) || !view?.watched || view.phase !== "marking") continue;
    marks.settle(filmSubject(libraryEntryId));
  }
}

/**
 * Whether the pick's card is tossed as the last hold ends: its title has nothing left to
 * watch, or a mark on this card (`cardHeld`) has moved it to an episode the time choice
 * doesn't take. A card that goes for any other reason just changes.
 */
export function tossesPick(
  data: TonightData,
  marks: WatchMarks,
  pick: string,
  cardHeld: boolean,
  time: TimeChoice,
): boolean {
  if (finishedOnTonight(data, marks, pick)) return true;
  const show = showsOf(data).get(pick);
  if (!cardHeld || show === undefined) return false;
  if (readUpNextMark(marks, pick, show.queue).marked === null) return false;
  return !showFits(pickShow(marks, show), time);
}

/** Whether the card of `pick` is showing the tick of a mark in its hold. */
export function cardHolds(data: TonightData, marks: WatchMarks, pick: string): boolean {
  const show = showsOf(data).get(pick);
  return show !== undefined && readUpNextMark(marks, pick, show.queue).phase === "marking";
}

/** Every fact `tonightScreen` reads from the store, as one string, for React to compare. */
export function tonightFacts(data: TonightData, marks: Reader): string {
  const facts: string[] = [];
  for (const [id, show] of showsOf(data)) {
    const reading = readUpNextMark(marks as WatchMarks, id, show.queue);
    facts.push(`${reading.marked?.episodeId ?? ""}:${reading.phase}`);
  }
  for (const film of data.films) {
    const view = marks.read(filmSubject(film.libraryEntryId));
    facts.push(`${view?.watched ?? false}:${view?.phase ?? "unwatched"}`);
  }
  return facts.join("|");
}

/**
 * The screen as it stands. `last` is what this returned the time before, or `null` the first
 * time; the same object comes back while a mark is held, through choices and put-away presses,
 * and when nothing has changed.
 */
export function tonightScreen(
  data: TonightData,
  marks: WatchMarks,
  last: TonightScreen | null,
  beenAWhileOpen: boolean,
  time: TimeChoice = "any",
  putAway: ReadonlySet<string> = NOTHING_PUT_AWAY,
): TonightScreen {
  const held = last !== null && heldMarks(data, marks, last, beenAWhileOpen) > 0;

  /* A mount in the middle of a hold keeps the finished show (`stillOnRail`), so that the
     card or row is there to end the hold. */
  const show = (entry: TonightShow | UpNextPendingEntry) => pickShow(marks, entry);

  const notStarted = data.notStarted.map((entry) => ({
    ...show(entry),
    titleName: entry.titleName,
    addedAt: entry.addedAt,
    started: readUpNextMark(marks, entry.libraryEntryId, entry.queue).marked !== null,
  }));
  const films = data.films.map((film) => ({
    libraryEntryId: film.libraryEntryId,
    titleName: film.titleName,
    addedAt: film.addedAt,
    standing: filmStanding(marks.read(filmSubject(film.libraryEntryId))),
  }));

  const answer = pickTonight(
    {
      keepWatching: data.ongoing.map(show),
      beenAWhile: data.oldFriends.map(show),
      notStarted,
      films,
      time,
      putAway,
      held,
    },
    last,
  );
  if (held) return last;

  const screen: TonightScreen = { ...answer, time };
  return last !== null && JSON.stringify(last) === JSON.stringify(screen) ? last : screen;
}
