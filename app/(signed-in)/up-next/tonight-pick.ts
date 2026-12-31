import type { TonightShow } from "@/db/access";
import type { UpNextMarkReading } from "./up-next-mark";

/**
 * **Tonight's one rule** — issue #765, spec #722 §2, §4 and §5: what the pick is, what is
 * listed under it, and what stands in its place when there is none.
 *
 * It is pure: no clock, no store and no React. What is on offer, what is put away, whether
 * a mark is held and its own last answer all come in as arguments.
 */

/** The four answers to *How long have you got?*, in the order they are offered. */
export const TIME_CHOICE_NAMES = {
  any: "Any length",
  "half-hour": "Half an hour",
  hour: "An hour",
  film: "A film",
} as const;

export type TimeChoice = keyof typeof TIME_CHOICE_NAMES;

/** The longest length, in minutes, each of the two timed choices takes (spec §4). */
const LONGEST_MINS = { "half-hour": 35, hour: 65 } as const;

/** How many *Start something new* holds at most (spec §7). */
export const SHELF_SIZE = 12;

/**
 * What a show has on offer now: the length of its next episode (`null` or 0 where nobody
 * knows it), nothing left, or episodes that are still arriving.
 */
export type ShowOffer = { readonly runtimeMins: number | null } | "finished" | "arriving";

export interface PickShow {
  readonly libraryEntryId: string;
  readonly offer: ShowOffer;
}

/** A show from the read of shows not started. */
export interface PickNotStartedShow extends PickShow {
  readonly titleName: string;
  /** ISO text, as the read gives it. */
  readonly addedAt: string;
  /** The marks store calls an episode of it watched, and the server's render with it in
   *  *Keep watching* has not been taken up: `readUpNextMark(…).marked !== null`. */
  readonly started: boolean;
}

export interface PickFilm {
  readonly libraryEntryId: string;
  readonly titleName: string;
  readonly addedAt: string;
  /** `false` once its mark is recorded and its hold has ended. */
  readonly standing: boolean;
}

export interface PickInput {
  /** `UpNextRails.ongoing` in the read's order: arriving titles, then at most twelve. */
  readonly keepWatching: readonly PickShow[];
  /** `UpNextRails.oldFriends`, in the read's order. */
  readonly beenAWhile: readonly PickShow[];
  readonly notStarted: readonly PickNotStartedShow[];
  readonly films: readonly PickFilm[];
  readonly time: TimeChoice;
  /** Library entry ids put away by *Not tonight*, none of them expired. */
  readonly putAway: ReadonlySet<string>;
  /** Any mark on Tonight is held: a card or a row is showing its tick. */
  readonly held: boolean;
}

export interface TonightPick {
  readonly libraryEntryId: string;
  /** Spec §3's *Up next*, *Ready to start* and *Ready to watch*. */
  readonly kind: "show" | "show-not-started" | "film";
}

/**
 * What stands in the pick's place (spec §4 and §5):
 *
 * - `nothing-short`: *Nothing that short is ready*, with *Show any length*.
 * - `no-films`: *No films to watch*, with *Show any length*.
 * - `films-put-away`: *No more films tonight*, with *Show any length*.
 * - `all-put-away`: *That's everything for tonight*, over the put-away line.
 */
export type TonightMessage = "nothing-short" | "no-films" | "films-put-away" | "all-put-away";

/** Library entry ids only: the caller draws each from what it was handed. */
export interface TonightAnswer {
  readonly pick: TonightPick | null;
  /** `null` with a pick, and where nothing stands in its place. */
  readonly message: TonightMessage | null;
  /** Without the pick, as the two lists below are. Arriving titles are in it. */
  readonly keepWatching: readonly string[];
  readonly beenAWhile: readonly string[];
  /** *Start something new*: films and shows together, at most `SHELF_SIZE`. */
  readonly startSomethingNew: readonly string[];
  /** How many titles are put away that would each be on Tonight under *Any length* if it
   *  alone were brought back (spec §5): not one the shelf has no room for. It is the same
   *  whatever the time choice. */
  readonly putAwayCount: number;
}

/**
 * The length a show has on offer, from its queue and the marks store's reading of it
 * (`readUpNextMark`).
 *
 * - An empty queue: the entry's own length. It never finishes (`stillOnRail`'s rule).
 * - Otherwise the episode the store has moved on to, or `finished`.
 * - A queue used up with more to come: the next episode was not read, so it is unknown.
 */
export function offerOf(
  entry: Pick<TonightShow, "runtimeMins" | "queue">,
  reading: Pick<UpNextMarkReading, "episode" | "finished">,
): Exclude<ShowOffer, "arriving"> {
  if (entry.queue.episodes.length === 0) return { runtimeMins: entry.runtimeMins };
  if (reading.finished) return "finished";
  const next = entry.queue.episodes.find((one) => one.episodeId === reading.episode?.episodeId);
  return { runtimeMins: next?.runtimeMins ?? null };
}

