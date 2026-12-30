"use client";

import { useState, type ReactNode } from "react";

import { fadesInAfterToss, fadeStarted } from "./card-toss";
import { useKeptFocus } from "./kept-focus";
import { UpNextHeading } from "./up-next-heading";

/**
 * The screen's heading, and what stands where the pick's card was when there is no pick
 * (#648). The heading stays put whatever the card does.
 */

/** The screen heading and the date, which takes the focus of an emptied screen. */
export function TonightHeading({ date }: { date: string }) {
  const [heading, focus] = useKeptFocus<HTMLDivElement>((root) => root.querySelector("h1"));

  return (
    <div ref={heading} {...focus}>
      <UpNextHeading date={date} />
    </div>
  );
}

/** No card: a keyboard that was on the one that went is put on the heading. */
export function TonightNoPick() {
  const [here] = useKeptFocus<HTMLSpanElement>(() => document.querySelector("main h1"));

  return <span ref={here} />;
}

/** The empty screen's sentence, which fades in after a tossed card has gone, and simply
 *  shows otherwise, as it does once that fade has started without it. */
export function TonightEmptied({ children }: { children: ReactNode }) {
  const [fades, setFades] = useState(fadesInAfterToss);

  return (
    <div
      className={fades ? "toss-fade" : undefined}
      /* Sent when the fade's delay, the toss's own time, is up. */
      onAnimationStart={(event) => {
        if (event.target === event.currentTarget) fadeStarted();
      }}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setFades(false);
      }}
    >
      {children}
    </div>
  );
}
