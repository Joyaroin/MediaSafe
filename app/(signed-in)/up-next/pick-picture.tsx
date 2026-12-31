"use client";

import { useCallback, useState } from "react";

import { HeroBackdrop } from "@/app/(signed-in)/library/hero-backdrop";
import { posterSrc } from "@/app/poster";

/**
 * The picture on the pick's card (#852): the title's wide one, and its poster where it has
 * none or the wide one fails to load. With neither, or with a poster that fails too, nothing
 * is drawn over the card's colour.
 */
export function PickPicture({
  backdropPath,
  posterPath,
}: {
  readonly backdropPath: string | null;
  readonly posterPath: string | null;
}) {
  /* The path that failed, so another wide picture starts untried. */
  const [failed, setFailed] = useState<string | null>(null);

  if (backdropPath !== null && backdropPath !== failed) {
    return <HeroBackdrop key={backdropPath} path={backdropPath} first onFail={setFailed} />;
  }
  return posterPath === null ? null : <PickPoster key={posterPath} path={posterPath} />;
}

/** TMDB's poster sizes that a card can need. */
const WIDTHS = [342, 500, 780];

/**
 * About how wide the poster is drawn, for the browser to pick a size by, with its own pixel
 * density. Below `lg:` it is the card's width. From there it is what the card's height
 * needs, or the 40% of the card that the words leave where that is wider, which it is only
 * below 80rem: from there up the card is no wider than 652px.
 */
const DRAWN =
  "(min-width: 80rem) 320px, (min-width: 64rem) max(320px, calc(40vw - 110px)), 100vw";

/**
 * The poster in the wide picture's place, its top at the card's top. Below `lg:` it fills the
 * card. From there it stands in the part the words leave, its left edge faded into the
 * colour behind it.
 *
 * Asked for first and invisible until it has loaded, as the wide picture is.
 */
function PickPoster({ path }: { readonly path: string }) {
  const [loaded, setLoaded] = useState(false);
  /* The server's markup can have loaded before React was listening. */
  const look = useCallback((image: HTMLImageElement | null) => {
    if (image !== null && image.complete && image.naturalWidth > 0) setLoaded(true);
  }, []);

  return (
    // TMDB's own file, as `app/poster.tsx` says.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      ref={look}
      alt=""
      decoding="async"
      fetchPriority="high"
      sizes={DRAWN}
      srcSet={WIDTHS.map((width) => `${posterSrc(path, width)} ${width}w`).join(", ")}
      onLoad={() => setLoaded(true)}
      className={`h-full w-full object-cover object-top transition-opacity duration-[var(--dur-base)] motion-reduce:transition-none lg:ml-[60%] lg:w-[40%] lg:[mask-image:linear-gradient(to_right,transparent,black_45%)] ${
        loaded ? "opacity-100" : "opacity-0"
      }`}
    />
  );
}
