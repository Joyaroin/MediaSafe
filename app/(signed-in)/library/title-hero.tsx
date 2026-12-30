import type { CSSProperties, ReactNode } from "react";

import { HOW_FAR_YOU_ARE } from "@/app/accent-meaning";
import { posterSrc } from "@/app/poster";
import { posterBandStyle, titleScrimGradient } from "@/app/poster-tint";
import { HeroPoster } from "./hero-poster";
import { HERO_POSTER_PLACE, HERO_WORDS_PLACE } from "./hero-poster-measure";
import { titleNameSize } from "./name-size";
import { seasonHeading } from "./season-grouping";

/**
 * The head of a title's page — issue #357 — shared by a title you own and one you do not.
 *
 * ── One layout, and what varies ──────────────────────────────────────────────────────
 *
 * There used to be two detail pages: an owned title's, with a small poster beside its
 * facts, and a catalogue title's, with a full-width poster and a square *Add to My Shows*
 * button. Now both render this: the poster over a softened copy of itself that fades into
 * the page, the name, one line and the state beside it, and under them, in this order, the
 * actions, where to watch, progress and the synopsis (issue #709). The caller decides what
 * goes in each place; the page is otherwise the same page.
 *
 * ── The poster hangs, and the words sit at the foot — issue #709 ─────────────────────
 *
 * The poster and the words share one grid cell (`hero-poster-measure.ts`), so a name of
 * any length leaves the poster where the loading screen drew it.
 *
 * ── The backdrop is the poster, softened ─────────────────────────────────────────────
 *
 * The mirror stores no backdrop art — backdrops are live TMDB facts nothing fetches yet —
 * so the band behind the head is the poster itself, enlarged, blurred and faded into the
 * ground. It is decoration: `aria-hidden`, lazy, and absent when there is no poster.
 *
 * ── On a band of the poster's own colour — Charcoal, issue #398 ──────────────────────
 *
 * Under the softened poster is the band (`app/poster-tint.ts`'s `BAND`): the stored hue
 * at 52% lightness, one value for both themes. It replaced issue #361's pale wash. A
 * title with no stored colour has no band; the area shows `sunk`, nothing guessed.
 *
 * Over both is a `ground` scrim, and it is **measured from the words, not the artwork or
 * the row**: it is the background of the words' own box, whose top padding
 * (`--scrim-run`) is the room above the words that the scrim rises in. The box is as wide
 * as the row and ends at its foot, so the scrim has no side edge and is solid along the
 * band's whole foot. `tests/poster-tint.test.ts` composites the same stops over white and
 * black artwork against handoff §10's floors, and `tests/e2e/title-tint.spec.ts` reads them
 * off the screen.
 *
 * ── It recedes as you scroll — issue #369 ────────────────────────────────────────────
 *
 * `hero-recede-band` and `hero-recede-poster` are a CSS scroll-driven animation
 * (`app/globals.css`): the band fades and the poster shrinks as the page scrolls toward
 * the episodes. No script, and static where the browser or the reader says so.
 *
 * ── The poster sizes off its wrapper ─────────────────────────────────────────────────
 *
 * The wrapper carries the `view-transition-name` and `HeroPoster` the width, and the poster
 * fills it (`w-full`). A percentage or fixed width on the poster inside a shrink-to-fit
 * wrapper sizes the pair down to almost nothing — `titles/[entryId]/pending-poster.tsx` is
 * built the same way so the morph's two halves are one size.
 */
