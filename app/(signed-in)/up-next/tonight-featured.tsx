"use client";

import * as m from "motion/react-m";
import Link from "next/link";
import { useEffect, useLayoutEffect, useState, type CSSProperties } from "react";

import { CheckmarkIcon } from "@/app/(signed-in)/library/checkmark-icon";
import { HeroBackdrop } from "@/app/(signed-in)/library/hero-backdrop";
import { nameSize, PICK_NAME_SIZES } from "@/app/(signed-in)/library/name-size";
import { lengthInWords } from "@/app/(signed-in)/library/title-meta-line";
import { DrawnTick, useDrawsMark } from "@/app/(signed-in)/library/watch-mark-motion";
import { PRIMARY_BUTTON, SECONDARY_BUTTON } from "@/app/buttons";
import { carryPoster } from "@/app/poster-handoff-memory";
import { posterBandStyle, tonightScrimVars, tonightShadeGradient } from "@/app/poster-tint";
import { smooth } from "@/app/motion";
import { Roll } from "@/app/roll";
import type { TonightFilm, TonightShow } from "@/db/access";
import type { TitleKind } from "@/tmdb/mirror";
import { cardArrived, followsToss, risesFromToss, riseTime } from "./card-toss";
import { episodeCode } from "./episode-card-line";
import { useFilmMark } from "./film-mark";
import { finishFactsFor, finishLine, WATCHED } from "./finish-line";
import { useKeptFocus } from "./kept-focus";
import { PICK_CARD_SHAPE } from "./loading-card";
import { SeasonBar } from "./season-bar";
import { SkipIcon } from "./skip-icon";
import type { TonightPick } from "./tonight-pick";
import { TonightPickService } from "./tonight-service";
import { useHold } from "./up-next-card";
import { markLabel, pressWithPulse, shownFor } from "./up-next-episode-row";
import {
  queuedEpisodeFullName,
  seasonProgress,
  useUpNextMark,
  type SeasonProgress,
} from "./up-next-mark";

/**
 * **The pick's card** — spec #722 §3 (#768), for a show, a show not started and a film: the
 * title's wide picture, and at its foot the label, the name, the episode or *Film* and its
 * year, one line with the length and the season's count and the service's place
 * (`tonight-service.tsx`), the season's segments for a show (`season-bar.tsx`), and a `48px`
 * row for *Mark watched* and *Not tonight*. Its size is `loading-card.tsx`'s.
 *
 * Which title it is comes from `tonight-pick.ts`; the card draws what it is handed.
 *
 * ── One store, so it marks exactly as a row does ─────────────────────────────────────
 *
 * A show's card reads `useUpNextMark` and `shownFor` like `UpNextEpisodeRow`, and a film's
 * card `useFilmMark`, so a mark here holds, raises *Undo* in the shared message, advances to
 * the next episode, and finishes. A card whose title has just finished stands on its tick
 * while another mark is still held (`tonight-screen.ts`).
 *
 * ── Dark in both themes, and shaded ──────────────────────────────────────────────────
 *
 * `.dark-colours` (`app/globals.css`) draws the card in the dark theme's colours, more
 * contrast included. The picture can be anything, so the words never sit on it bare: the
 * shade is `TONIGHT_SCRIM`'s (`app/poster-tint.ts`), the words' own background below `lg:`
 * and two sides of the card from there, where the words keep to its left 60%.
 *
 * With no picture, or one that doesn't load, the card is the title's colour, or `sunk`.
 *
 * ── A name's size ────────────────────────────────────────────────────────────────────
 *
 * `name-size.ts`'s `PICK_NAME_SIZES`, one below `lg:` and one from there, each fitted to the
 * words' own box, which is the `@container` they are measured against. Two lines, then cut.
 *
 * ── Nothing teleports — issue #407 (handoff §11.2) ───────────────────────────────────
 *
 * A mark narrows *Mark watched* into a `48px` filled tick at its left edge, with *Watched*
 * beside it (`FeaturedMark`). In the same beat the season's progress moves
 * and the count rolls. When the hold ends the tick widens back into the button, for the next
 * episode, and only the episode line rolls; the title and the artwork stay still. A press
 * that finishes a season rolls the line into the finish line, and the
 * segments close their gaps into one bar for the hold.
 *
 * The narrowing and the joining are Motion's layout animation, on `smooth` and on `join` — a
 * size changing is never animated as a `width` or a `gap` — and the rolls are CSS on
 * `--dur-roll`. Under reduced motion `MotionConfig` drops the layout animation and the rolls
 * run for `1ms`: everything changes at once.
 *
 * ── The end of a season, and of a title — #648 ───────────────────────────────────────
 *
 * Once a finished season's segments have joined, a light runs once along the bar; along a
 * very long season's one bar it runs at the same moment. When the last hold ends and the
 * pick has nothing left to watch, or its next episode is too long for the time choice, the
 * card is tossed aside and the next rises from behind it (`use-tonight-screen.ts`, `card-toss.ts`). A card that changes title
 * after *Not tonight* is tossed the same way. Keyboard focus follows the control it was on
 * (`kept-focus.ts`).
 */
