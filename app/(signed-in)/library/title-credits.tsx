"use client";

import { useEffect, useId, useRef, useState } from "react";

import { SECONDARY_BUTTON_COMPACT } from "@/app/buttons";
import { initialsOf } from "@/app/poster";
import { RailTrack, showWhole } from "@/app/rail-track";
import { Block } from "@/app/skeleton";
import { ERROR_RECOVERY_COMPACT } from "@/errors/recovery-buttons";
import { ReferenceLine } from "@/errors/reference-line";
import { WarningSign } from "@/errors/warning-sign";
import type { CastAndCrew } from "@/tmdb/catalogue";
import type { CastMember, WatchProvider, WhereToWatch } from "@/tmdb/live-facts";
import type { TitleKind } from "@/tmdb/mirror";
import { WATCH_PROVIDER_REGION_NAME } from "@/tmdb/region";
import { WHERE_TO_WATCH_FAILURE } from "./live-fact-copy";
import type { Phase } from "./retry-answer";

/**
 * The title page's cast, as it is once TMDB has answered, and its *Where to watch* line in
 * every state. Apart from `live-title-facts.tsx`, which cannot be rendered under Vitest, so
 * these can.
 *
 * The pictures are plain `<img>`s from TMDB's CDN, for `app/poster.tsx`'s reasons, and the
 * name beside each is its text, so the picture is hidden from screen readers.
 */

/** How many services show before *more* is pressed. */
const SHOWN_SERVICES = 3;

/**
 * A picture that says when it could not be loaded. It may have failed before React was
 * listening, on a server-rendered page, so a broken one is asked for again and fails into
 * `onFail`.
 */
function Picture({
  src,
  className,
  onFail,
}: {
  src: string;
  className: string;
  onFail: () => void;
}) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={(img) => {
        if (img?.complete && img.naturalWidth === 0) img.src = src;
      }}
      src={src}
      alt=""
      aria-hidden="true"
      loading="lazy"
      decoding="async"
      onError={onFail}
      className={`block h-full w-full object-cover ${className}`}
    />
  );
}

/** A service's logo and name. Not pressable: TMDB gives no link into a service. */
function Service({
  provider,
  ref,
}: {
  provider: WatchProvider;
  ref?: React.Ref<HTMLLIElement>;
}) {
  const [failed, setFailed] = useState(false);

  return (
    <li
      ref={ref}
      // Focusable only by script: where the focus goes when *more* is pressed.
      tabIndex={-1}
      className="flex h-11 shrink-0 items-center gap-2.5 rounded-[var(--radius-1)] focus-visible:-outline-offset-2"
    >
      {provider.logoPath === null || failed ? null : (
        <span className="h-10 w-10 shrink-0 overflow-hidden rounded-[var(--radius-1)] bg-sunk">
          <Picture
            src={`https://image.tmdb.org/t/p/w92${provider.logoPath}`}
            className=""
            onFail={() => setFailed(true)}
          />
        </span>
      )}
      <span className="text-item font-medium text-text">{provider.name}</span>
    </li>
  );
}

