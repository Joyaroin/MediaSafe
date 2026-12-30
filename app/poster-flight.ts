import { HERO_POSTER_WIDTH } from "./(signed-in)/library/hero-poster-measure";
import type { DestinationHref } from "./destinations";
import { initialsSize } from "./poster";
import { holdScreensStill } from "./screen-change";

/**
 * A row's poster travelling to the tab it now belongs to — Charcoal, issue #407 (handoff
 * §11.2, *Leaves the list*).
 *
 * When a row leaves Tonight because the reader finished it, a copy of its poster flies from
 * where the row was to that destination's icon — in the phone's tab bar, or the desktop's
 * sidebar, whichever is on screen — shrinking and fading as it lands, and the icon nods.
 * It says where the title went, which is the one thing a row simply disappearing cannot.
 *
 * Plain DOM rather than React: the copy has to outlive the row it came from (the row is
 * leaving, which is the whole point) and sit above every layout, and nothing in it is
 * state. The times are `globals.css`'s — `poster-flight` on `--dur-travel`, `tab-nod` on
 * `--dur-pop` — so nothing here types a duration.
 *
 * Under reduced motion nothing flies and nothing nods: the row disappears, which is the
 * still version the handoff lists.
 */
export function flyPosterToTab(poster: Element, destination: DestinationHref): void {
  if (typeof window === "undefined") return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const icon = visibleNavIcon(destination);
  if (icon === null) return;

  const from = poster.getBoundingClientRect();
  if (from.width === 0 || from.height === 0) return;
  const to = icon.getBoundingClientRect();

  const copy = poster.cloneNode(true) as HTMLElement;
  copy.setAttribute("aria-hidden", "true");
  copy.classList.add("poster-flight");
  Object.assign(copy.style, {
    position: "fixed",
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
    viewTransitionName: "none",
  });
  document.body.append(copy);

  /* Land the copy's centre on the icon's, at roughly the icon's own height. */
  const scale = Math.min(1, to.height / from.height);
  const dx = to.left + to.width / 2 - (from.left + (from.width * scale) / 2);
  const dy = to.top + to.height / 2 - (from.top + (from.height * scale) / 2);

  let landed = false;
  const land = () => {
    if (landed) return;
    landed = true;
    copy.remove();
    nod(icon);
  };
  copy.addEventListener("transitionend", (event) => {
    if (event.propertyName === "transform") land();
  });
  copy.addEventListener("transitioncancel", land);

  /* Read once so the start position is committed before the end one is set. */
  copy.getBoundingClientRect();
  requestAnimationFrame(() => {
    copy.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    copy.style.opacity = "0";
  });
}

/**
 * A pressed poster growing into the poster on its title page — issue #647, a trial.
 *
 * A copy, as above, and not a view transition: the title's loading screen commits first, so
 * the two posters never pair (#370). The copy sits on the pressed poster until the title
 * page or its loading screen draws one (`data-title-poster`), and flies there over
 * `--dur-travel`. If that poster moves meanwhile, the copy carries on from where it is
 * drawn. The title's poster is hidden while the copy is in the air
 * (`html[data-poster-growing]`, `globals.css`), so there is one poster, never two. With no
 * artwork, the copy's initials change size on the way, to the title page's.
 *
 * On a phone the flight is the only movement (issue #699): the screens under it change with
 * no view transition, and the copy moves by `transform` and `opacity` alone, which the
 * graphics chip can carry. Its corner is set beside the flight, frame by frame.
 *
 * It gives way, with the page's own poster shown, to any click, to back, and to a screen
 * that draws neither the pressed poster nor the title's: a failed read, or anywhere else.
 */
export function growPosterIntoTitle(press: TitlePress, libraryEntryId: string): void {
  if (typeof window === "undefined") return;

  /* A modified press opens the title somewhere else, or isn't a plain open. */
  if (press.button !== 0 || press.metaKey || press.ctrlKey || press.shiftKey || press.altKey) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const source = press.currentTarget.querySelector<HTMLElement>(".poster");
  if (source === null) return;
  const box = source.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return;

  grow(source, libraryEntryId);
}

