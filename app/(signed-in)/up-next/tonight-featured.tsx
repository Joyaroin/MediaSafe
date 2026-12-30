"use client";

import * as m from "motion/react-m";
import Link from "next/link";
import { useLayoutEffect, useState } from "react";

import { CheckmarkIcon } from "@/app/(signed-in)/library/checkmark-icon";
import { titleMetaLine } from "@/app/(signed-in)/library/title-meta-line";
import { DrawnTick, useDrawsMark } from "@/app/(signed-in)/library/watch-mark-motion";
import { stillSrc } from "@/app/(signed-in)/library/episode-still";
import { PRIMARY_BUTTON_LARGE, SECONDARY_BUTTON } from "@/app/buttons";
import { posterSrc } from "@/app/poster";
import { carryPoster } from "@/app/poster-handoff-memory";
import {
  posterBandStyle,
  TONIGHT_SCRIM_LAYOUT,
  tonightScrimGradient,
  tonightScrimVars,
} from "@/app/poster-tint";
import { smooth } from "@/app/motion";
import { Roll } from "@/app/roll";
import type { TonightFilm, TonightShow } from "@/db/access";
import { cardArrived, risesFromToss } from "./card-toss";
import { episodeCode } from "./episode-card-line";
import { useFilmMark } from "./film-mark";
import { finishFactsFor, finishLine, WATCHED } from "./finish-line";
import { useKeptFocus } from "./kept-focus";
import { SeasonBar } from "./season-bar";
import type { TonightPick } from "./tonight-pick";
import { UndoRing, useHold } from "./up-next-card";
import { markLabel, pressWithPulse, shownFor } from "./up-next-episode-row";
import {
  cardPicture,
  featuredPicture,
  queuedEpisodeFullName,
  seasonProgress,
  useUpNextMark,
  type CardPicture,
  type SeasonProgress,
} from "./up-next-mark";

/**
 * **The pick's card** — issue #400 (handoff §8.1), and since #766 a film's too and with the
 * heading above it: an area at least `344px` high (`480px` from `lg:`) over the title's
 * picture, and anchored to its foot the label, the name at Display size, one line, the
 * season's progress for a show (`season-bar.tsx`) and one `56px` filled *Mark watched*.
 * #768 redraws it.
 *
 * Which title it is comes from `tonight-pick.ts`; the card draws what it is handed.
 *
 * ── One store, so it marks exactly as a row does ─────────────────────────────────────
 *
 * A show's card reads `useUpNextMark` and `shownFor` like `UpNextEpisodeRow`, and a film's
 * `useFilmMark` like its row, so a mark here holds, takes an Undo, advances to the next
 * episode, and finishes, exactly as it does there. A card whose title has just finished
 * stands on its tick, without *Undo*, while another mark is still held
 * (`tonight-screen.ts`).
 *
 * ── Text over artwork, measured from the text ────────────────────────────────────────
 *
 * The artwork can be anything, so the text never sits on it bare (handoff §10). The
 * `ground` scrim is the text block's own background, its top padding the scrim's fade, so
 * it is `90%` at the label and solid below it however tall the block grows; a title that
 * wraps grows the area downward rather than climbing into the artwork. `TONIGHT_SCRIM`
 * holds it.
 *
 * ── Nothing teleports — issue #407 (handoff §11.2) ───────────────────────────────────
 *
 * A mark narrows *Mark watched* into a `56px` filled tick at its left edge, with *Watched*
 * beside it and a quiet *Undo* at the right end, and the ring draining round the tick for
 * as long as *Undo* is offered (`FeaturedMark`). In the same beat the season's progress moves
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
 * pick has nothing left to watch, the card is tossed aside and the next
 * rises from behind it (`use-tonight-screen.ts`, `card-toss.ts`). A card that changes title
 * for any other reason just changes. Keyboard focus follows the control it was on
 * (`kept-focus.ts`).
 */
export function TonightFeatured({
  entry,
  kind,
}: {
  entry: TonightShow;
  kind: TonightPick["kind"];
}) {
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

  return (
    <PickCard
      libraryEntryId={entry.libraryEntryId}
      label={kind === "show-not-started" ? "Ready to start" : "Up next"}
      titleName={entry.titleName}
      posterPath={entry.posterPath}
      posterColour={entry.posterColour}
      picture={featuredPicture(entry, showing)}
      linkLabel={`${entry.titleName} — ${code}${episodeName === null ? "" : `, ${episodeName}`}`}
      line={finish ?? episodeLine}
      finish={finish !== null}
      count={progress}
    >
      <SeasonBar progress={progress} joined={finish !== null} />

      <div className="mt-4">
        <FeaturedMark
          shape={`featured-mark-${entry.libraryEntryId}`}
          held={recorded !== null}
          onUndo={mark.held === null || mark.undoable === null ? null : mark.undo}
          undoLabel={
            recorded === null ? "" : `Undo marking ${queuedEpisodeFullName(recorded)} watched`
          }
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
      </div>
    </PickCard>
  );
}

