"use client";

import { useIsPresent } from "motion/react";
import * as m from "motion/react-m";
import { useEffect, useImperativeHandle, useRef, type Ref } from "react";

import { PosterLink } from "@/app/(signed-in)/library/poster-link";
import { lengthInWords } from "@/app/(signed-in)/library/title-meta-line";
import {
  DrawnTick,
  RECORDING_GLYPH,
  RECORDING_HIT_BOX,
  useDrawsMark,
  WATCHED_TICK,
} from "@/app/(signed-in)/library/watch-mark-motion";
import type { DestinationHref } from "@/app/destinations";
import { exit, smooth } from "@/app/motion";
import { PendingLine } from "@/app/pending-line";
import { Poster } from "@/app/poster";
import { flyPosterToTab } from "@/app/poster-flight";
import { Roll } from "@/app/roll";
import { IN_FLIGHT } from "@/errors/recovery-buttons";
import {
  isPendingEntry,
  type QueuedEpisode,
  type TonightShow,
  type UpNextEntry,
  type UpNextPendingEntry,
  type UpNextRailEntry,
} from "@/db/access";
import { episodeCode, rowLine, seasonCountInWords } from "./episode-card-line";
import {
  finishesSomething,
  finishFactsFor,
  finishLine,
  leavesFor,
  WATCHED,
} from "./finish-line";
import { useKeptFocus } from "./kept-focus";
import { finishPulse, HeldTick, useHold } from "./up-next-card";
import { RowSeasonBar } from "./row-season-bar";
import { RowService } from "./row-service";
import {
  ROW,
  ROW_LINE,
  ROW_NAME,
  ROW_POSTER,
  ROW_POSTER_WIDTH,
  ROW_PROGRESS,
} from "./up-next-card-styles";
import { useSwipeToMark } from "./use-swipe-to-mark";
import {
  cardPicture,
  queuedEpisodeFullName,
  seasonProgress,
  useUpNextMark,
  type CardPicture,
  type SeasonProgress,
  type UpNextMark,
} from "./up-next-mark";
import { useWhereToWatch } from "./where-to-watch";

/**
 * One row of Tonight's *Keep watching* and *Been a while* — Charcoal, issue #400 (handoff §6, §8.1).
 *
 * The label names the episode in full, and the picture is the title's poster rather than the
 * episode's still (#320). No air date (#321).
 *
 * ── How long and how far — spec #722 §6, issue #769 ──────────────────────────────────
 *
 * At least `92px` (`up-next-card-styles.ts`): a `48px` poster; the title; the code, the
 * episode's name and its length on one line, where the name is cut and the length never is
 * (`rowLine`); the season's bar with its count (`row-season-bar.tsx`), and on a *Keep
 * watching* row the logo's place beside them (`row-service.tsx`); the tick at the end.
 *
 * ── The mark holds, then advances ────────────────────────────────────────────────────
 *
 * A press records the episode at once (`watch-marks.ts`, optimistic as ever), and the row
 * then **holds** on the episode it just recorded for `HOLD_MS`: washed, the tick filled and
 * drawn. *Undo* is in the app's shared message. The bar and its count move
 * at the press. When the hold ends
 * the episode line rolls to the next episode, or — if that was the last aired episode — the
 * row leaves. `useUpNextMark`'s `held` is the episode being held, and the store's own
 * `marking` phase is the hold: nothing new is stored.
 *
 * ── Nothing teleports — issue #407 (handoff §11.2) ───────────────────────────────────
 *
 * - **The line rolls** (`Roll`), on `--dur-roll`: at the end of the hold, and into the
 *   finish line when the press finished a season. A plain mark leaves the
 *   line as it is through the hold; the tick is the confirmation.
 * - **A lost write rewinds**: the tick empties on `--dur-travel` while the toast arrives
 *   (`lost`, `tick-rewind`), its stroke carrying on from where the drawing had got to.
 * - **A finished row leaves for its tab**: it closes (the rows below take its place by
 *   layout, on `smooth`) and a copy of its poster travels to Coming up or Library, whose
 *   icon nods (`poster-flight.ts`). A row that leaves only because it became the pick just
 *   closes.
 *
 * ── The pick is not a row ─────────────────────────────────────────────────────────────
 *
 * Until Charcoal it was this component drawn wide (#362). It is `TonightFeatured` now, a
 * block of its own over its artwork, reading the same store through the same hook — so a
 * mark, a hold, an Undo and an advance behave there exactly as here, by construction.
 *
 * ── Focus ──────────────────────────────────────────────────────────────────────────
 *
 * The keyboard stays on the row's tick through a press and its hold (`kept-focus.ts`). When
 * the row closes it goes to the next row's tick, or the list's heading (`afterRow`).
 */
