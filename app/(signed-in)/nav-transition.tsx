import { ViewTransition } from "react";

/**
 * The shared transition wrapper: a screen, its loading screen or its failed screen goes
 * inside it.
 *
 * ── In the screen, never in the layout ───────────────────────────────────────────────
 *
 * A layout persists across navigations within its group, so a `ViewTransition` in
 * `(signed-in)/layout.tsx` would never unmount or mount, and its enter and exit would never
 * fire. What is shared here is the mapping, not the position.
 *
 * ── Named classes, so that the change can be seen — issue #649 ───────────────────────
 *
 * A wrapper whose classes are all `"none"` takes no part: React then hides the root's
 * snapshot too, and the screen change is a cut. `screen-fade` is what puts the leaving and the
 * arriving screen into the transition, where `app/globals.css` fades them.
 *
 * A link's or the router's navigation that slides carries a transition type
 * (`app/screen-change.ts`), which names the slide's class instead. A read that arrives later
 * carries none, so the screen it brings fades in over its loading screen in place. While a
 * poster grows on a phone, neither happens: there is no view transition then
 * (`holdScreensStill`).
 *
 * `default="none"` keeps a screen still through a transition it neither arrives nor leaves
 * in.
 *
 * Outside a Next build the installed React has no `ViewTransition`, and there the children
 * render on their own.
 */
const SCREEN = {
  "slide-forward": "slide-forward",
  "slide-back": "slide-back",
  default: "screen-fade",
} as const;

export function NavTransition({ children }: { readonly children: React.ReactNode }) {
  if (ViewTransition === undefined) return children;

  return (
    <ViewTransition enter={SCREEN} exit={SCREEN} default="none">
      {children}
    </ViewTransition>
  );
}