/** A film's card: its name, its line, and the same *Mark watched* (#766). */
export function TonightFeaturedFilm({ film }: { film: TonightFilm }) {
  const mark = useFilmMark(film);
  const recorded = mark.held || mark.leaving;
  const meta = titleMetaLine({
    kind: "film",
    releaseYear: film.releaseYear,
    runtimeMins: film.runtimeMins,
  });

  return (
    <PickCard
      libraryEntryId={film.libraryEntryId}
      label="Ready to watch"
      titleName={film.titleName}
      posterPath={film.posterPath}
      posterColour={film.posterColour}
      picture={cardPicture(film)}
      line={meta ?? "Film"}
      finish={false}
      count={null}
    >
      <div className="mt-4">
        <FeaturedMark
          shape={`featured-mark-${film.libraryEntryId}`}
          held={recorded}
          onUndo={mark.held ? mark.undo : null}
          undoLabel={`Undo marking ${film.titleName} watched`}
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
      </div>
    </PickCard>
  );
}

/** The card both kinds of pick share: the picture, the words and what is under them. */
function PickCard({
  libraryEntryId,
  label,
  titleName,
  posterPath,
  posterColour,
  picture,
  linkLabel,
  line,
  finish,
  count,
  children,
}: {
  libraryEntryId: string;
  label: string;
  titleName: string;
  posterPath: string | null;
  posterColour: string | null;
  picture: CardPicture;
  /** The name's link says more than the name: a show's episode. */
  linkLabel?: string;
  line: string;
  /** The line is a season's finish line, set larger. */
  finish: boolean;
  /** A show's season count, at the line's end. */
  count: SeasonProgress | null;
  children: React.ReactNode;
}) {
  const [card, focus] = useKeptFocus<HTMLElement>(cardControl);
  const [rises, setRises] = useState(() => risesFromToss(libraryEntryId));
  useLayoutEffect(() => cardArrived(libraryEntryId), [libraryEntryId]);

  return (
    <section
      ref={card}
      {...focus}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setRises(false);
      }}
      data-featured={libraryEntryId}
      aria-labelledby="tonight-featured-title"
      className={`relative isolate flex min-h-[344px] flex-col justify-end overflow-hidden lg:min-h-[480px] lg:rounded-[var(--radius-6)] ${TONIGHT_SCRIM_LAYOUT}${rises ? " toss-rise" : ""}`}
      style={{ ...tonightScrimVars(), ...posterBandStyle(posterColour) }}
    >
      <FeaturedArtwork picture={picture} />

      <div
        data-tonight-text=""
        className="relative px-gutter pt-[var(--tonight-fade)] pb-5 xl:px-8 xl:pb-8"
        style={{ backgroundImage: tonightScrimGradient() }}
      >
        <p className="label-line text-text">{label}</p>

        {/* The clamp cuts off whatever is drawn outside the box, so padding makes room for an
            *Ü*'s dots and a *g*'s foot, and the margins take the room back
            (`tests/e2e/type.spec.ts`). */}
        <h2
          id="tonight-featured-title"
          className="bill-title mt-[calc(0.375rem-0.1em)] -mb-[0.08em] line-clamp-2 pt-[0.1em] pb-[0.08em] break-words text-display leading-none text-text"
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
        <div className="mt-2 flex h-6 items-baseline justify-between gap-3">
          {/* Only this line rolls when the hold ends: the episode just recorded lifts out and
              the next one rises in. A season's finish rolls in the same way, in its place. */}
          <Roll rollKey={line} className="min-w-0">
            <p
              className={`truncate leading-6 font-medium ${
                finish ? "finish-line text-bill-md text-text" : "text-row text-text"
              }`}
            >
              {line}
            </p>
          </Roll>
          {count === null ? null : (
            <Roll rollKey={`${count.watched}/${count.released}`} className="shrink-0">
              <p className="text-meta text-dim" data-numeric>
                {count.watched} of {count.released}
              </p>
            </Roll>
          )}
        </div>

        {children}
      </div>
    </section>
  );
}