export function UpNextEpisodeRow({
  entry,
  aboveFold = false,
  service = false,
  ref,
}: {
  entry: TonightShow;
  aboveFold?: boolean;
  /** A *Keep watching* row, which keeps the logo's place; *Been a while* rows have none. */
  service?: boolean;
  /** `AnimatePresence`'s, so a leaving row can be lifted out of the flow as it closes. */
  ref?: Ref<HTMLLIElement>;
}) {
  if (entry.queue.episodes.length === 0) {
    return (
      <RowBody
        ref={ref}
        entry={entry}
        code={episodeCode(entry.seasonNo, entry.episodeNo)}
        episodeName={entry.episodeName}
        runtimeMins={entry.runtimeMins}
        service={service}
        finish={null}
        held={false}
        picture={cardPicture(entry)}
        progress={seasonProgress(entry, null, 0)}
        aboveFold={aboveFold}
        leavesFor={null}
        control={null}
      />
    );
  }

  return <MarkableRow ref={ref} entry={entry} aboveFold={aboveFold} service={service} />;
}

/**
 * Which episode a markable entry is showing, and how far through its run it is — the one
 * reading the row and the featured block both draw from, so they cannot disagree.
 */
export function shownFor(
  entry: UpNextEntry,
  mark: Pick<UpNextMark, "held" | "episode">,
): {
  readonly showing: QueuedEpisode;
  /** How many of the run are marked: the held episode is one of them. */
  readonly marked: number;
} {
  /* The episode on the card: the one being held while the hold lasts, otherwise the first
     unwatched one in the run (or the run's last, if a capped run has gone dry). */
  const shownAt =
    mark.held !== null
      ? indexOf(entry, mark.held)
      : mark.episode === null
        ? entry.queue.episodes.length
        : indexOf(entry, mark.episode);
  const spent = shownAt >= entry.queue.episodes.length;
  return {
    showing: entry.queue.episodes[spent ? entry.queue.episodes.length - 1 : shownAt],
    marked: mark.held !== null ? shownAt + 1 : shownAt,
  };
}

/**
 * The tick's accessible name — handoff §8.1: it names the title and, for an episode, the
 * episode. The row prints the code but never the season word, so this is the only thing
 * that says in full which episode a press records.
 */
export function markLabel(titleName: string, episode: QueuedEpisode | null): string {
  return episode === null
    ? `Mark ${titleName} watched`
    : `Mark ${titleName}, ${queuedEpisodeFullName(episode)}, watched`;
}

/** The press, with the finish pulse that goes with it rather than with the render. */
export function pressWithPulse(entry: UpNextEntry, mark: UpNextMark): UpNextMark {
  return {
    ...mark,
    mark() {
      if (mark.episode !== null && finishesSomething(entry, mark.episode)) {
        finishPulse();
      }
      mark.mark();
    },
  };
}

