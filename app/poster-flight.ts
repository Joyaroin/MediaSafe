import type { DestinationHref } from "./destinations";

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
 * page or its loading screen draws one (`data-title-poster`), flies there over
 * `--dur-travel`, and follows it where it moves, as it does when the page replaces the
 * loading screen. The title's poster is hidden while the copy is in the air
 * (`html[data-poster-growing]`, `globals.css`), so there is one poster, never two.
 *
 * It gives way, with the page's own poster shown, to any click, to back, and to a title
 * page that draws no poster: a read that failed, or a title that isn't there.
 */
export function growPosterIntoTitle(press: TitlePress, libraryEntryId: string): void {
  if (typeof window === "undefined") return;
  grounded?.();

  /* A modified press opens the title somewhere else, or isn't a plain open. */
  if (press.button !== 0 || press.metaKey || press.ctrlKey || press.shiftKey || press.altKey) return;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

  const source = press.currentTarget.querySelector<HTMLElement>(".poster");
  if (source === null) return;
  const box = source.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) return;

  grounded = grow(source, libraryEntryId);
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

/** Ends the growing copy in the air, if there is one. One poster travels at a time. */
let grounded: (() => void) | null = null;

/** A finished row's poster on its way to a tab gives way to a title being opened. */
export function landTabFlights(): void {
  if (typeof document === "undefined") return;
  for (const copy of document.querySelectorAll("body > .poster-flight:not(.poster-grow)")) {
    copy.remove();
  }
}

function grow(source: HTMLElement, libraryEntryId: string): () => void {
  const root = document.documentElement;
  const startPath = window.location.pathname;
  const titlePath = `/titles/${libraryEntryId}`;

  /* `poster-flight` too: it is what gives the copy its place above the page, and what
     anything else that moves a poster looks for on `body`. */
  const copy = source.cloneNode(true) as HTMLElement;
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
  });
  const startRadius = cornerOf(source);
  follow(copy, source);
  document.body.append(copy);

  const shown = source.style.visibility;
  source.style.visibility = "hidden";
  root.dataset.posterGrowing = libraryEntryId;

  let flight: Animation | null = null;
  let from: DOMRect | null = null;
  let aimed = "";
  let onTitle = false;
  let bare = 0;
  let frame = 0;

  const end = (): void => {
    if (grounded !== end) return;
    grounded = null;
    cancelAnimationFrame(frame);
    window.removeEventListener("popstate", end);
    window.removeEventListener("pagehide", end);
    document.removeEventListener("click", end, true);
    /* All in one task, so the copy's last frame is followed by the page's own poster. */
    flight?.cancel();
    copy.remove();
    source.style.visibility = shown;
    delete root.dataset.posterGrowing;
  };

  const aim = (target: HTMLElement): void => {
    const to = target.getBoundingClientRect();
    if (from === null) from = copy.getBoundingClientRect();
    const key = [to.left, to.top, to.width, to.height].map(Math.round).join();
    if (key === aimed) return;
    aimed = key;

    const scaleX = to.width / from.width;
    const frames: Keyframe[] = [
      { transform: "translate(0px, 0px) scale(1, 1)", borderRadius: `${startRadius}px` },
      {
        transform: `translate(${to.left - from.left}px, ${to.top - from.top}px) scale(${scaleX}, ${to.height / from.height})`,
        /* The corner is scaled with the box, so it is set smaller by the same amount. */
        borderRadius: `${cornerOf(target) / scaleX}px`,
      },
    ];
    if (flight === null) {
      const tokens = getComputedStyle(root);
      flight = copy.animate(frames, {
        duration: milliseconds(tokens.getPropertyValue("--dur-travel")),
        easing: tokens.getPropertyValue("--ease-in-out-soft").trim() || "ease-in-out",
        fill: "forwards",
      });
      copy.dataset.flying = "";
    } else {
      (flight.effect as KeyframeEffect).setKeyframes(frames);
    }
  };

  const tick = (): void => {
    const path = window.location.pathname;
    if (path === titlePath) onTitle = true;
    /* Another screen: a tab, the app's own back, or a title left again. */
    else if (onTitle || path !== startPath) return end();

    landTabFlights();

    const target = titlePoster(libraryEntryId);
    if (target !== null) {
      aim(target);
      sharpen(copy, target);
      if (flight?.playState === "finished" && !screenTransitionRunning()) return end();
    } else if (flight !== null) {
      /* The screen that had the poster is gone: an error replaced the loading screen. */
      return end();
    } else if (onTitle) {
      /* A second frame, in case the address changes a frame before the screen does. */
      bare += 1;
      if (bare > 1) return end();
    } else if (source.getClientRects().length > 0) {
      /* No answer yet: stay on the pressed poster, through a scroll or a lift. */
      follow(copy, source);
    } else {
      return end();
    }
    frame = requestAnimationFrame(tick);
  };

  window.addEventListener("popstate", end);
  window.addEventListener("pagehide", end);
  /* The next press, wherever it is. Capture, so it runs before a new flight starts. */
  document.addEventListener("click", end, true);
  frame = requestAnimationFrame(tick);
  return end;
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
 *  copy draws it over its own, so landing changes nothing. */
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
