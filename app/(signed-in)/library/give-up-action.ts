"use server";

import { invalidateFor } from "@/cache/tags";
import { abandonTitle, unabandonTitle, writeWithTitleState, type TitleStateReading } from "@/db/access";
import { referenceFor } from "@/errors/reference";
import { requireUserId } from "@/lib/session";
import type { TitleWriteOutcome } from "./watch-action";

export async function giveUpAction(libraryEntryId: string): Promise<TitleWriteOutcome> {
  const userId = await requireUserId();

  let reading: TitleStateReading;
  try {
    reading = await writeWithTitleState(userId, libraryEntryId, (owner, tx) =>
      abandonTitle(owner, libraryEntryId, tx),
    );
  } catch (error) {
    return { ok: false, reference: referenceFor(error, { surface: "give-up" }) };
  }

  invalidateFor("abandonTitle", userId);
  return { ok: true, ...reading };
}

export async function resumeAction(libraryEntryId: string): Promise<TitleWriteOutcome> {
  const userId = await requireUserId();

  let reading: TitleStateReading;
  try {
    reading = await unabandonTitle(userId, libraryEntryId);
  } catch (error) {
    return { ok: false, reference: referenceFor(error, { surface: "resume" }) };
  }

  invalidateFor("unabandonTitle", userId);
  return { ok: true, ...reading };
}