/** *Watch on*, then the services, at most `SHOWN_SERVICES` of them until *more* is pressed. */
function Services({ providers }: { providers: readonly WatchProvider[] }) {
  const [all, setAll] = useState(false);
  const firstRevealed = useRef<HTMLLIElement>(null);
  // The button that was pressed is gone, so the focus goes to the first it brought out.
  useEffect(() => {
    if (!all) return;
    firstRevealed.current?.focus({ preventScroll: true });
    firstRevealed.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [all]);

  const shown = all ? providers : providers.slice(0, SHOWN_SERVICES);
  const held = providers.length - shown.length;

  return (
    <>
      <span className="text-item text-dim">Watch on</span>
      <ul className="flex items-center gap-5">
        {shown.map((provider, index) => (
          <Service
            key={provider.id}
            provider={provider}
            ref={index === SHOWN_SERVICES ? firstRevealed : undefined}
          />
        ))}
        {held === 0 ? null : (
          <li className="shrink-0">
            <button
              type="button"
              onClick={() => setAll(true)}
              className={`${SECONDARY_BUTTON_COMPACT} focus-visible:-outline-offset-2`}
            >
              {`${held} more`}
            </button>
          </li>
        )}
      </ul>
    </>
  );
}

/** With no service to name, the line says which kind of none it is. */
function Watch({ services, rentOrBuy }: WhereToWatch) {
  if (services.length > 0) return <Services providers={services} />;
  return (
    <span className="text-item text-dim">
      {rentOrBuy ? "Rent or buy only" : `Not streaming in ${WATCH_PROVIDER_REGION_NAME}`}
    </span>
  );
}

/**
 * *Where to watch*: **one line, 44px high whatever it holds**, so nothing under it moves as
 * it loads, answers, fails or is tried again. What does not fit scrolls sideways; nothing
 * wraps.
 *
 * The line is the same element in every state, so the focus a *Try again* gives it is still
 * there when the answer comes. It is a tab stop while it has somewhere to scroll.
 */
export function WhereToWatchLine({
  phase,
  onRetry,
}: {
  phase: Phase<WhereToWatch>;
  /** Absent only while the first read is streaming, when there is no button to press. */
  onRetry?: () => void;
}) {
  const heading = useId();
  const line = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const box = line.current;
    if (box === null || content.current === null) return;
    const observer = new ResizeObserver(() => setOverflows(box.scrollWidth > box.clientWidth));
    observer.observe(box);
    observer.observe(content.current);
    return () => observer.disconnect();
  }, []);

  return (
    <div>
      <h2 id={heading} className="sr-only">
        Where to watch
      </h2>
      {/* To the screen's edges below `lg`, as the cast's row goes. The rings inside are
          drawn inward: the line clips what reaches past its 44px. */}
      <div
        ref={line}
        role="group"
        aria-labelledby={heading}
        tabIndex={overflows ? 0 : -1}
        onFocus={(event) => {
          if (event.target !== event.currentTarget) showWhole(event);
        }}
        className="-mx-gutter h-11 scroll-px-gutter overflow-x-auto overflow-y-hidden rounded-[var(--radius-1)] px-gutter whitespace-nowrap [scrollbar-width:none] focus-visible:-outline-offset-2 lg:-mx-1.5 lg:scroll-px-1.5 lg:px-1.5 [&::-webkit-scrollbar]:hidden"
      >
        {/* As wide as what it holds. The padding after it is inside what scrolls. */}
        <div ref={content} className="flex h-11 w-max items-center">
          {phase.kind === "loading" ? (
            <div role="status" className="flex items-center gap-2.5">
              <span className="sr-only">Where to watch</span>
              <Block className="h-10 w-10" />
              <Block className="h-3 w-24" />
            </div>
          ) : phase.kind === "failed" ? (
            <div className="flex items-center gap-3">
              <p className="flex items-center gap-2.5 text-note text-text">
                <WarningSign className="h-5 w-5" />
                {WHERE_TO_WATCH_FAILURE}
              </p>
              <button
                type="button"
                onClick={() => {
                  // The button is about to go, and the line stays.
                  line.current?.focus({ preventScroll: true });
                  onRetry?.();
                }}
                // Its ring is drawn inside, in the colour of its words: in its own it
                // would not be seen.
                className={`${ERROR_RECOVERY_COMPACT} focus-visible:outline-ground focus-visible:-outline-offset-4`}
              >
                Try again
              </button>
              {phase.reference === null ? null : <ReferenceLine reference={phase.reference} />}
            </div>
          ) : (
            // `arrive` on the answer only, for `LiveFactSection`'s reason.
            <div className="arrive flex items-center gap-4">
              <Watch {...phase.value} />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The region, without which one country's services read as everyone's (`tmdb/region.ts`),
 * and the JustWatch credit TMDB's terms ask for wherever its provider data is shown. It
 * stands under the cast and depends on no read.
 */
export function WatchCredit() {
  return (
    <p className="mt-5 text-meta text-dim">
      Where to watch is for {WATCH_PROVIDER_REGION_NAME}, from JustWatch.
    </p>
  );
}

/** One of the cast: their photograph, or their initials, then the name and the role. */
function Member({ member, listed }: { member: CastMember; listed: boolean }) {
  const [failed, setFailed] = useState(false);

  return (
    <li
      className={`w-24 shrink-0 snap-start text-center ${
        listed ? "lg:flex lg:w-auto lg:items-center lg:gap-3 lg:py-2.5 lg:text-left" : ""
      }`}
    >
      <span
        aria-hidden="true"
        className={`mx-auto grid h-21 w-21 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-full)] bg-sunk text-row font-semibold text-dim ${
          listed ? "lg:mx-0 lg:h-14 lg:w-14 lg:text-item" : ""
        }`}
      >
        {member.profilePath === null || failed ? (
          <span data-initials="">{initialsOf(member.name)}</span>
        ) : (
          <Picture
            src={`https://image.tmdb.org/t/p/w185${member.profilePath}`}
            // A portrait cut to a circle keeps the face, which sits above the middle.
            className="object-[50%_18%]"
            onFail={() => setFailed(true)}
          />
        )}
      </span>
      <span className={`mt-2 block min-w-0 [overflow-wrap:anywhere] ${listed ? "lg:mt-0" : ""}`}>
        <span className="line-clamp-2 text-item font-medium text-text">{member.name}</span>
        {member.character === null ? null : (
          <span className="line-clamp-2 text-meta text-dim">{member.character}</span>
        )}
      </span>
    </li>
  );
}

/**
 * Whether the cast's row is a tab stop: while it has somewhere to scroll, and for as long as
 * it holds the focus. Taking the stop away then would drop the focus to the page.
 */
const takesFocus = (row: HTMLElement) =>
  row.scrollWidth > row.clientWidth || row === document.activeElement;

/**
 * The cast: below `lg`, one row that scrolls sideways to the screen's edges. From `lg` a
 * show's is a list beside its episodes; a film has nothing beside its cast, so there the
 * row wraps.
 */
function Cast({ cast, listed }: { cast: readonly CastMember[]; listed: boolean }) {
  const track = useRef<HTMLOListElement>(null);
  // Nothing in the row can be focused, so the row itself is: not every browser gives a
  // scroller that by itself.
  const [stop, setStop] = useState(false);
  useEffect(() => {
    const row = track.current;
    if (row === null) return;
    const observer = new ResizeObserver(() => setStop(takesFocus(row)));
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  return (
    <RailTrack
      ref={track}
      aria-label="Cast"
      tabIndex={stop ? 0 : undefined}
      onBlur={(event) => setStop(takesFocus(event.currentTarget))}
      // The ring is drawn inside: the row ends at the screen's edges, where one outside
      // would be cut off.
      className={`-mx-gutter flex snap-x scroll-px-gutter gap-3 overflow-x-auto px-gutter py-1 [scrollbar-width:none] focus-visible:-outline-offset-2 lg:mx-0 lg:overflow-visible lg:px-0 [&::-webkit-scrollbar]:hidden ${
        listed ? "lg:block lg:divide-y lg:divide-hair" : "lg:flex-wrap lg:gap-y-5"
      }`}
    >
      {cast.map((member) => (
        <Member key={member.id} member={member} listed={listed} />
      ))}
    </RailTrack>
  );
}

/** *Cast* once there is no crew to name; until that is known, *Cast & crew*. */
export const castHeading = (credit: CastAndCrew) =>
  credit.crew.length === 0 ? "Cast" : "Cast & crew";

/**
 * The line naming who made the title, then the cast. The line stays above: who directed or
 * created a title is the same read, and dropping it would throw away a fact the page
 * already has.
 */
export function Credits({ credit, kind }: { credit: CastAndCrew; kind: TitleKind }) {
  if (credit.cast.length === 0 && credit.crew.length === 0) {
    return <p className="text-item text-dim">Nothing listed.</p>;
  }

  return (
    <>
      {credit.crew.length === 0 ? null : (
        <p className="mb-3 text-meta text-dim [overflow-wrap:anywhere]">
          {credit.crew.map((one) => `${one.name} (${one.job})`).join(" · ")}
        </p>
      )}
      {credit.cast.length === 0 ? null : <Cast cast={credit.cast} listed={kind === "show"} />}
    </>
  );
}
