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
 * **Invisible until it has loaded**, so a picture that fails or never answers leaves the
 * band's colour and nothing else. It then fades in, or with reduced motion just appears.
 *
 * Tonight's pick card draws its picture with this too (#768). There it is the first thing on
 * the screen, so it is asked for with `first`.
 */
export function HeroBackdrop({
  path,
  first = false,
}: {
  readonly path: string;
  readonly first?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  /* The server's markup can have loaded before React was listening. */
  const look = useCallback((image: HTMLImageElement | null) => {
    if (image !== null && image.complete && image.naturalWidth > 0) setLoaded(true);
  }, []);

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
        className={`h-full w-full object-cover transition-opacity duration-[var(--dur-base)] motion-reduce:transition-none ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
      />
    </picture>
  );
}
