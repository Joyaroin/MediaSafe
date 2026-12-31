"use client";

import { useCallback, useEffect, useState } from "react";

import { SECONDARY_BUTTON } from "@/app/buttons";
import { keepTimeChoice, onUpNextRestart, rememberedTimeChoice } from "@/app/restoration-memory";
import { ChipButton } from "@/app/(signed-in)/library/chip";
import {
  CHOICE_BOX,
  CHOICE_LABEL,
  CHOICE_QUESTION,
  CHOICE_ROW,
  CHOICE_SCROLLER,
  CHOICE_WORDS,
} from "./loading-choice";
import { useKeptFocus } from "./kept-focus";
import { TonightEmptied } from "./tonight-arrivals";
import { TIME_CHOICE_NAMES, type TimeChoice, type TonightMessage } from "./tonight-pick";

/**
 * The newest choice pressed, which the screen takes up once no mark is held
 * (`tonight-screen.ts`): *Any length* on a fresh load and after *Tonight*'s own tab, and as it
 * was left after a title and Back (`app/restoration.ts`).
 */
export function useTimeChoice(): readonly [TimeChoice, (choice: TimeChoice) => void] {
  const [choice, setChoice] = useState(rememberedTimeChoice);
  useEffect(() => onUpNextRestart(() => setChoice("any")), []);
  const keep = useCallback((next: TimeChoice) => {
    keepTimeChoice(next);
    setChoice(next);
  }, []);
  return [choice, keep];
}

const OPTIONS = (Object.keys(TIME_CHOICE_NAMES) as TimeChoice[]).map((value) => ({
  value,
  label: TIME_CHOICE_NAMES[value],
}));

/**
 * *How long have you got?*, above the pick (spec #722 §4, #771), and from `lg:` beside the
 * heading. The four are the app's chips (`library/chip.tsx`) on one line, which scrolls
 * sideways where they don't fit.
 */
export function TonightTimeChoice({
  value,
  onChange,
}: {
  value: TimeChoice;
  onChange: (choice: TimeChoice) => void;
}) {
  return (
    <div className={CHOICE_BOX}>
      {/* The group is named in these words, so they are not read out twice. */}
      <p aria-hidden="true" className={CHOICE_WORDS}>
        {CHOICE_QUESTION}
      </p>
      <div data-time-choice="" className={CHOICE_SCROLLER}>
        <div role="group" aria-label={CHOICE_QUESTION} className={CHOICE_ROW}>
          {OPTIONS.map((option) => (
            <ChipButton
              key={option.value}
              selected={option.value === value}
              onClick={() => onChange(option.value)}
              layoutId="tonight-time-choice"
            >
              <span data-label={option.label} className={CHOICE_LABEL}>
                {option.label}
              </span>
            </ChipButton>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Spec §4's words. *That's everything for tonight* is for what is put away (#772). */
export const NOTHING_FITS = {
  "nothing-short": {
    title: "Nothing that short is ready",
    words: "Pick a longer time to see what else there is.",
  },
  "no-films": { title: "No films to watch", words: "Films you add show up here once they're out." },
  "films-put-away": { title: "No more films tonight", words: "The rest are put away until tomorrow." },
} satisfies Partial<Record<TonightMessage, { title: string; words: string }>>;

/** What stands in the card's place when nothing fits the choice. */
export function TonightNothingFits({
  message,
  onShowAny,
}: {
  message: keyof typeof NOTHING_FITS;
  onShowAny: () => void;
}) {
  /* A card that went from under the keyboard leaves it on the button. */
  const [box, focus] = useKeptFocus<HTMLElement>((root) => root.querySelector("button"));

  return (
    <TonightEmptied>
      <section
        ref={box}
        {...focus}
        data-nothing-fits=""
        className="mx-gutter rounded-[var(--radius-6)] px-5 py-6 hair-line lg:mx-0 lg:px-8"
      >
        <h2 className="bill-title text-bill-md text-text">{NOTHING_FITS[message].title}</h2>
        <p className="mt-2 text-note text-dim">{NOTHING_FITS[message].words}</p>
        <button type="button" onClick={onShowAny} className={`mt-4 ${SECONDARY_BUTTON}`}>
          Show any length
        </button>
      </section>
    </TonightEmptied>
  );
}
