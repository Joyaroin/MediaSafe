"use client";

import { useState, type ReactNode } from "react";

import { fadesInAfterToss, fadeStarted } from "./card-toss";
import { useKeptFocus } from "./kept-focus";
import { UpNextHeading } from "./up-next-heading";

/**
 * What stands where Tonight's featured card was, when nothing is left to feature (#648): the
 * screen's heading, and the empty screen's sentence. Each fades in after a tossed card has
 * gone, and simply shows otherwise, as it does once that fade has started without it.
 */

/** The screen heading, which takes the keyboard's focus from a card with no successor. */
export function TonightHeading() {
  const [heading, focus] = useKeptFocus<HTMLDivElement>((root) => root.querySelector("h1"));
  const fade = useTossFade();

  return (
    <div ref={heading} {...focus} {...fade}>
      <UpNextHeading />
    </div>
  );
}

export function TonightEmptied({ children }: { children: ReactNode }) {
  const fade = useTossFade();

  return <div {...fade}>{children}</div>;
}

function useTossFade() {
  const [fades, setFades] = useState(fadesInAfterToss);

  return {
    className: fades ? "toss-fade" : undefined,
    /* Sent when the fade's delay, the toss's own time, is up. */
    onAnimationStart: (event: React.AnimationEvent) => {
      if (event.target === event.currentTarget) fadeStarted();
    },
    onAnimationEnd: (event: React.AnimationEvent) => {
      if (event.target === event.currentTarget) setFades(false);
    },
  };
}
