import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { addUnownedTitleWatchedToLibraryAction } from "@/app/(signed-in)/catalogue/actions";
import {
  markWatchedUpToAction,
  recordWatchAction,
  undoMarkWatchedUpToAction,
} from "@/app/(signed-in)/library/watch-action";
import { markSeenAllAction, undoSeenAllAction } from "@/app/(signed-in)/search/actions";
import { SOURCE_KEY_MAX } from "@/lib/source-key";

/**
 * The shape and length of the key the browser sends are checked by every action that takes
 * one. A refusal answers as a lost write does, and nothing is asked of the database's writes.
 */

vi.mock("server-only", () => ({}));

const m = vi.hoisted(() => ({
  recordWatch: vi.fn(async () => ({ recorded: true })),
  markWatchedUpTo: vi.fn(async () => ({ recorded: 1, coveredEpisodeIds: [] })),
  undoMarkWatchedUpTo: vi.fn(async () => ({ removed: 1, coveredEpisodeIds: [] })),
  markWatchedUndated: vi.fn(async () => ({ recorded: 1 })),
  addTitleToLibraryWatched: vi.fn(async () => ({ added: true, recorded: 1, titleId: "title" })),
  finishMirrorIfPending: vi.fn(async () => ({ mirroredTitleId: null })),
  titleMirror: vi.fn(async () => ({})),
}));
vi.mock("@/db/access", () => ({
  recordWatch: m.recordWatch,
  markWatchedUpTo: m.markWatchedUpTo,
  undoMarkWatchedUpTo: m.undoMarkWatchedUpTo,
  markWatchedUndated: m.markWatchedUndated,
  addTitleToLibraryWatched: m.addTitleToLibraryWatched,
  readEpisodeWatches: async () => [],
  libraryEntryIdForTitle: async () => "entry",
  accountsHoldingTitles: async () => [],
  writeWithTitleState: async (
    userId: string, _entry: string, write: (owner: string, tx: object) => Promise<void>,
  ) => {
    await write(userId, {});
    return { state: "watching", stateReadAt: 1 };
  },
}));
vi.mock("next/server", () => ({ after: () => {} }));
vi.mock("@/lib/session", () => ({ requireUserId: async () => "reader" }));
vi.mock("@/cache/tags", () => ({ invalidateFor: () => {}, invalidateForOtherAccounts: () => {} }));
vi.mock("@/cache/borrowed-facts", () => ({ invalidateBorrowedFactsFor: () => {} }));
vi.mock("@/errors/reference", () => ({ referenceFor: () => "ref-1" }));
vi.mock("@/tmdb/catalogue", () => ({ titleMirror: m.titleMirror }));
vi.mock("@/app/api/cron/nightly-sweep/colour-after-add", () => ({ colourAfterAdd: () => {} }));
vi.mock("@/app/(signed-in)/search/add-title", () => ({
  finishMirrorIfPending: m.finishMirrorIfPending,
}));

const entry = { libraryEntryId: "entry" };
const TAKES_A_KEY: [string, (key: string) => Promise<{ readonly ok: boolean }>, keyof typeof m][] = [
  ["a mark", (sourceKey) => recordWatchAction({ ...entry, episodeId: "e", sourceKey }), "recordWatch"],
  [
    "a bulk mark",
    (sourceKey) => markWatchedUpToAction({ ...entry, upToEpisodeId: "e", sourceKey }),
    "markWatchedUpTo",
  ],
  [
    "a bulk mark's Undo",
    (sourceKey) => undoMarkWatchedUpToAction({ ...entry, upToEpisodeId: "e", sourceKey }),
    "undoMarkWatchedUpTo",
  ],
  ["Seen it all", (sourceKey) => markSeenAllAction("entry", sourceKey), "markWatchedUndated"],
  ["Seen it all's Undo", (sourceKey) => undoSeenAllAction("entry", sourceKey), "undoMarkWatchedUpTo"],
  [
    "Add, watched",
    (sourceKey) => addUnownedTitleWatchedToLibraryAction("show", 1396, sourceKey),
    "addTitleToLibraryWatched",
  ],
];

const REFUSED: [string, unknown][] = [
  ["one character too many", "k".repeat(SOURCE_KEY_MAX + 1)],
  ["an empty one", ""],
  ["an array", [randomUUID()]],
  ["an object", { length: 1 }],
  ["a number", 1],
  ["null", null],
  ["none", undefined],
];

beforeEach(() => vi.clearAllMocks());

describe.each(TAKES_A_KEY)("the key of %s", (_, send, write) => {
  it.each(REFUSED)("refuses %s, and writes nothing", async (_, key) => {
    expect(await send(key as string)).toEqual({ ok: false, reference: "ref-1" });
    for (const reached of Object.values(m)) expect(reached).not.toHaveBeenCalled();
  });

  it.each([
    ["a UUID, as every page sends", randomUUID()],
    ["the shortest", "k"],
    ["the longest", "k".repeat(SOURCE_KEY_MAX)],
  ])("takes %s", async (_, key) => {
    expect(await send(key)).toMatchObject({ ok: true });
    expect(m[write]).toHaveBeenCalledOnce();
    expect(JSON.stringify(m[write].mock.calls[0])).toContain(key);
  });
});
