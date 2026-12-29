import { ViewTransition } from "react";

/**
 * The shared transition wrapper: a screen, or its loading screen, goes inside it.
 *
 * ── In the screen, never in the layout ───────────────────────────────────────────────
 *
 * A layout persists across navigations within its group, so a `ViewTransition` in
 * `(signed-in)/layout.tsx` would never unmount or mount, and its enter and exit would never
 * fire. What is shared here is the mapping, not the position.
 *
 * ── `default="none"` ─────────────────────────────────────────────────────────────────
 *
 * Without it a wrapped screen animates during every transition on the page, not only its own.
 * No navigation attaches a transition type, so the mapping names `default` alone.
 *
 * ── `dormant`: inside the wrapper, taking no part yet — issue #651 ───────────────────
 *
 * A dormant screen renders no `ViewTransition` at all. Mapping it to `"none"` would not be
 * enough: React starts a view transition for any commit that inserts a `ViewTransition`,
 * whatever its classes say, so a screen change that starts none would start one, and the
 * next commit would wait for it to end.
 *
 * The installed React has no `ViewTransition` outside a Next build, where the tests render
 * screens directly, so without one the children render on their own.
 */
const NAV_DIRECTIONS = { default: "none" } as const;

export function NavTransition({
  children,
  dormant = false,
}: {
  readonly children: React.ReactNode;
  readonly dormant?: boolean;
}) {
  if (dormant || ViewTransition === undefined) return children;

  return (
    <ViewTransition enter={NAV_DIRECTIONS} exit={NAV_DIRECTIONS} default="none">
      {children}
    </ViewTransition>
  );
}