/** What `growPosterIntoTitle` reads of the click. */
export interface TitlePress {
  readonly currentTarget: Element;
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/** A finished row's poster on its way to a tab gives way to a title being opened. */
export function landTabFlights(): void {
  if (typeof document === "undefined") return;
  for (const copy of document.querySelectorAll("body > .poster-flight:not(.poster-grow)")) {
    copy.remove();
  }
}

function grow(source: HTMLElement, libraryEntryId: string): void {
  const root = document.documentElement;

  /* `poster-flight` too: it gives the copy its place above the page. */
  const copy = source.cloneNode(true) as HTMLElement;
  const corner = cornerOf(source);
  copy.setAttribute("aria-hidden", "true");
  copy.classList.add("poster-flight", "poster-grow");
  for (const image of copy.querySelectorAll("img")) {
    image.loading = "eager";
    /* A clone decoding on its own time would be a frame with no picture. */
    image.decoding = "sync";
  }
  Object.assign(copy.style, {
    position: "fixed",
    margin: "0",
    transition: "none",
    transformOrigin: "top left",
    borderRadius: `${corner}px`,
  });
  follow(copy, source);
  document.body.append(copy);

  const initials = copy.querySelector<HTMLElement>("[data-initials]");

  const shown = source.style.visibility;
  source.style.visibility = "hidden";
  root.dataset.posterGrowing = libraryEntryId;
  /* Not `null` on a phone. */
  const release = holdScreensStill();

  let flight: Animation | null = null;
  let from: DOMRect | null = null;
  /* On a phone, sets the copy's corner for how far the flight has got. */
  let round: (() => void) | null = null;
  let aimed = "";
  let frame = 0;

  const end = (): void => {
    cancelAnimationFrame(frame);
    window.removeEventListener("popstate", end);
    window.removeEventListener("pagehide", end);
    document.removeEventListener("click", end, true);
    /* All in one task, so the copy's last frame is followed by the page's own poster. */
    flight?.cancel();
    copy.remove();
    source.style.visibility = shown;
    delete root.dataset.posterGrowing;
    release?.();
  };

  const aim = (target: HTMLElement): void => {
    const to = target.getBoundingClientRect();
    const key = [to.left, to.top, to.width, to.height].map(Math.round).join();
    if (key === aimed) return;
    aimed = key;

    /* The box the copy is laid out in, which its transforms start from. */
    const laid = (from ??= copy.getBoundingClientRect());
    const over = (box: DOMRect): string =>
      `translate(${box.left - laid.left}px, ${box.top - laid.top}px) scale(${box.width / laid.width}, ${box.height / laid.height})`;
    const scaleX = to.width / laid.width;
    const now = copy.getBoundingClientRect();

    /* From where the copy is drawn now: on the pressed poster, or part of the way, if the
       title's poster has moved. Library draws a dropped title's at half opacity. */
    const drawn: Keyframe = {
      transform: over(now),
      opacity: getComputedStyle(copy).opacity,
    };
    const landing: Keyframe = {
      transform: over(to),
      opacity: getComputedStyle(target).opacity,
    };
    /* The corner is scaled with the box, so it is set smaller by the same amount. */
    if (release === null) {
      drawn.borderRadius = `${cornerOf(copy)}px`;
      landing.borderRadius = `${cornerOf(target) / scaleX}px`;
    } else {
      /* Animating it would keep the flight off the graphics chip. */
      const stop = cornerOf(target);
      round = () => {
        const scale = copy.getBoundingClientRect().width / laid.width;
        copy.style.borderRadius = `${(corner + (stop - corner) * progressOf(flight!)) / scale}px`;
      };
    }

    if (flight !== null) {
      /* The same flight, on the same clock, with what is left of it aimed anew. A new one for
         each move would never get past its first frame while the page scrolls. */
      (flight.effect as KeyframeEffect).setKeyframes([
        { ...drawn, offset: 0 },
        { ...drawn, offset: progressOf(flight) },
        { ...landing, offset: 1 },
      ]);
      return;
    }

    const tokens = getComputedStyle(root);
    const timing: KeyframeAnimationOptions = {
      duration: milliseconds(tokens.getPropertyValue("--dur-travel")),
      easing: tokens.getPropertyValue("--ease-in-out-soft").trim() || "ease-in-out",
      fill: "forwards",
    };
    flight = copy.animate([drawn, landing], timing);
    /* Started by hand: Chromium holds a new animation at 0 while its keyframes change on
       every frame. */
    flight.startTime = document.timeline.currentTime;
    copy.dataset.flying = "";

    /* The initials end at the title page's size: set at that size now, and grown to it by a
       scale. Like the corner it is divided by the box's scale, and so is the padding, so
       letters that wrap do so as the page's do. It is worked out rather than read off the
       target, because the loading screen's tile draws no initials. */
    if (initials === null) return;
    const style = getComputedStyle(initials);
    const size = Number.parseFloat(style.fontSize);
    const padding = Number.parseFloat(style.paddingLeft);
    const final = initialsSize(HERO_POSTER_WIDTH) / scaleX;
    initials.style.fontSize = `${final}px`;
    initials.style.paddingInline = `${padding / scaleX}px`;
    initials.animate(
      [{ transform: `scale(${size / final})` }, { transform: "scale(1)" }],
      timing,
    ).startTime = flight.startTime;
  };

  const tick = (): void => {
    landTabFlights();

    const target = titlePoster(libraryEntryId);
    if (target !== null) {
      aim(target);
      round?.();
      sharpen(copy, target);
      if (flight?.playState === "finished" && !screenTransitionRunning()) return end();
    } else if (flight === null && source.getClientRects().length > 0) {
      /* No answer yet: stay on the pressed poster, through a scroll or a lift. */
      follow(copy, source);
    } else {
      /* Neither poster is on screen: an error, or somewhere else altogether. */
      return end();
    }
    frame = requestAnimationFrame(tick);
  };

  window.addEventListener("popstate", end);
  /* A page the router had to load whole may be kept, and shown again by back. */
  window.addEventListener("pagehide", end);
  /* The next press, wherever it is: one poster travels at a time. Capture, so this flight
     is over before that press starts another. */
  document.addEventListener("click", end, true);
  frame = requestAnimationFrame(tick);
}

/** Puts the copy where the pressed poster is drawn now. */
function follow(copy: HTMLElement, source: HTMLElement): void {
  const box = source.getBoundingClientRect();
  Object.assign(copy.style, {
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
}

/** The poster the title page or its loading screen draws for this entry, if it is on screen. */
function titlePoster(libraryEntryId: string): HTMLElement | null {
  for (const poster of document.querySelectorAll<HTMLElement>(
    `[data-title-poster="${CSS.escape(libraryEntryId)}"] .poster`,
  )) {
    if (poster.getClientRects().length > 0) return poster;
  }
  return null;
}

/** The pressed poster's file may be a thumbnail: once the title's larger one has arrived, the
 *  copy draws it over its own, so the picture does not sharpen at the landing. */
function sharpen(copy: HTMLElement, target: HTMLElement): void {
  if (copy.querySelector("img[data-sharp]") !== null) return;
  const larger = target.querySelector("img");
  if (larger === null || !larger.complete || larger.naturalWidth === 0) return;
  const own = copy.querySelector("img");
  if (own === null) return;

  const sharp = larger.cloneNode(true) as HTMLImageElement;
  sharp.dataset.sharp = "";
  sharp.decoding = "sync";
  sharp.style.position = "absolute";
  sharp.style.inset = "0";
  own.after(sharp);
}

/** A screen's own fade, which removing the copy would cut short. */
function screenTransitionRunning(): boolean {
  return document.getAnimations().some((animation) => {
    const effect = animation.effect;
    return (
      effect instanceof KeyframeEffect &&
      (effect.pseudoElement?.startsWith("::view-transition") ?? false) &&
      animation.playState !== "finished"
    );
  });
}

/** How far along its way a flight is, from 0 to 1, with its easing. */
function progressOf(flight: Animation): number {
  return flight.effect!.getComputedTiming().progress ?? 1;
}

function cornerOf(element: Element): number {
  return Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
}

/** A duration token in milliseconds: the built stylesheet may write `420ms` as `.42s`. */
function milliseconds(token: string): number {
  const value = token.trim();
  const amount = Number.parseFloat(value) || 0;
  return value.endsWith("ms") ? amount : amount * 1000;
}

/** The icon's nod — scale only, on the icon's own wrapper (`data-nav-icon`). */
function nod(icon: HTMLElement): void {
  icon.classList.remove("tab-nod");
  /* Restart the keyframe if a second title lands while the first nod is still playing. */
  void icon.offsetWidth;
  icon.classList.add("tab-nod");
  icon.addEventListener("animationend", () => icon.classList.remove("tab-nod"), { once: true });
}

/** The destination's icon in whichever navigation is drawn — the other is `display: none`. */
function visibleNavIcon(destination: DestinationHref): HTMLElement | null {
  for (const icon of document.querySelectorAll<HTMLElement>(
    `[data-nav-icon="${destination}"]`,
  )) {
    if (icon.getClientRects().length > 0) return icon;
  }
  return null;
}
