"use client";

import { useCallback, useState } from "react";

import { backdropSrc } from "@/app/poster";

/** Where the `<picture>` below changes from one file to the other. */
const LG = "(min-width: 64rem)";

/**
 * TMDB's wide picture across the title page's band (issue #712, `title-hero.tsx`).
 *
 * **One file, never both.** `<picture>` picks `w1280` from `lg:` (`64rem`) and `w780` below
 * it. The `<img>` has no `src` of its own, so the only file it can ask for is the one its
 * `<picture>` picks.
 *
 * **Invisible until it has loaded**, so a picture that fails or never answers draws nothing
 * over the band's colour. It then fades in, or with reduced motion just appears. `onFail` is
 * told the path of one that failed, before React was listening or after, and in either of its
 * files: the pick's card draws the poster then (`pick-picture.tsx`), and the title page
 * passes none.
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
  const look = useCallback(
    (image: HTMLImageElement | null) => {
      if (image === null) return;
      /* The server's markup can have loaded before React was listening. */
      if (image.complete && image.naturalWidth > 0) setLoaded(true);
      if (!onFail) return;

      /* Or failed. And Chromium sends no `error` for a file the window's width changed to, so
         each change is looked at too. */
      const lg = window.matchMedia(LG);
      let looks = 0;
      const check = async () => {
        const mine = (looks += 1);
        if ((await failed(image, lg)) && mine === looks) onFail(path);
      };
      void check();
      lg.addEventListener("change", check);
      return () => {
        looks += 1;
        lg.removeEventListener("change", check);
      };
    },
    [onFail, path],
  );

  return (
    <picture>
      <source media={LG} srcSet={backdropSrc(path, 1280)} />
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

/**
 * Waits for the picture's answer, and says whether it failed.
 *
 * `decode` waits for a file on its way and rejects for a failed one. It also rejects when the
 * window's width changes the file, and the new one is still on its way: so it is asked again,
 * and only two refusals with no change between them are a failure. `complete` alone can't
 * tell, because Firefox answers `true` while an `<img>` with no `src` is still loading.
 * Elsewhere it is `false` then, which a change there and back again needs.
 */
async function failed(image: HTMLImageElement, lg: MediaQueryList): Promise<boolean> {
  let refusals = 0;
  while (refusals < 2) {
    const wide = lg.matches;
    try {
      await image.decode();
      return false;
    } catch {
      refusals = lg.matches === wide ? refusals + 1 : 0;
    }
  }
  return image.complete && image.naturalWidth === 0;
}