export function TonightFeatured({
  entry,
  kind,
  putAway,
  puttingAway,
}: {
  entry: TonightShow;
  kind: TonightPick["kind"];
} & PutAwayControl) {
  const mark = useUpNextMark(entry);
  useHold(mark.held?.episodeId ?? null, mark.settle);

  const markable = entry.queue.episodes.length > 0;
  const shown = markable ? shownFor(entry, mark) : null;
  const showing = shown?.showing ?? null;
  /* The hold's episode, or the last one of a card finished and waiting for another hold. */
  const recorded = mark.held ?? (mark.finished ? showing : null);

  const code =
    showing === null
      ? episodeCode(entry.seasonNo, entry.episodeNo)
      : episodeCode(showing.seasonNo, showing.episodeNo);
  const episodeName = showing === null ? entry.episodeName : showing.episodeName;
  const progress = seasonProgress(entry, showing, shown?.marked ?? 0);
  const line = recorded === null ? null : finishLine(finishFactsFor(entry, recorded));
  /* The finish line replaces the episode line for the hold; a plain mark leaves the line on
     the episode just recorded, and *Watched* is said beside the tick instead. */
  const finish = line === null || line === WATCHED ? null : line;
  const press = pressWithPulse(entry, mark);
  const next = press.episode;
  const episodeLine = episodeName === null ? code : `${code} · ${episodeName}`;
  /* The length of the episode on the card, so it stays through its hold. */
  const runtimeMins =
    showing === null
      ? entry.runtimeMins
      : (entry.queue.episodes.find((one) => one.episodeId === showing.episodeId)?.runtimeMins ??
        null);

  return (
    <PickCard
      libraryEntryId={entry.libraryEntryId}
      label={kind === "show-not-started" ? "Ready to start" : "Up next"}
      titleName={entry.titleName}
      posterPath={entry.posterPath}
      posterColour={entry.posterColour}
      backdropPath={entry.backdropPath}
      kind={entry.kind}
      tmdbId={entry.tmdbId}
      linkLabel={`${entry.titleName} — ${code}${episodeName === null ? "" : `, ${episodeName}`}`}
      line={finish ?? episodeLine}
      finish={finish !== null}
      length={lengthInWords(runtimeMins)}
      count={progress}
      bar={<SeasonBar progress={progress} joined={finish !== null} />}
      putAway={recorded === null ? putAway : null}
      puttingAway={puttingAway}
    >
        <FeaturedMark
          shape={`featured-mark-${entry.libraryEntryId}`}
          held={recorded !== null}
          heldLabel={recorded === null ? "" : `${queuedEpisodeFullName(recorded)} watched`}
          press={
            next === null
              ? null
              : {
                  run: press.mark,
                  disabled: press.pending,
                  label: markLabel(entry.titleName, next),
                }
          }
        />
    </PickCard>
  );
}

/** A film's card: its name, *Film* and its year, its length, and the same *Mark watched*
 *  (#766). */
export function TonightFeaturedFilm({
  film,
  putAway,
  puttingAway,
}: { film: TonightFilm } & PutAwayControl) {
  const mark = useFilmMark(film);
  const recorded = mark.held || mark.leaving;

  return (
    <PickCard
      libraryEntryId={film.libraryEntryId}
      label="Ready to watch"
      titleName={film.titleName}
      posterPath={film.posterPath}
      posterColour={film.posterColour}
      backdropPath={film.backdropPath}
      kind={film.kind}
      tmdbId={film.tmdbId}
      line={film.releaseYear === null ? "Film" : `Film · ${film.releaseYear}`}
      finish={false}
      length={lengthInWords(film.runtimeMins)}
      count={null}
      bar={null}
      putAway={recorded ? null : putAway}
      puttingAway={puttingAway}
    >
      <FeaturedMark
        shape={`featured-mark-${film.libraryEntryId}`}
        held={recorded}
        heldLabel={`${film.titleName} watched`}
        press={
          recorded
            ? null
            : {
                run: mark.press,
                disabled: mark.pending || mark.watched,
                label: `Mark ${film.titleName} watched`,
              }
        }
      />
    </PickCard>
  );
}

interface PutAwayControl {
  putAway: (() => void) | null;
  puttingAway: boolean;
}