function MarkableRow({
  entry,
  aboveFold,
  service,
  ref,
}: {
  entry: TonightShow;
  aboveFold: boolean;
  service: boolean;
  ref?: Ref<HTMLLIElement>;
}) {
  const mark = useUpNextMark(entry);

  useHold(mark.held?.episodeId ?? null, mark.settle);

  const shown = shownFor(entry, mark);
  const showing = shown.showing;
  const marked = shown.marked;
  const progress = seasonProgress(entry, showing, marked);

  /* Spent and no longer holding: this is the row as it closes — on its finish line, its
     tick filled, on its way to the tab it now belongs to. While another hold is on it
     stands like that where it is (`tonight-screen.ts`). */
  const leaving = mark.finished && mark.held === null;
  const recorded = mark.held ?? (leaving ? showing : null);
  const line = recorded === null ? WATCHED : finishLine(finishFactsFor(entry, recorded));
  /* A row on its way out takes no press, by tick or swipe: a mark there would be held by a
     row that is no longer counted, and things would move under it (#771). */
  const present = useIsPresent();
  const pressed = pressWithPulse(entry, mark);
  const press = present ? pressed : { ...pressed, mark: () => {} };
  const draws = useDrawsMark(mark.held !== null || leaving);
  /* How far the held tick's stroke had got, for the rewind if its write is lost. */
  const stoppedAt = useRef<string | null>(null);

  /* Swipe to mark (issue #408) is the tick's press by another route, so it is live exactly
     when the tick is. */
  const swipe = useSwipeToMark({
    enabled: recorded === null && press.episode !== null && !press.pending,
    onCommit: press.mark,
  });

  return (
    <RowBody
      ref={ref}
      entry={entry}
      code={episodeCode(showing.seasonNo, showing.episodeNo)}
      episodeName={showing.episodeName}
      runtimeMins={entry.queue.episodes[indexOf(entry, showing)].runtimeMins}
      service={service}
      finish={line === WATCHED ? null : line}
      held={mark.held !== null}
      picture={mark.picture}
      progress={progress}
      aboveFold={aboveFold}
      leavesFor={leaving ? leavesFor(entry, showing) : null}
      swipe={swipe}
      control={
        recorded !== null ? (
          <HeldTick
            draws={draws}
            stoppedAt={stoppedAt}
            label={`${queuedEpisodeFullName(recorded)} watched`}
          />
        ) : (
          <MarkControl
            titleName={entry.titleName}
            mark={press}
            armed={swipe.armed}
            stoppedAt={stoppedAt}
          />
        )
      }
    />
  );
}

function indexOf(entry: UpNextEntry, episode: QueuedEpisode): number {
  const at = entry.queue.episodes.findIndex(
    (one) => one.episodeId === episode.episodeId,
  );
  return at < 0 ? 0 : at;
}

