"use client";

import { useCallback, useState } from "react";

import { backdropSrc } from "@/app/poster";

/**
 * TMDB's wide picture across the title page's band (issue #712, `title-hero.tsx`).
 *
 * **One file, never both.** `<picture>` picks `w1280` from `lg:` (`64rem`) and `w780` below
 * it. The `<img>` has no `src` of its own, so the only file it can ask for is the one its
 * `<picture>` picks.
 *
 * **Invisible until it has loaded**, so a picture that fails or never answers draws nothing
 * over the band's colour. It then fades in, or with reduced motion just appears. `onFail` is
 * told the path of one that failed, before React was listening or after: the pick's card
 * draws the poster then (`pick-picture.tsx`), and the title page passes none.
 *
 * Tonight's pick card draws its picture with this too (#768). There it is the first thing on
 * the screen, so it is asked for with `first`.
 */
export function HeroBackdrop({
  path,
  first = false,
  onFail,
}: {
  readonly path: string;
  readonly first?: boolean;
  readonly onFail?: (path: string) => void;
}) {
  const [loaded, setLoaded] = useState(false);
  /* The server's markup can have loaded, or failed, before React was listening. */
  const look = useCallback(
    (image: HTMLImageElement | null) => {
      if (image === null) return;
      if (image.complete && image.naturalWidth > 0) setLoaded(true);
      /* Not told by `complete`, which Firefox answers `true` while an `<img>` with no `src`
         is still loading. `decode` waits for that one, and rejects for a failed one. It
         rejects too when the window's width changes the file: that one is still loading. */
      else if (onFail) {
        image.decode().catch(() => {
          if (image.complete && image.naturalWidth === 0) onFail(path);
        });
      }
    },
    [onFail, path],
  );

  return (
    <picture>
      <source media="(min-width: 64rem)" srcSet={backdropSrc(path, 1280)} />
      <source srcSet={backdropSrc(path, 780)} />
      <img
        ref={look}
        alt=""
        decoding="async"
        fetchPriority={first ? "high" : undefined}
        onLoad={() => setLoaded(true)}
        onError={onFail && (() => onFail(path))}
        className={`h-full w-full object-cover transition-opacity duration-[var(--dur-base)] motion-reduce:transition-none ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
      />
    </picture>
  );
}
