import { ImageResponse } from "next/og";

import { PressMark } from "./press-mark";

/**
 * The apple touch icon — issue #308. iOS reads this file convention's output for the icon
 * a reader gets after "Add to Home Screen"; the web manifest's own `icons` array
 * (`app/manifest.ts`) is a Chrome/Android convention Safari does not honour, so the two
 * are separate files rather than one doing both jobs.
 *
 * **The mark from `app/press-mark.tsx`, with square corners.** iOS rounds a touch icon
 * itself, so this one fills the whole square. `ImageResponse` draws the inline SVG and its
 * hex colours into the PNG, so no image file is committed.
 */

/** 180×180 is the size Apple's own guidance gives for a non-Retina-agnostic touch icon
 *  and the size Next's docs use for the equivalent example. */
export const size = { width: 180, height: 180 };
export const contentType = "image/png";

export default function AppleIcon() {
  return new ImageResponse(<PressMark size={size.width} corner={0} />, { ...size });
}