function RowBody({
  entry,
  code,
  episodeName,
  runtimeMins,
  service,
  finish,
  held,
  picture,
  progress,
  aboveFold,
  leavesFor,
  swipe = null,
  control,
  ref,
}: {
  entry: TonightShow;
  code: string;
  episodeName: string | null;
  /** The episode on the row's, through the hold too. */
  runtimeMins: number | null;
  /** Keeps the logo's place beside the count, and asks what goes in it. */
  service: boolean;
  /** The finish line (#367) the row says in place of the episode while it holds on a
   *  season's last episode, or `null`. */
  finish: string | null;
  /** The row is holding after a mark — washed. */
  held: boolean;
  picture: CardPicture;
  /** The season the episode belongs to: watched before it, against aired. */
  progress: SeasonProgress;
  aboveFold: boolean;
  /** The tab this row's poster travels to as it leaves, or `null` when it is not leaving
   *  for one. */
  leavesFor: DestinationHref | null;
  /** Swipe to mark's binding, on a row that can be marked (`useSwipeToMark`). */
  swipe?: SwipeBinding | null;
  control: React.ReactNode;
  ref?: Ref<HTMLLIElement>;
}) {
  const line = rowLine(code, episodeName, runtimeMins);
  const present = useIsPresent();
  /* The first service, on a row with the place for one (spec #722 §9). A closing row keeps its
     logo, and is not asked about if its turn hasn't come. */
  const where = useWhereToWatch(entry.kind, entry.tmdbId, service ? "row" : null, !present);
  const streaming = where === undefined || where === "failed" ? undefined : where.services[0];
  /* The whole line, the count and the service, whatever is cut or drawn on screen. */
  const label = [
    `${entry.titleName} — ${code}`,
    episodeName?.trim(),
    lengthInWords(runtimeMins),
    seasonCountInWords(progress),
    streaming === undefined ? null : `on ${streaming.name}`,
  ]
    .filter(Boolean)
    .join(", ");
  const link = useRef<HTMLAnchorElement>(null);
  useFlightOnLeave(link, leavesFor);
  const [row, { onPointerDown, ...focus }] = useKeptFocus<HTMLLIElement>(rowControl, {
    now: !present,
    to: afterRow,
  });
  /* The row's element is `AnimatePresence`'s too, to measure as it closes. */
  useImperativeHandle(ref, () => row.current!, [row]);

  return (
    /* `layout`, so the rows below take a leaving row's place on `smooth`; `exit`, so the
       one leaving fades as they close over it (`tonight-list.tsx`'s `AnimatePresence`
       lifts it out of the flow). */
    <m.li
      ref={row}
      {...focus}
      /* Captured, so that the swipe's own handler keeps the plain one. */
      onPointerDownCapture={onPointerDown}
      data-closing={present ? undefined : ""}
      layout="position"
      transition={smooth}
      exit={{ opacity: 0, transition: exit }}
      className={`${held ? `${ROW} watch-hold` : ROW} ${SWIPEABLE}`}
      {...swipe?.handlers}
    >
      {swipe === null ? null : <SwipeWash wash={swipe.wash} />}
      <PosterLink
        ref={link}
        libraryEntryId={entry.libraryEntryId}
        posterPath={entry.posterPath}
        grows
        aria-label={label}
        className="pressable group relative flex min-w-0 flex-1 items-center gap-3"
      >
        {/* No morph name — the UI overhaul. The title page has a loading screen, and Next
            commits that first, so a list poster and the hero never land in the same commit
            and the morph could never form. The poster still travels as a picture
            (`PosterLink`), so the loading screen shows it at once. */}
        <Poster
          posterPath={picture.kind === "poster" ? picture.path : null}
          name={entry.titleName}
          width={ROW_POSTER_WIDTH}
          className={ROW_POSTER}
          aboveFold={aboveFold}
        />

        <div className="min-w-0 flex-1">
          <p className={`truncate text-text ${ROW_NAME}`}>{entry.titleName}</p>

          {/* The episode line rolls when it changes — the next episode after the hold, or the
              finish line in its place — so the row keeps its height and nothing else moves. */}
          <Roll rollKey={finish ?? `${line.episode}|${line.length ?? ""}`} className={ROW_LINE}>
            {/* `leading-5` on both lines: the finish line is a size larger, and the title
                above must not shift when it rolls in. */}
            {finish !== null ? (
              <span className="finish-line block truncate text-row leading-5 text-text">
                {finish}
              </span>
            ) : (
              /* The name gives way first: it takes only what the length leaves. Where the
                 length alone is wider than the words, as at 320 with a large font, it goes to a
                 line of its own, and wraps there rather than be cut. */
              <span className="flex min-w-0 flex-wrap text-meta leading-5 text-dim">
                {/* The code, then the episode's name where TMDB has one: an episode is
                    never referred to by number alone, and the code has said it once. */}
                <span data-row-episode="" className="min-w-0 max-w-max grow basis-0 truncate">
                  {line.episode}
                </span>
                {line.length === null ? null : (
                  <span data-row-length="" data-numeric className="max-w-full shrink-0 whitespace-pre-wrap">
                    {line.length}
                  </span>
                )}
              </span>
            )}
          </Roll>

          {/* Outside the roll: the bar stays where it is, full under a finish line, and
              slides to what the line now says. */}
          <div className={ROW_PROGRESS}>
            <RowSeasonBar progress={progress} />
            {service ? <RowService logoPath={streaming?.logoPath ?? null} /> : null}
          </div>
        </div>
      </PosterLink>

      {control}
    </m.li>
  );
}

type SwipeBinding = ReturnType<typeof useSwipeToMark>;

/** A row's tick, or the held tick in its place. */
const ROW_ACTION = "[data-row-action]:not(:disabled)";

function rowControl(row: HTMLElement): HTMLElement | null {
  return row.querySelector(ROW_ACTION);
}

/**
 * Where the keyboard goes from a row that closes: the next row's tick, or the list's
 * heading. When the list goes with its last row it is *Keep watching*'s heading, for
 * *Been a while* (#778), or the screen's.
 */
function afterRow(row: HTMLElement): HTMLElement | null {
  for (let next = row.nextElementSibling; next; next = next.nextElementSibling) {
    const tick = next.matches("[data-closing]") ? null : rowControl(next as HTMLElement);
    if (tick !== null) return tick;
  }
  const keepWatching = document.getElementById("tonight-list-title")?.closest("section");
  const stays = [row.closest("section"), keepWatching].find((list) =>
    list?.querySelector("li:not([data-closing])"),
  );
  const heading = stays?.querySelector("h2") ?? document.querySelector<HTMLElement>("main h1");
  if (heading && !heading.hasAttribute("tabindex")) heading.tabIndex = -1;
  return heading;
}

/**
 * Where a row's swipe is read: horizontal movement is the row's, vertical movement still
 * scrolls the list natively, and a pinch still zooms. `isolate`, so the wash can sit under
 * everything the row draws without leaving it.
 */
const SWIPEABLE = "isolate [touch-action:pan-y_pinch-zoom]";

