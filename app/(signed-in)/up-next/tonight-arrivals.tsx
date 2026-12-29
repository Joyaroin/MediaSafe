"use client";

import { useLayoutEffect, useState, type ReactNode } from "react";

import { emptyArrived, fadesInAfterToss } from "./card-toss";
import { useKeptFocus } from "./kept-focus";
import { UpNextHeading } from "./up-next-heading";

/**
 * What stands where Tonight's featured card was, when nothing is left to feature (#648): the
 * screen's heading, and the empty screen's sentence. Each fades in after a tossed card has
 * gone, and simply shows otherwise.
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
  /* The last of the two to arrive, so the fade is spent here. */
  useLayoutEffect(emptyArrived, []);

  return <div {...fade}>{children}</div>;
}

function useTossFade() {
  const [fades, setFades] = useState(fadesInAfterToss);

  return {
    className: fades ? "toss-fade" : undefined,
    onAnimationEnd: (event: React.AnimationEvent) => {
      if (event.target === event.currentTarget) setFades(false);
    },
  };
}
