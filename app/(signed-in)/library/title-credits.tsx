"use client";

import { useEffect, useRef, useState } from "react";

import { SECONDARY_BUTTON_COMPACT } from "@/app/buttons";
import { initialsOf } from "@/app/poster";
import { RailTrack } from "@/app/rail-track";
import type { CastAndCrew } from "@/tmdb/catalogue";
import type { CastMember, WatchProvider } from "@/tmdb/live-facts";
import { WATCH_PROVIDER_REGION_NAME } from "@/tmdb/region";

/**
 * The title page's cast and *Where to watch*, as they are once TMDB has answered. Apart
 * from `live-title-facts.tsx`, which cannot be rendered under Vitest, so these two can.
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
      className="flex min-w-0 max-w-full items-center gap-2.5 rounded-[var(--radius-1)]"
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
      <span className="line-clamp-2 min-w-0 text-item font-medium text-text [overflow-wrap:anywhere]">
        {provider.name}
      </span>
    </li>
  );
}

export function Services({ providers }: { providers: readonly WatchProvider[] }) {
  const [all, setAll] = useState(false);
  const firstRevealed = useRef<HTMLLIElement>(null);
  // The button that was pressed is gone, so the focus goes to the first it brought out.
  useEffect(() => {
    if (all) firstRevealed.current?.focus();
  }, [all]);

  // The region, without which one country's services read as everyone's (`tmdb/region.ts`),
  // and the JustWatch credit TMDB's terms ask for wherever its provider data is shown.
  const source = (
    <p className="mt-3 text-meta text-dim">
      In {WATCH_PROVIDER_REGION_NAME} · Data by JustWatch
    </p>
  );

  if (providers.length === 0) {
    return (
      <>
        <p className="text-item text-dim">Nothing listed for streaming.</p>
        {source}
      </>
    );
  }

  const shown = all ? providers : providers.slice(0, SHOWN_SERVICES);
  const held = providers.length - shown.length;

  return (
    <>
      <ul className="flex flex-wrap items-center gap-x-5 gap-y-3">
        {shown.map((provider, index) => (
          <Service
            key={provider.id}
            provider={provider}
            ref={index === SHOWN_SERVICES ? firstRevealed : undefined}
          />
        ))}
        {held === 0 ? null : (
          <li>
            <button type="button" onClick={() => setAll(true)} className={SECONDARY_BUTTON_COMPACT}>
              {`${held} more`}
            </button>
          </li>
        )}
      </ul>
      {source}
    </>
  );
}

/** One of the cast: their photograph, or their initials, then the name and the role. */
function Member({ member }: { member: CastMember }) {
  const [failed, setFailed] = useState(false);

  return (
    <li className="w-24 shrink-0 snap-start text-center lg:flex lg:w-auto lg:items-center lg:gap-3 lg:py-2.5 lg:text-left">
      <span
        aria-hidden="true"
        className="mx-auto grid h-21 w-21 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-full)] bg-sunk text-row font-semibold text-dim lg:mx-0 lg:h-14 lg:w-14 lg:text-item"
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
      <span className="mt-2 block min-w-0 [overflow-wrap:anywhere] lg:mt-0">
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
 * The cast: below `lg`, one row that scrolls sideways to the screen's edges; from `lg`, a
 * list.
 */
function Cast({ cast }: { cast: readonly CastMember[] }) {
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
      className="-mx-gutter flex snap-x scroll-px-gutter gap-3 overflow-x-auto px-gutter py-1 [scrollbar-width:none] focus-visible:-outline-offset-2 lg:mx-0 lg:block lg:divide-y lg:divide-hair lg:overflow-visible lg:px-0 [&::-webkit-scrollbar]:hidden"
    >
      {cast.map((member) => (
        <Member key={member.id} member={member} />
      ))}
    </RailTrack>
  );
}

/**
 * The line naming who made the title, then the cast. The line stays above: who directed or
 * created a title is the same read, and dropping it would throw away a fact the page
 * already has. That is why the heading says *Cast & crew*.
 */
export function Credits({ credit }: { credit: CastAndCrew }) {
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
      {credit.cast.length === 0 ? null : <Cast cast={credit.cast} />}
    </>
  );
}
