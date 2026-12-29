import { expect, type Locator, type Page } from "@playwright/test";
import sharp from "sharp";

/**
 * Stops a view transition's clock, so that a test looks at one chosen instant of it rather
 * than racing it. Nothing here waits on how fast the machine is.
 */

declare global {
  interface Window {
    __frozenTransition?: boolean;
  }
}

/** A selector's text that the arriving screen must hold before its transition is stopped. */
interface Freeze {
  /** How far into each of the transition's animations to stop, in milliseconds. */
  readonly atMs: number;
  /** Stop only the transition whose new DOM holds this text; earlier ones run as they are. */
  readonly arriving?: string;
}

/**
 * Stops the next view transition that matches, as soon as its animations exist. Every other
 * animation on the page is finished, so an entrance of the screen's own can't be taken for
 * the transition's.
 */
export async function freezeTransition(page: Page, { atMs, arriving = "" }: Freeze): Promise<void> {
  await page.evaluate(
    ([ms, text]) => {
      window.__frozenTransition = false;
      const look = (): void => {
        const all = document.getAnimations();
        const ofTransition = all.filter(
          (one) =>
            one instanceof CSSAnimation &&
            ((one.effect as KeyframeEffect).pseudoElement ?? "").startsWith("::view-transition"),
        );
        if (ofTransition.length === 0 || !document.body.textContent?.includes(text)) {
          requestAnimationFrame(look);
          return;
        }
        for (const one of ofTransition) {
          one.pause();
          one.currentTime = ms;
        }
        for (const one of all) {
          const effect = one.effect as KeyframeEffect | null;
          if (effect?.pseudoElement?.startsWith("::view-transition")) continue;
          if (effect?.getComputedTiming().endTime !== Infinity) one.finish();
        }
        window.__frozenTransition = true;
      };
      requestAnimationFrame(look);
    },
    [atMs, arriving] as const,
  );
}

export async function waitForFrozen(page: Page): Promise<void> {
  await page.waitForFunction(() => window.__frozenTransition === true, undefined, {
    timeout: 15_000,
  });
}

/** Lets a stopped transition run to its end. */
export async function releaseTransition(page: Page): Promise<void> {
  await page.evaluate(() => {
    for (const one of document.getAnimations()) {
      const effect = one.effect as KeyframeEffect | null;
      if (effect?.pseudoElement?.startsWith("::view-transition")) one.finish();
    }
  });
}

/**
 * How strongly something is drawn where `target` sits: the largest difference in any channel
 * between a pixel of that box and its top-left corner. Read off a screenshot, because what a
 * view transition shows is not in the live page's styles.
 */
export async function drawnStrength(page: Page, target: Locator): Promise<number> {
  const box = await target.boundingBox();
  expect(box, "the thing to be looked at has no box").not.toBeNull();
  const { data, info } = await sharp(await page.screenshot({ clip: box! }))
    .raw()
    .toBuffer({ resolveWithObject: true });
  let strongest = 0;
  for (let at = 0; at < data.length; at += info.channels) {
    for (let channel = 0; channel < 3; channel += 1) {
      strongest = Math.max(strongest, Math.abs(data[at + channel] - data[channel]));
    }
  }
  return strongest;
}