export function TitleHero({
  name,
  posterPath,
  posterColour,
  posterTransitionName,
  libraryEntryId,
  meta,
  status,
  actions,
  whereToWatch,
  progress,
  synopsis,
  back,
}: {
  name: string;
  posterPath: string | null;
  /** `title.poster_colour` — `null` draws the untinted band. */
  posterColour: string | null;
  /** The poster morph's name, when a surface opened this page with one. */
  posterTransitionName?: string;
  /** The entry this hero is for — what `HeroPoster` reads the carried image by. */
  libraryEntryId?: string;
  meta: string | null;
  /** Where the title stands — owned titles only. */
  status?: {
    readonly label: string;
    /** A line under the label, when the state needs one — *Dropped* says how it clears. */
    readonly note?: string;
  } | null;
  /** The main button, then the secondary ones. */
  actions: ReactNode;
  /** A streamed live fact, under the actions. */
  whereToWatch: ReactNode;
  /** Episodes watched of one season's episodes — shows only (`seasonWatchProgress`). */
  progress?: {
    readonly watched: number;
    readonly total: number;
    readonly seasonNo: number;
  } | null;
  /** The synopsis, a streamed live fact. */
  synopsis: ReactNode;
  /** The round back button, laid over the band (`BackBar overArtwork`, Charcoal §8.6). */
  back?: ReactNode;
}) {
  return (
    // `-mt-3` gives back the signed-in layout's phone padding, so the band runs to the top
    // edge as the board draws it (Charcoal §8.6). Desktop has no such padding.
    <section className="relative -mt-3 lg:mt-0">
      {back}
      <div className="relative isolate grid" style={posterBandStyle(posterColour)}>
        <HeroBand posterPath={posterPath} />

        {/* Above the words' box, which lies across it. */}
        <div
          className={`hero-recede-poster relative z-[1] ${HERO_POSTER_PLACE}`}
          data-title-poster={libraryEntryId}
          style={
            posterTransitionName === undefined
              ? undefined
              : { viewTransitionName: posterTransitionName, viewTransitionClass: "poster" }
          }
        >
          <HeroPoster libraryEntryId={libraryEntryId} posterPath={posterPath} name={name} />
        </div>

        <div
          className={`pt-[var(--scrim-run)] [--scrim-run:112px] ${HERO_WORDS_PLACE}`}
          style={{ backgroundImage: titleScrimGradient("var(--scrim-run)") }}
        >
          {/* `arrive-panel` here and under the row, and **not** on the section: the poster
              is the morph's landing, and an ancestor animating from `opacity: 0` and 8px
              down took the poster with it — it faded and dropped right after it landed, the
              jerk at the end of every morph (UI overhaul). Everything around it still
              arrives, and the scrim is there from the first frame. */}
          <div className="arrive-panel flex min-w-0 flex-1 flex-col items-start gap-1.5 pb-0.5">
            <HeroName name={name} />

            {meta === null ? null : (
              <p className="text-meta text-dim" data-numeric>
                {meta}
              </p>
            )}

            {status === null || status === undefined ? null : <HeroState {...status} />}
          </div>
        </div>
      </div>

      <div className="arrive-panel relative mt-4 flex flex-col gap-3.5 px-gutter lg:px-10">
        {/* One row: the filled action takes what is left, the square icon buttons sit at
            its end (§8.6). `lg:max-w` so it does not stretch across a desktop column. */}
        <div className="flex items-center gap-2 lg:max-w-[480px]">{actions}</div>
        {whereToWatch}
        {progress === null || progress === undefined ? null : (
          <WatchedBar
            watched={progress.watched}
            total={progress.total}
            seasonNo={progress.seasonNo}
          />
        )}
        {synopsis}
      </div>
    </section>
  );
}

/**
 * The band and the softened poster — the head row's own background, behind the poster and
 * the words (`-z-10` inside the row's `isolate`). The band reads `--band` from the row, or
 * `sunk` when the title has none. `hero-recede-band` fades both as the page scrolls, under
 * a scrim that stays, which only ever leaves more `ground` behind the words, never less.
 */