/** Whether a show with something left is listed under this choice. */
export function showFits({ offer }: PickShow, time: TimeChoice): boolean {
  if (time === "any") return true;
  if (time === "film" || typeof offer === "string") return false;
  const mins = offer.runtimeMins;
  return mins !== null && mins > 0 && mins <= LONGEST_MINS[time];
}

/** A locale of its own, so the server and a device order one shelf the same way. */
const byName = new Intl.Collator("en");

/** Newest added first, then by name, then by id (spec §7). ISO text sorts as time does. */
function shelfOrder(a: PickNotStartedShow | PickFilm, b: PickNotStartedShow | PickFilm): number {
  if (a.addedAt !== b.addedAt) return a.addedAt < b.addedAt ? 1 : -1;
  return (
    byName.compare(a.titleName, b.titleName) || byName.compare(a.libraryEntryId, b.libraryEntryId)
  );
}

/** What stands in the pick's place when there is none. */
function messageFor(
  time: TimeChoice,
  standingFilms: number,
  putAwayCount: number,
): TonightMessage | null {
  /* Every standing film fits *A film*, so with none picked they are all put away. */
  if (time === "film") return standingFilms === 0 ? "no-films" : "films-put-away";
  if (time !== "any") return "nothing-short";
  return putAwayCount > 0 ? "all-put-away" : null;
}

/**
 * What Tonight shows. `last` is what this returned the time before, or `null` the first
 * time.
 *
 * **While anything is held, `last` stands**, whatever else has changed: the answer is the
 * same object, and the first call with `held` false applies the rule to everything at once.
 *
 * The pick is the first of *Keep watching* that can be watched, else of *Been a while*, else
 * of *Start something new*. A show not started that has been marked is the most recently
 * watched one, so it is at the front of *Keep watching*, behind what is arriving, before the
 * server's render puts it there.
 */
export function pickTonight(input: PickInput, last: TonightAnswer | null): TonightAnswer {
  if (input.held && last !== null) return last;

  const { time, putAway } = input;

  /* A title is taken once, by the first group that holds it: the reads are made apart. */
  const taken = new Set<string>();
  const once = <Entry extends { readonly libraryEntryId: string }>(
    entries: readonly Entry[],
  ): Entry[] =>
    entries.filter(({ libraryEntryId }) => {
      if (taken.has(libraryEntryId)) return false;
      taken.add(libraryEntryId);
      return true;
    });

  const left = (show: PickShow) => show.offer !== "finished";
  const keep = once(input.keepWatching.filter(left));
  const old = once(input.beenAWhile.filter(left));
  const fresh = once(input.notStarted.filter(left));
  const films = once(input.films.filter((film) => film.standing));

  /* Sorted before anything is left out, so once however often it is asked below. */
  const startable = [...fresh.filter((show) => !show.started), ...films].sort(shelfOrder);

  /** What is on screen under one time choice, with these titles put away. */
  const shownWith = (time: TimeChoice, putAway: ReadonlySet<string>) => {
    const here = (entry: { readonly libraryEntryId: string }) => !putAway.has(entry.libraryEntryId);
    const listable = (show: PickShow) => here(show) && showFits(show, time);
    const keepWatching: PickShow[] = [
      ...keep.filter((show) => show.offer === "arriving"),
      ...fresh.filter((show) => show.started),
      ...keep.filter((show) => show.offer !== "arriving"),
    ].filter(listable);
    const beenAWhile = old.filter(listable);
    const shelf = startable.filter((entry) =>
      "standing" in entry ? here(entry) && (time === "any" || time === "film") : listable(entry),
    );

    const watching = keepWatching.find((show) => show.offer !== "arriving") ?? beenAWhile[0];
    const first = shelf[0];
    const pick: TonightPick | null =
      watching !== undefined
        ? { libraryEntryId: watching.libraryEntryId, kind: "show" }
        : first === undefined
          ? null
          : {
              libraryEntryId: first.libraryEntryId,
              kind: "standing" in first ? "film" : "show-not-started",
            };

    const listed = (entries: readonly { readonly libraryEntryId: string }[]) =>
      entries.map((entry) => entry.libraryEntryId).filter((id) => id !== pick?.libraryEntryId);

    return {
      pick,
      keepWatching: listed(keepWatching),
      beenAWhile: listed(beenAWhile),
      startSomethingNew: listed(shelf).slice(0, SHELF_SIZE),
    };
  };

  const putAwayCount = [...keep, ...old, ...fresh, ...films].filter(({ libraryEntryId: id }) => {
    if (!putAway.has(id)) return false;
    const back = shownWith("any", new Set([...putAway].filter((other) => other !== id)));
    return (
      back.pick?.libraryEntryId === id ||
      [back.keepWatching, back.beenAWhile, back.startSomethingNew].some((list) => list.includes(id))
    );
  }).length;

  const shown = shownWith(time, putAway);
  return {
    ...shown,
    message: shown.pick === null ? messageFor(time, films.length, putAwayCount) : null,
    putAwayCount,
  };
}
