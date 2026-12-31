"use server";

import { headers } from "next/headers";

import { ensureCalendarFeedToken, renewCalendarFeedToken, type UserId } from "@/db/access";
import { referenceFor } from "@/errors/reference";
import { calendarFeedUrl, publicOrigin } from "@/lib/calendar-feed";
import { requireUserId } from "@/lib/session";

export type CalendarFeedOutcome =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reference: string | null };

/**
 * The link that stands, made if there is none — spec #722, section 12. It never replaces
 * one. *Make a calendar link* in Settings and both buttons on Coming up ask here.
 */
export async function calendarFeedLinkAction(): Promise<CalendarFeedOutcome> {
  return linkFrom(ensureCalendarFeedToken);
}

/**
 * Makes a new link in place of the old — issue #366: the token is replaced, so whatever URL
 * came before answers 404. *Make a new link* in Settings, and nothing else.
 */
export async function renewCalendarFeedAction(): Promise<CalendarFeedOutcome> {
  return linkFrom(renewCalendarFeedToken);
}

/**
 * Caught rather than thrown for `delete-account/actions.ts`'s reason: React strips a thrown
 * action error before the browser sees it, and catching is what gets the real exception to
 * Sentry and a reference id onto the toast. It reports; it does not pretend there is a link.
 */
async function linkFrom(
  write: (userId: UserId) => Promise<string>,
): Promise<CalendarFeedOutcome> {
  const userId = await requireUserId();

  try {
    const token = await write(userId);
    const origin = publicOrigin(process.env.BETTER_AUTH_URL, await headers());
    return { ok: true, url: calendarFeedUrl(origin, token) };
  } catch (error) {
    return { ok: false, reference: referenceFor(error, { surface: "settings" }) };
  }
}
