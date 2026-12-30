"use client";

import { useCallback, useState } from "react";

import { backdropSrc } from "@/app/poster";

/**
 * TMDB's wide picture across the title page's band (issue #712, `title-hero.tsx`).
 *
 * **One file, never both.** `<picture>` picks `w1280` from `lg:` (`64rem`) and `w780` below
 * it. The `<img>` has no `src` of its own: React sets an image's attributes before it puts
 * it inside its `<picture>`, so a `src` there could be asked for beside the chosen one.
 *
 * **Invisible until it has loaded**, so a picture that fails or never answers leaves the
 * band's colour and nothing else. It then fades in, or with reduced motion just appears.
 */
export function HeroBackdrop({ path }: { readonly path: string }) {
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
        onLoad={() => setLoaded(true)}
        className={`h-full w-full object-cover transition-opacity duration-[var(--dur-base)] motion-reduce:transition-none ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
      />
    </picture>
  );
}
