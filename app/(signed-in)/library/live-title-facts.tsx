"use client";

import { useEffect, useState } from "react";

import { FAILURE_SECTION } from "@/errors/failure-treatment";
import { ReferenceLine } from "@/errors/reference-line";
import { ERROR_RECOVERY } from "@/errors/recovery-buttons";
import { WarningSign } from "@/errors/warning-sign";
import type { CastAndCrew } from "@/tmdb/catalogue";
import { Block } from "@/app/skeleton";
import type { SynopsisAndGenres, WhereToWatch } from "@/tmdb/live-facts";
import type { TitleKind } from "@/tmdb/mirror";
import { LIVE_FACT_FAILURE } from "./live-fact-copy";
import { PROGRAMME_NOTE_SECTION, SYNOPSIS_PROSE } from "./programme-note-section";
import { answerToRetry, endVisit, phaseOf, type Phase } from "./retry-answer";
import { Credits, WhereToWatchLine, castHeading } from "./title-credits";
import {
  titleCastAndCrewAction,
  titleSynopsisAction,
  titleWhereToWatchAction,
  type Outcome,
} from "./title-detail-actions";

/**
 * The three live-only sections of title detail — synopsis, where to watch, cast and
 * crew. *"One failed fetch must never take the screen, and the mirrored half of the page
 * works even when TMDB is down."* The mirrored half is `ProgrammeNoteContent`, already on
 * screen by the time any section here renders; their job is narrower — three independent
 * outcomes, three independent failures, none of which may touch the other two or the page
 * around them.
 *
 * ── Read on the server, retried from here (issue #218) ───────────────────────────────
 *
 * The first read is not made here. `live-title-facts-streamed.tsx`'s async Server
 * Components — used by title detail and the unowned-title page — each await one read
 * behind its own `<Suspense>` and hand the outcome to one of the `*FactSection` wrappers
 * below as `initial`, so the page shell ships the moment the mirrored read is done and
 * each section streams in as its own TMDB call resolves. A request of its own is made
 * only when a reader clicks *Try again* on a section that failed (`useLiveFact`).
 *
 * `title-detail-actions.ts` explains why that retry is three separate actions rather than
 * one: *fails inline within its own section* only holds if a failed credits fetch cannot
 * take the synopsis down with it.
 */
/**
 * The sections: synopsis and cast each a fixed (non-generic) instantiation of
 * `LiveFactSection` below, with `heading`, `refetch` and `render` hard-coded rather than
 * threaded in, and where to watch its own one line (`title-credits.tsx`). The Server
 * Components in `live-title-facts-streamed.tsx` hand each one nothing but `initial` (a
 * plain, already-resolved `Outcome<T>`) and the numbers that identify the read, all
 * serialisable. A `render` or `refetch` function is not — it cannot cross from a Server
 * Component — which is why the closure is built inside this client module.
 */
export function SynopsisFactSection({
  kind,
  tmdbId,
  initial,
  nested = false,
}: {
  kind: TitleKind;
  tmdbId: number;
  initial: Outcome<SynopsisAndGenres>;
  /**
   * Drawn inside a card that already exists — the title pages' hero, where the synopsis now
   * sits under the poster row rather than in a card of its own. `LiveFactSection`'s own
   * docblock carries what it changes.
   */
  nested?: boolean;
}) {
  return (
    <LiveFactSection
      heading="Synopsis"
      // The board sets the synopsis straight under the actions with no heading (Charcoal
      // §8.6); the heading stays for assistive technology.
      headingHidden
      initial={initial}
      nested={nested}
      placeholder={<SynopsisPlaceholder />}
      refetch={() => titleSynopsisAction(kind, tmdbId)}
      render={(about) =>
        about.synopsis === null && about.genres.length === 0 ? null : <About {...about} />
      }
    />
  );
}

/** The synopsis, then the genres in one line. Either stands without the other. */
function About({ synopsis, genres }: SynopsisAndGenres) {
  return (
    <>
      {synopsis === null ? null : <p className={`break-words ${SYNOPSIS_PROSE}`}>{synopsis}</p>}
      {genres.length === 0 ? null : (
        <p
          className={`max-w-[68ch] break-words text-meta text-dim ${synopsis === null ? "" : "mt-2"}`}
        >
          {genres.join(", ")}
        </p>
      )}
    </>
  );
}