/**
 * Swipe to mark's wash — `text` at 12%, growing from the row's left edge under the finger
 * (handoff §11.3). A full-width layer scaled on `x`, so the row never moves and no size is
 * animated.
 */
function SwipeWash({ wash }: { readonly wash: SwipeBinding["wash"] }) {
  return (
    <m.span
      aria-hidden="true"
      data-swipe-wash=""
      className="pointer-events-none absolute inset-0 -z-10 origin-left bg-[color-mix(in_oklab,var(--color-text)_12%,transparent)]"
      style={{ scaleX: wash }}
    />
  );
}

/**
 * Sends the row's poster to `leavesFor` the moment the row starts to leave the list —
 * `AnimatePresence` has let it go and is playing its exit. **Decided at that moment alone:**
 * a row that leaves for no tab (`null`) — it became the pick — sends nothing later either,
 * though its mark store can change while it is still closing, when the card is pressed.
 */
function useFlightOnLeave(
  within: React.RefObject<HTMLElement | null>,
  leavesFor: DestinationHref | null,
): void {
  const present = useIsPresent();
  const left = useRef(false);
  useEffect(() => {
    if (present) {
      left.current = false;
      return;
    }
    if (left.current) return;
    left.current = true;
    if (leavesFor === null) return;
    const poster = within.current?.querySelector(".poster");
    if (poster) flyPosterToTab(poster, leavesFor);
  }, [present, leavesFor, within]);
}

/**
 * The tick. Built on `RECORDING_HIT_BOX` and `IN_FLIGHT` like every recording control
 * (#304), so it presses with the loudest register and cannot be pressed twice in flight.
 * The not-watched face (`RECORDING_GLYPH`).
 */
const CHECK_HIT_BOX = `${RECORDING_HIT_BOX} ${IN_FLIGHT}`;

function MarkControl({
  titleName,
  mark,
  armed = false,
  stoppedAt,
}: {
  titleName: string;
  mark: UpNextMark;
  /** A swipe has crossed its threshold: the tick shows filled, as letting go would record. */
  armed?: boolean;
  /** How far the held tick's stroke had got, where a lost write takes it up again. */
  stoppedAt: React.RefObject<string | null>;
}) {
  const { episode, pending, lost } = mark;

  /* A capped run that went dry — `UpNextQueue`'s own table has the case. The slot offers
     nothing and the row keeps its height from the poster. */
  if (episode === null) return null;

  return (
    <button
      type="button"
      data-row-action=""
      onClick={mark.mark}
      disabled={pending}
      aria-label={markLabel(titleName, episode)}
      className={CHECK_HIT_BOX}
    >
      {/* A lost write empties the tick slowly, the reverse of its filling (issue #407). */}
      <span
        className={
          armed ? WATCHED_TICK : lost ? `${RECORDING_GLYPH} tick-rewind` : RECORDING_GLYPH
        }
      >
        <DrawnTick className="h-4 w-4" draw={lost} from={stoppedAt} />
      </span>
    </button>
  );
}

export function UpNextPendingRow({
  entry,
  aboveFold = false,
}: {
  entry: UpNextPendingEntry;
  aboveFold?: boolean;
}) {
  return (
    <m.li layout className={ROW}>
      <PosterLink
        libraryEntryId={entry.libraryEntryId}
        posterPath={entry.posterPath}
        grows
        className="pressable flex min-w-0 flex-1 items-center gap-3"
        /* The poster is `aria-hidden` and the pending line is a live region rather than a
           label, so this is the whole of what a screen reader hears for the link. */
        aria-label={`${entry.titleName} — episodes still arriving`}
      >
        {/* The same poster and the same three lines the episode row draws, the third empty,
            so a pending row is exactly the height of the row it becomes once the mirror
            lands. */}
        <Poster
          posterPath={entry.posterPath}
          name={entry.titleName}
          width={ROW_POSTER_WIDTH}
          className={ROW_POSTER}
          aboveFold={aboveFold}
        />

        <div className="min-w-0 flex-1">
          <p className={`truncate text-text ${ROW_NAME}`}>{entry.titleName}</p>
          <div className={`${ROW_LINE} flex items-center`}>
            <PendingLine />
          </div>
          <div aria-hidden="true" className={ROW_PROGRESS}>
            <span className="h-5" />
          </div>
        </div>
      </PosterLink>
    </m.li>
  );
}

export { isPendingEntry, type UpNextRailEntry };
