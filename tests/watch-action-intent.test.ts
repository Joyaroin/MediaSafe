import { beforeEach, describe, expect, it, vi } from "vitest";

import { recordWatchAction } from "@/app/(signed-in)/library/watch-action";

/**
 * The one thing a mark tells the server beyond what it named already: whether it is a tick
 * or a *Rewatch* (issue #742). A server action takes whatever the browser sends it.
 */

const db = vi.hoisted(() => ({
  recordWatch: vi.fn(async () => ({ recorded: true })),
  readEpisodeWatches: vi.fn(async () => []),
  writeWithTitleState: vi.fn(
    async (userId: string, _entry: string, write: (owner: string, tx: object) => Promise<void>) => {
      await write(userId, {});
      return { state: "watching", stateReadAt: 1 };
    },
  ),
}));
vi.mock("@/db/access", () => db);
vi.mock("@/lib/session", () => ({ requireUserId: async () => "reader" }));
vi.mock("@/cache/tags", () => ({ invalidateFor: () => {} }));
vi.mock("@/errors/reference", () => ({ referenceFor: () => "ref-1" }));

const PRESS = { libraryEntryId: "entry", episodeId: "episode", sourceKey: "key" };

beforeEach(() => vi.clearAllMocks());

describe("recordWatchAction", () => {
  it.each(["true", 1, null, {}])("refuses %j for the tick-or-Rewatch field", async (value) => {
    const outcome = await recordWatchAction({ ...PRESS, onlyIfUnwatched: value as never });

    expect(db.writeWithTitleState).toHaveBeenCalledOnce();
    expect(outcome).toEqual({ ok: false, reference: "ref-1" });
    expect(db.recordWatch).not.toHaveBeenCalled();
  });

  it("takes a request without the field, from a page older than it", async () => {
    await expect(recordWatchAction(PRESS)).resolves.toMatchObject({ ok: true });

    expect(db.recordWatch).toHaveBeenCalledExactlyOnceWith("reader", PRESS, expect.anything());
  });
});