/** The card both kinds of pick share: the picture, the words and what is under them. */
function PickCard({
  libraryEntryId,
  label,
  titleName,
  posterPath,
  posterColour,
  backdropPath,
  kind,
  tmdbId,
  linkLabel,
  line,
  finish,
  length,
  count,
  bar,
  children,
  putAway,
  puttingAway,
}: {
  libraryEntryId: string;
  label: string;
  titleName: string;
  posterPath: string | null;
  posterColour: string | null;
  backdropPath: string | null;
  kind: TitleKind;
  tmdbId: number;
  /** The name's link says more than the name: a show's episode. */
  linkLabel?: string;
  line: string;
  /** The line is a season's finish line, set larger. */
  finish: boolean;
  /** How long it is, in words, where that is known. */
  length: string | null;
  /** A show's season count. */
  count: SeasonProgress | null;
  /** A show's season bar. */
  bar: React.ReactNode;
  /** What is in the row at the foot. */
  children: React.ReactNode;
} & PutAwayControl) {
  const [card, focus] = useKeptFocus<HTMLElement>(cardControl);
  const [rises, setRises] = useState(() => risesFromToss(libraryEntryId));
  useLayoutEffect(() => cardArrived(libraryEntryId), [libraryEntryId]);
  useLayoutEffect(() => {
    if (!rises || card.current === null) return;
    let live = true;
    void Promise.allSettled(card.current.getAnimations().map((animation) => animation.finished))
      .then(() => { if (live) setRises(false); });
    return () => { live = false; };
  }, [card, rises]);
  /* *Not tonight* is where the last card's was, so the second of two presses would put this
     title away too. */
  const [waits, setWaits] = useState(() => followsToss(libraryEntryId));
  useEffect(() => {
    if (!waits) return;
    const timer = setTimeout(() => setWaits(false), riseTime());
    return () => clearTimeout(timer);
  }, [waits]);

  const facts = [length, count === null ? null : `${count.watched} of ${count.released}`]
    .filter((part) => part !== null)
    .join(" · ");

  return (
    <section
      ref={card}
      {...focus}
      data-featured={libraryEntryId}
      aria-labelledby="tonight-featured-title"
      className={`dark-colours relative isolate overflow-hidden ${PICK_CARD_SHAPE}${rises ? " toss-rise" : ""}`}
      style={posterBandStyle(posterColour)}
    >
      {/* Behind everything: the band, which also shows while the picture loads or when there
          is none, the picture, and from `lg:` the shade over it. Decoration, all of it. */}
      <div aria-hidden="true" className="absolute inset-0 -z-10 bg-[var(--band,var(--color-sunk))]">
        {backdropPath === null ? null : (
          <HeroBackdrop key={backdropPath} path={backdropPath} first />
        )}
        <div
          data-pick-shade=""
          className="absolute inset-0 hidden lg:block"
          style={{ backgroundImage: tonightShadeGradient() }}
        />
      </div>

      {/* From `lg:` the words' box ends at 60% of the card and has no padding of its own there,
          so a card `652px` wide gives the words their `350px`. */}
      <div
        data-tonight-text=""
        className="@container relative px-5 pb-5 max-lg:pt-[var(--tonight-fade)] max-lg:[background-image:var(--tonight-scrim)] lg:w-[60%] lg:pr-0 lg:pl-8 lg:pt-6 lg:pb-8"
        style={tonightScrimVars()}
      >
        <p className="text-item leading-5 text-text">{label}</p>

        {/* The clamp cuts off whatever is drawn outside the box, so padding makes room for an
            *Ü*'s dots and a *g*'s foot, and the margins take the room back
            (`tests/e2e/type.spec.ts`). Not balanced: under a clamp that can split a word which
            would fit (`title-hero.tsx`). */}
        <h2
          id="tonight-featured-title"
          className={`bill-title mt-[calc(0.375rem-0.1em)] -mb-[0.08em] line-clamp-2 pt-[0.1em] pb-[0.08em] break-words text-[length:var(--name-size)] leading-none text-wrap! hyphens-manual text-text [line-break:strict] lg:text-[length:var(--name-size-wide)] ${
            /\p{Script=Hangul}/u.test(titleName) ? "break-keep" : ""
          }`}
          style={
            {
              "--name-size": nameSize(titleName, PICK_NAME_SIZES.below),
              "--name-size-wide": nameSize(titleName, PICK_NAME_SIZES.wide),
            } as CSSProperties
          }
        >
          <Link
            href={`/titles/${libraryEntryId}`}
            onClick={(event) => carryPoster(libraryEntryId, posterPath, event.currentTarget)}
            aria-label={linkLabel}
            className="hover:opacity-90"
          >
            {titleName}
          </Link>
        </h2>

        {/* One fixed line box, so the finish line's larger size never moves what is
            under it. */}
        <div className="mt-2 flex h-6 items-baseline">
          {/* The episode just recorded lifts out and the next one rises in. A season's finish
              rolls in the same way, in its place. */}
          <Roll rollKey={line}>
            <p
              className={`truncate leading-6 font-medium ${
                finish ? "finish-line text-bill-md text-text" : "text-row text-text"
              }`}
            >
              {line}
            </p>
          </Roll>
        </div>

        {/* Never wraps, and only what is in the service's place is ever cut. *this season*
            follows the count where the words have `350px`. */}
        <div data-pick-line="" className="mt-2 flex h-8 items-center gap-3">
          {facts === "" ? null : (
            <Roll rollKey={facts} className="shrink-0">
              <p className="text-meta whitespace-nowrap text-dim" data-numeric>
                {facts}
                {count === null ? null : (
                  <span className="hidden @min-[350px]:inline"> this season</span>
                )}
              </p>
            </Roll>
          )}
          <TonightPickService kind={kind} tmdbId={tmdbId} />
        </div>

        {bar}

        {/* *Mark watched* takes one half and *Not tonight* the other; the held tick takes both.
            The row has its height whatever is in it, so nothing above it ever moves. */}
        <div
          data-pick-actions=""
          className="mt-4 grid h-12 grid-cols-[minmax(max-content,1fr)_minmax(0,1fr)] gap-2.5 lg:grid-cols-[repeat(2,minmax(max-content,176px))]"
        >
          {children}
          {putAway === null ? null : (
            <button
              type="button"
              onClick={putAway}
              disabled={waits || puttingAway}
              className={`${SECONDARY_BUTTON} col-start-2 whitespace-nowrap px-1!`}
            >
              <SkipIcon className="h-5 w-5" />
              Not tonight
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * *Mark watched*, and the held tick it narrows into (handoff §11.2, issue #407).
 *
 * The button and the held tick are one shape to Motion (`layoutId`), so a mark is the
 * button narrowing from its half of the row to a `48px` circle at its left edge, and the end of
 * the hold is the circle widening back. The tick is drawn, not offered, as on a row: a
 * `span`, since the next episode is not on show yet. *Watched* (Row size) fades in beside it
 * on a token. *Undo* is in the app's shared message, which never covers this row
 * (`undo-place.ts`).
 *
 * `borderRadius` is in `style` so Motion keeps the corners round through the scale, and the
 * content is `layout` too, so the check and the label are never stretched.
 */
function FeaturedMark({
  shape,
  held,
  heldLabel,
  press,
}: {
  shape: string;
  /** The tick stands where the button was. */
  held: boolean;
  /** What a screen reader is told the held tick is. */
  heldLabel: string;
  /** `null` with nothing to record. */
  press: { run(): void; disabled: boolean; label: string } | null;
}) {
  const draws = useDrawsMark(held);

  if (held) {
    return (
      <div className="col-span-2 flex h-12 items-center gap-4">
        <m.span
          layoutId={shape}
          transition={smooth}
          tabIndex={-1}
          role="img"
          aria-label={heldLabel}
          data-card-action=""
          data-held-tick=""
          className="relative flex size-12 shrink-0 items-center justify-center bg-text text-ground"
          style={{ borderRadius: FEATURED_TICK_RADIUS }}
        >
          <m.span layout transition={smooth} className="flex">
            <DrawnTick className="h-6 w-6" draw={draws} />
          </m.span>
        </m.span>
        <p className="held-reveal text-row font-semibold text-text">Watched</p>
      </div>
    );
  }

  if (press === null) return null;

  return (
    <m.button
      layoutId={shape}
      transition={smooth}
      type="button"
      data-card-action=""
      onClick={press.run}
      disabled={press.disabled}
      aria-label={press.label}
      /* Narrow sides: at 360px half the row is `139px`, and the words need most of it. */
      className={`${PRIMARY_BUTTON} overflow-hidden px-1!`}
      style={{ borderRadius: FEATURED_BUTTON_RADIUS }}
    >
      <m.span layout transition={smooth} className="flex items-center gap-2 whitespace-nowrap">
        <CheckmarkIcon className="h-5 w-5" />
        Mark watched
      </m.span>
    </m.button>
  );
}

/** What keyboard focus goes to on the card: the held tick during the hold, *Mark watched*
 *  otherwise, and the title on a card with neither. Nothing while the button is still
 *  disabled. */
export function cardControl(card: HTMLElement): HTMLElement | null {
  const action = card.querySelector<HTMLElement>("[data-card-action]");
  if (action === null) return card.querySelector("h2 a");
  return action.matches(":disabled") ? null : action;
}

/** `PRIMARY_BUTTON`'s own corner, `--radius-5`, as Motion needs it: a number. */
const FEATURED_BUTTON_RADIUS = 16;

/** Half the `48px` circle. */
const FEATURED_TICK_RADIUS = 24;