/**
 * *Mark watched*, and the held control it narrows into — `HeldControl`, redrawn for the
 * pick (handoff §11.2, issue #407).
 *
 * The button and the held tick are one shape to Motion (`layoutId`), so a mark is the
 * button narrowing from its full width to a `56px` circle at its left edge, and the end of
 * the hold is the circle widening back. The tick is drawn, not offered, as on a row: a
 * `span`, since the next episode is not on show yet. *Watched* (Row size) and *Undo* fade in
 * beside it on a token; the ring drains round it while *Undo* is offered.
 *
 * `borderRadius` is in `style` so Motion keeps the corners round through the scale, and the
 * content is `layout` too, so the check and the label are never stretched.
 */
function FeaturedMark({
  shape,
  held,
  onUndo,
  undoLabel,
  press,
}: {
  shape: string;
  /** The tick stands where the button was. */
  held: boolean;
  onUndo: (() => void) | null;
  undoLabel: string;
  /** `null` with nothing to record. */
  press: { run(): void; disabled: boolean; label: string } | null;
}) {
  const draws = useDrawsMark(held);

  if (held) {
    return (
      <div className="flex h-14 items-center gap-4">
        <m.span
          layoutId={shape}
          transition={smooth}
          aria-hidden="true"
          data-held-tick=""
          className="relative flex size-14 shrink-0 items-center justify-center bg-text text-ground"
          style={{ borderRadius: FEATURED_TICK_RADIUS }}
        >
          <m.span layout transition={smooth} className="flex">
            <DrawnTick className="h-6 w-6" draw={draws} />
          </m.span>
          {onUndo === null ? null : <UndoRing outset={5} />}
        </m.span>
        <p className="held-reveal text-row font-semibold text-text">Watched</p>
        {onUndo === null ? null : (
          <button
            type="button"
            data-card-action=""
            onClick={onUndo}
            aria-label={undoLabel}
            className={`held-reveal ml-auto ${SECONDARY_BUTTON}`}
          >
            Undo
          </button>
        )}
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
      className={`${PRIMARY_BUTTON_LARGE} w-full overflow-hidden sm:w-auto sm:min-w-[280px]`}
      style={{ borderRadius: FEATURED_BUTTON_RADIUS }}
    >
      <m.span layout transition={smooth} className="flex items-center gap-2 whitespace-nowrap">
        <CheckmarkIcon className="h-5 w-5" />
        Mark watched
      </m.span>
    </m.button>
  );
}

/** What keyboard focus goes to on the card: *Undo* during the hold, *Mark watched* otherwise,
 *  and the title on a card with neither. Nothing while the button is still disabled. */
function cardControl(card: HTMLElement): HTMLElement | null {
  const action = card.querySelector<HTMLButtonElement>("[data-card-action]");
  if (action === null) return card.querySelector("h2 a");
  return action.disabled ? null : action;
}

/** `PRIMARY_BUTTON_LARGE`'s own corner, `--radius-5`, as Motion needs it: a number. */
const FEATURED_BUTTON_RADIUS = 16;

/** Half the `56px` circle. */
const FEATURED_TICK_RADIUS = 28;

/**
 * The artwork, behind everything: the band (handoff §10), which also shows while the
 * picture loads or when there is none, and over it the picture `featuredPicture` chooses —
 * the episode's still, then the title's poster — cropped to the area.
 *
 * **A picture that fails to load is taken away**, so the band shows rather than the
 * browser's broken-image box: TMDB does drop paths. `failed` remembers *which* source
 * failed, so the next episode's still is tried afresh. The ref catches a failure that
 * happened before hydration, which `onError` — attached by React only once it has
 * hydrated — never hears about.
 */
function FeaturedArtwork({ picture }: { picture: CardPicture }) {
  const src =
    picture.kind === "still"
      ? stillSrc(picture.path, ARTWORK_WIDTH)
      : picture.kind === "poster"
        ? posterSrc(picture.path, ARTWORK_WIDTH)
        : null;
  const [failed, setFailed] = useState<string | null>(null);

  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 -z-10 bg-[var(--band,var(--color-sunk))]"
    >
      {src === null || failed === src ? null : (
        // eslint-disable-next-line @next/next/no-img-element -- the TMDB CDN, read with a plain <img> for `poster.tsx`'s stated reasons; cropped to the area, which `Poster`'s 2/3 box cannot do
        <img
          src={src}
          alt=""
          onError={() => setFailed(src)}
          ref={(image) => {
            if (image !== null && image.complete && image.naturalWidth === 0) setFailed(src);
          }}
          decoding="async"
          // The first thing on the landing screen: never lazy.
          fetchPriority="high"
          className="h-full w-full object-cover"
        />
      )}
    </div>
  );
}

/** Wide enough for the desktop's left column, which both CDN ladders bucket to `w780`. */
const ARTWORK_WIDTH = 780;