/**
 * The synopsis while it loads, three lines high: grey bars in the lines `SYNOPSIS_PROSE`
 * would set. What is under it may move once, when the answer comes.
 */
export function SynopsisPlaceholder() {
  return (
    <div role="status" className={NESTED_SECTION}>
      <span className="sr-only">Synopsis</span>
      <div aria-hidden="true" className="max-w-[68ch] text-note leading-[1.45]">
        {["w-full", "w-[92%]", "w-[64%]"].map((width) => (
          <span key={width} className="flex h-[1.45em] items-center">
            <Block className={`h-3 ${width}`} />
          </span>
        ))}
      </div>
    </div>
  );
}

export function WatchProvidersFactSection({
  kind,
  tmdbId,
  initial,
}: {
  kind: TitleKind;
  tmdbId: number;
  initial: Outcome<WhereToWatch>;
}) {
  const { phase, retry } = useLiveFact(initial, () => titleWhereToWatchAction(kind, tmdbId));
  return <WhereToWatchLine phase={phase} onRetry={retry} />;
}

export function CastAndCrewFactSection({
  kind,
  tmdbId,
  initial,
}: {
  kind: TitleKind;
  tmdbId: number;
  initial: Outcome<CastAndCrew>;
}) {
  return (
    <LiveFactSection
      heading="Cast & crew"
      headingFor={castHeading}
      initial={initial}
      refetch={() => titleCastAndCrewAction(kind, tmdbId)}
      render={(credit) => <Credits credit={credit} kind={kind} />}
    />
  );
}

/** The pending placeholder for one section — the cast's `Suspense` fallback
 *  (`live-title-facts-streamed.tsx`), and `LiveFactSection`'s own while a retry is in
 *  flight, so the first wait and a retried one look the same. The synopsis passes its own,
 *  `SynopsisPlaceholder`. */
export function LiveFactPlaceholder({ heading }: { heading: string }) {
  // Quiet, per this screen's "loading" row: metadata
  // and episodes arriving is a normal moment of this page, not an event.
  return (
    <div className={SECTION_CARD}>
      <p role="status" className="code-line text-dim">
        {heading}
      </p>
    </div>
  );
}

/**
 * A live section's own card, and the same section drawn inside somebody else's.
 *
 * ── Why `nested` is a class swap and not a second component ──────────────────────────
 *
 * The synopsis renders inside `TitleHero`, nested. Everything else about it is
 * unchanged — the same heading, the same three phases, the same inline failure with the
 * same sentence, the same reference id and the same *Try again*. That is exactly what
 * `LiveFactSection` exists to keep identical (its own docblock), so the difference is the
 * two lines it actually is — no card, no `--raised` ground on `--raised`, and the section
 * rhythm swapped for the tighter gap a card's interior takes.
 *
 * `mt-5` rather than `PROGRAMME_NOTE_SECTION`'s `mt-7`: the hero's interior already spaces
 * its own blocks at that step (the poster row to the controls beneath it), and a `1.75rem`
 * gap inside a card reads as a gap *between* cards.
 */
// Flat on the page under a Heading (Charcoal §8.7), not a raised card: the boards
// draw Cast as a section of the page, like the episode list above it.
const SECTION_CARD = PROGRAMME_NOTE_SECTION;
const NESTED_SECTION = "mt-5";

/**
 * One live-only fact's whole state machine — loading, loaded, or failed, entirely
 * independent of its siblings. How a *Try again* ends is `retry-answer.ts`'s.
 *
 * `initial` seeds `phase` at mount and nothing after — every caller keys this component
 * (or the component that owns it) by title, so a new title is a new mount with its own
 * `initial`, not a prop change an existing instance would have to reconcile. `loading` is
 * reached only from `retry`, a reader's own action: no fetch is made on the component's own
 * account. The one `useEffect` ends the visit's retries when the page goes, and with it all
 * three facts.
 */
