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

interface Freeze {
  /** How far into each of the transition's animations to stop, in milliseconds. */
  readonly atMs: number;
  /** Stop only the transition whose new screen's heading holds this; earlier ones run. */
  readonly arriving?: string;
}

/**
 * Stops the next view transition that matches, as soon as its animations exist. Every other
 * timed animation on the page is finished, so an entrance of the screen's own can't be taken for
 * the transition's; a loading screen's hold (`route-pending-reveal`) is left as it is, since
 * whether it is held is something a test asks.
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
        const heading = document.querySelector("main h1")?.textContent ?? "";
        if (ofTransition.length === 0 || !heading.includes(text)) {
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
          if (one instanceof CSSAnimation && one.animationName === "route-pending-reveal") continue;
          /* One the scroll drives (the title page's receding hero) is where the scroll has it:
             finished, it would show the page as scrolled past. */
          if (!(one.timeline instanceof DocumentTimeline)) continue;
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

/** What the running transition is animating, as `recordTransitions` writes it. */
export async function runningTransition(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    document.getAnimations().flatMap((one) => {
      const effect = one.effect as KeyframeEffect | null;
      return one instanceof CSSAnimation && effect?.pseudoElement?.startsWith("::view-transition")
        ? [`${one.animationName}:${effect.getComputedTiming().duration}`]
        : [];
    }),
  );
}

/** A duration on the stylesheet's ramp, in milliseconds. */
export async function duration(page: Page, token: string): Promise<number> {
  return page.evaluate((name) => {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return parseFloat(value) * (value.endsWith("ms") ? 1 : 1000);
  }, token);
}

/** Puts a stopped transition's own animations at another instant. */
export async function seekTransition(page: Page, atMs: number): Promise<void> {
  await page.evaluate((ms) => {
    for (const one of document.getAnimations()) {
      const effect = one.effect as KeyframeEffect | null;
      if (one instanceof CSSAnimation && effect?.pseudoElement?.startsWith("::view-transition")) {
        one.currentTime = ms;
      }
    }
  }, atMs);
}

/**
 * Where the screens of a stopped transition are: how far sideways the arriving one and the
 * leaving one are drawn, as a percentage of their own width. Empty where nothing slides.
 */
export async function slideOffsets(
  page: Page,
): Promise<{ readonly arriving: number[]; readonly leaving: number[] }> {
  return page.evaluate(() => {
    const of = (name: string): number[] =>
      document
        .getAnimations()
        // By its start: a leaving screen's animation has two names (`app/globals.css`).
        .filter((one) => one instanceof CSSAnimation && one.animationName.startsWith(name))
        .map((one) => {
          const pseudo = (one.effect as KeyframeEffect).pseudoElement!;
          return parseFloat(getComputedStyle(document.documentElement, pseudo).translate) || 0;
        });
    return { arriving: of("slide-in"), leaving: of("slide-out") };
  });
}

declare global {
  interface Window {
    /** One entry per view transition: its screens' animations, as `name:duration`. */
    __changes?: string[][];
  }
}

/** Records what every view transition of the page's life animated. Call before `goto`. */
export async function recordTransitions(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__changes = [];
    const start = Document.prototype.startViewTransition;
    Document.prototype.startViewTransition = function (...args) {
      const transition = start.apply(this, args);
      transition.ready.then(
        () => {
          window.__changes!.push(
            document.getAnimations().flatMap((one) => {
              const effect = one.effect as KeyframeEffect | null;
              return one instanceof CSSAnimation &&
                effect?.pseudoElement?.startsWith("::view-transition")
                ? [`${one.animationName}:${effect.getComputedTiming().duration}`]
                : [];
            }),
          );
        },
        () => {},
      );
      return transition;
    };
  });
}

/** The transitions recorded since the page loaded. */
export function transitions(page: Page): Promise<string[][]> {
  return page.evaluate(() => window.__changes ?? []);
}

/**
 * Waits until a screen change is wholly over: no loading screen left, and no view transition
 * running, for three frames together. A read that arrives later starts its own transition,
 * after the change's first one has ended. `loading: true` leaves a loading screen standing,
 * for a read the test is still holding.
 */
export async function settled(page: Page, { loading = false } = {}): Promise<void> {
  await page.evaluate(
    (mayLoad) =>
      new Promise<void>((resolve) => {
        let quiet = 0;
        const look = (): void => {
          const busy =
            (!mayLoad && document.querySelector("main .route-pending-hold") !== null) ||
            document
              .getAnimations()
              .some((one) =>
                (one.effect as KeyframeEffect | null)?.pseudoElement?.startsWith(
                  "::view-transition",
                ),
              );
          quiet = busy ? 0 : quiet + 1;
          if (quiet < 3) requestAnimationFrame(look);
          else resolve();
        };
        requestAnimationFrame(look);
      }),
    loading,
  );
}

/** The largest difference in any channel of any pixel between two screenshots of one box. */
export async function furthestPixel(one: Buffer, other: Buffer): Promise<number> {
  const [a, b] = await Promise.all([one, other].map((shot) => sharp(shot).raw().toBuffer()));
  expect(a.length, "the two screenshots are not of one size").toBe(b.length);
  let furthest = 0;
  for (let at = 0; at < a.length; at += 1) furthest = Math.max(furthest, Math.abs(a[at] - b[at]));
  return furthest;
}
