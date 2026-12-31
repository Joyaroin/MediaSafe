"use client";

import { useCallback, useState } from "react";

type ImageProps = Omit<React.ComponentProps<"img">, "ref"> & {
  /** Drawn in the picture's place once it hasn't loaded. */
  fallback?: React.ReactNode;
};

/**
 * An `<img>` that is taken away once it hasn't loaded, because a browser may draw a mark of its
 * own where it stood (Safari's blue "?"). The address that failed is remembered, so another one
 * in the same place is asked for. It adds no `onLoad`, so a screen change waits for it as for a
 * bare `<img>`: React's wait looks at that and not at `onError`.
 */
export function FallibleImage({ fallback = null, onError, ...props }: ImageProps) {
  const { src } = props;
  const [failed, setFailed] = useState<ImageProps["src"] | null>(null);
  /* It may have failed before React was listening, on a server-rendered page. A broken one is
     complete with no width, so nothing is asked for again to find that out. */
  const look = useCallback(
    (image: HTMLImageElement | null) => {
      if (image !== null && image.complete && image.naturalWidth === 0) setFailed(src);
    },
    [src],
  );

  if (src === failed) return fallback;

  return (
    // Each caller says what its picture is called.
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    <img
      {...props}
      ref={look}
      onError={(event) => {
        setFailed(src);
        onError?.(event);
      }}
    />
  );
}

/**
 * A `FallibleImage` that doesn't hold a screen back, however soon it is asked for. During a screen
 * change React waits for an `<img>` that hasn't loaded, and draws the loading screen meanwhile
 * with the page's words all there. One with an `onLoad` is left out of that wait, so this has an
 * empty one.
 *
 * A client component, because a server component can't pass a function to an element. That
 * takes the picture out of what a server render preloads: a server component that draws one
 * preloads it itself (`app/poster.tsx`, `you/you-hero.tsx`).
 */
export function EagerImage(props: ImageProps) {
  return <FallibleImage {...props} onLoad={() => {}} />;
}