function useLiveFact<T>(initial: Outcome<T>, refetch: () => Promise<Outcome<T>>) {
  const [phase, setPhase] = useState<Phase<T>>(() => phaseOf(initial));

  useEffect(() => endVisit, []);

  function retry() {
    setPhase({ kind: "loading" });
    void answerToRetry(refetch).then((outcome) => setPhase(phaseOf(outcome)));
  }

  return { phase, retry };
}

/**
 * The synopsis's and the cast's section. Generic over what TMDB hands back.
 *
 * `render` may return `null` (no synopsis and no genres): the section then renders nothing,
 * which is the honest answer to *TMDB has these fields and they are empty* — not a failure,
 * and not worth a heading over nothing.
 */
function LiveFactSection<T>({
  heading,
  headingFor,
  headingHidden = false,
  initial,
  refetch,
  render,
  nested = false,
  placeholder,
}: {
  heading: string;
  /** The heading once the fact is here, where what is in it decides the words. */
  headingFor?: (value: T) => string;
  /**
   * This section is drawn inside a card that already exists, so it draws none of its own —
   * `NESTED_SECTION` above carries the whole argument. Only the synopsis passes it, and
   * only on title detail, where it sits in the hero's card under the poster row.
   */
  nested?: boolean;
  /** Keep the heading for assistive technology only — the title synopsis (Charcoal §8.6). */
  headingHidden?: boolean;
  initial: Outcome<T>;
  /**
   * What *Try again* runs — a thunk, closed over whatever identifies this read, so this
   * component knows the shape of none of them. Every caller is a wrapper inside this
   * `"use client"` module, which is where the closure has to be built.
   */
  refetch: () => Promise<Outcome<T>>;
  render: (value: T) => React.ReactNode;
  /** What it waits with, where that isn't `LiveFactPlaceholder`. */
  placeholder?: React.ReactNode;
}) {
  const { phase, retry } = useLiveFact(initial, refetch);

  if (phase.kind === "loading") {
    return placeholder ?? <LiveFactPlaceholder heading={heading} />;
  }

  if (phase.kind === "failed") {
    return (
      <div className={nested ? NESTED_SECTION : SECTION_CARD}>
        <SectionHead heading={heading} hidden={headingHidden} />
        {/* `live-fact-copy.ts`, not prose written here: this module's import graph is
            `server-only` and cannot be rendered under Vitest, and naming the sentence
            there is what lets `tests/live-fact-failure.test.ts` check it. */}
        {/* The failure treatment's `danger` line and sign, so it never looks like the
            section's own content, or like an empty one. */}
        <div className={`${headingHidden ? "" : "mt-3 "}${FAILURE_SECTION}`}>
          <p className="flex max-w-[62ch] items-start gap-2.5 text-note text-text">
            <WarningSign />
            {LIVE_FACT_FAILURE}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-4">
            <button type="button" onClick={retry} className={ERROR_RECOVERY}>
              Try again
            </button>
            {phase.reference === null ? null : <ReferenceLine reference={phase.reference} />}
          </div>
        </div>
      </div>
    );
  }

  const content = render(phase.value);
  if (content === null) return null;

  // `arrive` on the resolved section only. The placeholder above must not have it — a
  // placeholder that rises in makes the wait itself an event — and neither must the
  // failure, because an error sliding into place reads as a notification arriving rather
  // than as a region reporting what happened to it.
  return (
    <div className={`arrive ${nested ? NESTED_SECTION : SECTION_CARD}`}>
      <SectionHead heading={headingFor?.(phase.value) ?? heading} hidden={headingHidden} />
      <div className={headingHidden ? undefined : "mt-3"}>{content}</div>
    </div>
  );
}

/**
 * A section Heading — `h2` under the page's one `h1` (Charcoal §12), at
 * Heading size. `hidden` keeps it for assistive technology alone: the title synopsis,
 * which the board sets with no heading at all.
 */
function SectionHead({ heading, hidden }: { heading: string; hidden: boolean }) {
  return (
    <h2 className={hidden ? "sr-only" : "bill-title text-bill-lg text-text"}>{heading}</h2>
  );
}
