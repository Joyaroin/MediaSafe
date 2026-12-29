import { Instrument_Sans } from "next/font/google";

/**
 * One family, Instrument Sans, for headings and everything else (spec #638, section 4).
 *
 * It loads as a variable font, which covers every weight the app sets (400 to 700, the
 * headings' 650 among them) in one file per subset.
 *
 * `subsets` decides only what is **preloaded**. `next/font` self-hosts every subset the
 * family has, each behind its own `unicode-range`, so a title with "ō" in it fetches the
 * latin-ext file when it renders and is still set in it. Scripts it doesn't have fall
 * through to the system stack `globals.css` puts after this variable.
 *
 * It lives in its own module because two documents need it. `app/global-error.tsx`
 * *replaces* the root layout when it renders, so it inherits nothing from `layout.tsx` —
 * not the styles, not the fonts. Calling the loader a second time there would load a
 * second copy of the family; importing this loads the same one.
 */
const instrumentSans = Instrument_Sans({
  subsets: ["latin"],
  variable: "--font-instrument-sans",
  display: "swap",
});

/** The family's variable, for the `<html>` of each document that sets type. */
export const fontVariables = instrumentSans.variable;
