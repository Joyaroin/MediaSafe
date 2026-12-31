"use client";

/**
 * An `<img>` that doesn't hold a screen back, however soon it is asked for. During a screen change React
 * waits for one that hasn't loaded, and draws the loading screen meanwhile with the page's
 * words all there. One with an `onLoad` is left out of that wait, so this has an empty one.
 *
 * A client component, because a server component can't pass a function to an element. That
 * takes the picture out of what a server render preloads: a server component that draws one
 * preloads it itself (`app/poster.tsx`, `you/you-hero.tsx`).
 */
export function EagerImage(props: React.ComponentProps<"img">) {
  // Each caller says what its picture is called.
  // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
  return <img {...props} onLoad={() => {}} />;
}
