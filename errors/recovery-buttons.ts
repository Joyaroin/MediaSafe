import {
  ERROR_BUTTON,
  ERROR_BUTTON_COMPACT,
  PRIMARY_BUTTON,
  PRIMARY_BUTTON_COMPACT,
  SECONDARY_BUTTON,
  SECONDARY_BUTTON_COMPACT,
} from "@/app/buttons";

export { DISABLED_DIM, IN_FLIGHT, NOT_YET_ARMED } from "@/app/button-states";

/**
 * The recovery controls — *Try again*, *Open your library*, *Back* — and every other
 * control that borrowed these names.
 *
 * Until issue #357 the ghost pair was an accent outline, and it was the app's one button:
 * Remove, Cancel, Undo, Back and Add to list all wore it, so nothing told the eye which one
 * mattered. The names stay, because call sites use them, but they are `app/buttons.ts`'s now:
 *
 * - **`GHOST_RECOVERY`** is a **secondary** button — neutral, reachable, never loud.
 * - **`SOLID_RECOVERY`** is the **primary** button — the one main action on a surface, the
 *   only one here that wears the accent.
 * - **`ERROR_RECOVERY`** is the **error** button — solid `text`, an error's own *Try again*.
 *
 * Each has a compact measure for rows and toolbars.
 */
export const GHOST_RECOVERY = SECONDARY_BUTTON;

export const GHOST_RECOVERY_COMPACT = SECONDARY_BUTTON_COMPACT;

export const SOLID_RECOVERY = PRIMARY_BUTTON;

export const SOLID_RECOVERY_COMPACT = PRIMARY_BUTTON_COMPACT;

export const ERROR_RECOVERY = ERROR_BUTTON;

export const ERROR_RECOVERY_COMPACT = ERROR_BUTTON_COMPACT;
