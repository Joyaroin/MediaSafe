import { RememberedTrack } from "./remembered-rail";

/**
 * The head and the track a landing-screen rail is drawn in, with the cards left to the
 * caller — issue #250, and the deleted phone group section's shape at the handoff's
 * measures.
 *
 * Extracted rather than copied for the reason that file gave and #250 inherits: **the
 * gutters are load-bearing on each other.** `scroll-pl-gutter` against the track's own
 * `px-gutter` is what stops the first card of every rail parking under the page gutter,
 * and a second copy of that pairing is a second rail that snaps wrong. The two rails this
 * ticket builds hold different cards at different widths and share exactly this.
 *
 * ── The gutter is the page's, which is what *snap to the page gutter* means ──────────
 *
 * `22px`, the page gutter, so a card's leading edge sits directly under the screen
 * heading the reader is reading. The track carries the gutter rather
 * than the `<section>` precisely so it can bleed to the viewport edges — which is what
 * lets the trailing card be cut by the edge, and that overhang is the whole of *leave the
 * next card peeking*. `snap-x snap-mandatory` here and `snap-start` on each card
 * (`up-next-episode-card.tsx`, and `FilmCard` inside `up-next-film-rail.tsx`) are two
 * halves of one rule: a scroll comes to rest on a whole card, on a flick as much as on a
 * drag.
 *
 * `gap-3` is the handoff's `12` for a rail, against the deleted groups' `14px` for a run of
 * bare posters — a card carries its own padding, so the space between two of them reads
 * wider than the same gap between two posters.
 *
 * ── No arrows, and no rule line beside the head ──────────────────────────────────────
 *
 * `up-next-group.tsx`'s arrows exist because a mouse without a horizontal wheel cannot
 * reach a track at all; that reason has no phone equivalent, and an arrow under a thumb
 * that can already swipe is decoration. The desktop rail's dim rule beside its head goes
 * for the handoff's reason: it draws the head alone.
 *
 * ── No `More`, and that is a deletion rather than an omission ────────────────────────
 *
 * `GroupSection` carried one into each group's own screen. #250 deletes those five routes,
 * so there is nowhere for it to go — and nothing is lost, because the rail is no longer a
 * `slice` of anything: it renders every entry it is handed, bounded by a horizontal scroll
 * rather than by a cap. A run that silently stopped at N would be *showing 10 of 62* with
 * the number filed off.
 *
 * ── An empty rail is absent, and the caller decides that ─────────────────────────────
 *
 * This component is never reached for one: each rail checks its own emptiness before
 * mounting it, because the episode rail's answer is a client-side one (marks can empty it)
 * and the film rail's is a server-side one. What is common is the consequence — no
 * heading, no sentence, no zero, no reserved space.
 */
export function RailSection({
  label,
  children,
}: {
  /** Two words or three, needing no explanation and **carrying no count** — the half of
   *  *no counts, anywhere* that #250 keeps rather than narrows. */
  label: string;
  children: React.ReactNode;
}) {
  return (
    <section className="pt-3.5">
      {/* The head keeps the page's gutter; the track below carries its own, so that it can
          bleed to the viewport edges.

          The Rail's head is the Heading (Charcoal §6, §8.2), the same voice as the
          day headings above it on Coming up. It was the dim label register, from when a
          rail head was *the way through this screen* and not a section of it. */}
      <div className="relative px-gutter pb-2.5">
        <h2 className="bill-title text-bill-lg text-text">{label}</h2>
      </div>

      {/* The track is a client component and the rest of this file is not — it carries the
          rail's own scroll offset across a navigation away and back (#276), and the cards
          inside it stay server-rendered children. `label` is the key it is remembered
          under, which is why this component needs no second prop to say which rail it is. */}
      {/* `py-6 -my-6` is `24px` of drawing room above and below the cards, for a ring, a shadow
          and a lift, which a sideways scroller would otherwise clip. From `lg` the sides are
          `24px` too (`px-6 -ml-0.5`), with no negative margin on the right: it would push the
          track past the window and scroll the page. Each negative margin takes its padding
          back, so at rest no card moves, and the head row is `relative` so it stays above the
          overlap. */}
      <RememberedTrack
        rail={label}
        className="stagger-rise -my-6 flex snap-x snap-mandatory items-start gap-3 overflow-x-auto scroll-pl-gutter px-gutter py-6 [-ms-overflow-style:none] [scrollbar-width:none] lg:-ml-0.5 lg:scroll-pl-6 lg:px-6 [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </RememberedTrack>
    </section>
  );
}

/**
 * How many cards of a rail are on screen before a reader scrolls it.
 *
 * The wider of the two cards decides it: a `262px` episode card plus the track's `12px`
 * gap is `274px` of pitch, and a 390px phone viewport minus the track's own `22px` gutters
 * covers one of those and a third of the next. **Two**, so that the card peeking at the
 * edge — the one the whole rail's affordance rests on — is fetched eagerly rather than
 * arriving grey as a thumb reaches it. The rest of a 199-entry rail stays
 * `app/poster.tsx`'s default lazy.
 *
 * The film rail is narrower and so shows more than two, which means its third card is
 * lazy. That is the right way round to be wrong: an eager fetch for a card nobody scrolls
 * to costs a request, and a lazy one for a card already on screen costs a visible blank.
 * Two is the floor both rails are safe at.
 */
export const FIRST_RUN = 2;
