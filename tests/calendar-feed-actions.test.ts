import { describe, expect, it, vi } from "vitest";

import { calendarFeedLinkAction } from "@/app/(signed-in)/settings/calendar-feed-actions";

/**
 * The answer both buttons on Coming up and *Make a calendar link* get when the write fails
 * (issue #777): a refusal with no link in it, and nothing of the error. The write itself is
 * `tests/calendar-feed-access.test.ts`'s, against a real database.
 */

vi.mock("@/lib/session", () => ({ requireUserId: async () => "reader" }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/db/access", () => ({
  ensureCalendarFeedToken: async () => {
    throw new Error("planted-marker");
  },
  renewCalendarFeedToken: async () => "",
}));

describe("calendarFeedLinkAction", () => {
  it("answers a failed write with no link and none of the error's words", async () => {
    expect(await calendarFeedLinkAction()).toEqual({ ok: false, reference: null });
  });
});
