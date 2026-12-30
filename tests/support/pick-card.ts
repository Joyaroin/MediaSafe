/**
 * Where the pick's words can reach on the card from `lg:`, where the shade no longer follows
 * the words (spec #722 §3). `tests/contrast.test.ts` computes the shade at these points, and
 * `tests/e2e/tonight-card.spec.ts` holds the drawn card inside them.
 *
 * Each is the most a line's top stands above the card's foot, in px, at the browser's default
 * font size, keyed by the lines the name takes. `labelRight` is how far right the short label
 * reaches from the card's left edge; every other line can run the words' whole width.
 */
export const PICK_REACH = {
  labelRight: 200,
  label: { 1: 285, 2: 350 },
  name: { 1: 256, 2: 320 },
  episode: { 1: 182, 2: 182 },
  facts: { 1: 150, 2: 150 },
} as const;