function HeroBand({ posterPath }: { posterPath: string | null }) {
  return (
    <div
      aria-hidden="true"
      className="hero-recede-band absolute inset-0 -z-10 overflow-hidden bg-[var(--band,var(--color-sunk))]"
    >
      {posterPath === null ? null : (
        // eslint-disable-next-line @next/next/no-img-element -- decoration behind the head, from the same TMDB CDN `poster.tsx` reads with a plain <img> for its own stated reasons
        <img
          src={posterSrc(posterPath, 342)}
          alt=""
          loading="lazy"
          decoding="async"
          className="h-full w-full scale-110 object-cover opacity-45 blur-2xl"
        />
      )}
    </div>
  );
}

/**
 * The name: Title size from `lg:`, and below it the size `name-size.ts` works out for its
 * longest word (issue #719). The wrapper is the container that size's `100cqw` is read from,
 * the room beside the poster. Three lines below `lg:` and two from there, then the ellipsis,
 * and the whole name stays in the DOM, so a screen reader hears all of it.
 *
 * `break-words` splits a word that is wider than the column at 1.625rem. The browser
 * hyphenates from `lg:` only, and balances the lines from there only (`max-lg:text-wrap` undoes
 * `bill-title`'s): below it, either can split a word that would fit. Chromium's balancing did,
 * under the three-line clamp. A Korean name is kept to its words below `lg:` (`break-keep`),
 * where the browser would break inside one.
 *
 * The padding keeps an *Ü*'s dots and a *g*'s foot inside the box the clamp cuts to, and the
 * margins take the room back.
 */
function HeroName({ name }: { name: string }) {
  return (
    <div className="@container self-stretch">
      <h1
        className={`bill-title -mt-[0.1em] -mb-[0.08em] line-clamp-3 break-words pt-[0.1em] pb-[0.08em] text-[length:var(--name-size)] text-text hyphens-manual max-lg:text-wrap lg:line-clamp-2 lg:text-bill-xl lg:hyphens-auto ${
          /\p{Script=Hangul}/u.test(name) ? "max-lg:break-keep" : ""
        }`}
        style={{ "--name-size": titleNameSize(name) } as CSSProperties}
      >
        {name}
      </h1>
    </div>
  );
}

/**
 * The state (Charcoal §6): the Label register in `text`, never a colour — the word is the
 * state, and nothing presses it. It sits under the name and the line, where the scrim
 * reaches the small-text floor, so it has no backing of its own.
 */
function HeroState({ label, note }: { label: string; note?: string }) {
  return (
    <>
      <p className="label-line py-1 text-text">{label}</p>
      {note === undefined ? null : <p className="text-meta text-dim">{note}</p>}
    </>
  );
}

/**
 * How far through **this season** you are (Charcoal §8.6): one `4px` bar, then *1 of 8 ·
 * Season 1*. The fill is coral, `HOW_FAR_YOU_ARE`; the track is `text` at 20%, one
 * value that reads as §6's *24% white* in dark and *16% ink* in light closely enough to
 * need no theme branch.
 */
function WatchedBar({
  watched,
  total,
  seasonNo,
}: {
  watched: number;
  total: number;
  seasonNo: number;
}) {
  const filled = total === 0 ? 0 : Math.round((watched / total) * 100);

  return (
    <div className="mt-1 w-full max-w-[420px]">
      <div
        aria-hidden="true"
        className="h-1 w-full overflow-hidden rounded-[var(--radius-full)] bg-[color-mix(in_oklab,var(--color-text)_20%,transparent)]"
      >
        {/* Slid, not sized: handoff §11.4 never animates `width` (issue #407). */}
        <div
          className={`progress-fill h-full w-full rounded-[var(--radius-full)] ${HOW_FAR_YOU_ARE.fill} transition-transform duration-[var(--dur-base)]`}
          style={{ transform: `translateX(${filled - 100}%)` }}
        />
      </div>

      <p className="mt-1.5 text-meta text-dim" data-numeric>
        {watched} of {total} · {seasonHeading(seasonNo)}
      </p>
    </div>
  );
}
