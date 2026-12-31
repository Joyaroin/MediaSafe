import { createHash } from "node:crypto";

import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import {
  asUserId,
  calendarFeedOwner,
  ensureCalendarFeedToken,
  listCalendarFeed,
  renewCalendarFeedToken,
  type UserId,
} from "@/db/access";
import type { Transaction } from "@/db/client";
import { episode, libraryEntry, title, user, watch } from "@/db/schema";
import { database, inTransaction, setUpTestDatabase } from "./support/database";

/**
 * The calendar feed's reads and its two writes — issues #366 and #777, against a real database.
 *
 * Two properties matter and both fail silently: the feed's membership (a calendar that
 * holds another reader's shows, or quietly drops a premiere, raises no error), and the
 * token (a replaced token that still answers is a URL the reader believes they revoked, and a
 * token replaced unasked is a calendar that stops without a word).
 *
 * A token is the whole credential, so the newer tests compare `mark`s of them: a failure
 * prints no token.
 */

setUpTestDatabase("mediasafe_calendar_feed_test");

function daysFromToday(days: number): string {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

const LAST_WEEK = daysFromToday(-7);
const SOON = daysFromToday(10);

let counter = 0;
const nextNumber = () => ++counter;

async function seedUser(tx: Transaction, name: string): Promise<UserId> {
  const id = `${name}-${nextNumber()}`;
  await tx.insert(user).values({ id, name, email: `${id}@example.test` });
  return asUserId(id);
}

/**
 * A show in `userId`'s library with one aired episode and one dated `SOON`, plus whatever
 * else is asked for. `watched` puts it at *watching*; without it the show is *watchlist*.
 */
async function seedShow(
  tx: Transaction,
  userId: UserId,
  name: string,
  spec: { watched?: boolean; abandoned?: boolean; special?: boolean } = {},
): Promise<void> {
  const number = nextNumber();
  const [row] = await tx
    .insert(title)
    .values({ kind: "show", tmdbId: number, name, releaseYear: 2024, inProduction: true })
    .returning({ id: title.id });

  const [aired] = await tx
    .insert(episode)
    .values({ titleId: row.id, tmdbEpisodeId: number * 10, seasonNo: 1, episodeNo: 1, airDate: LAST_WEEK })
    .returning({ id: episode.id });

  await tx.insert(episode).values({
    titleId: row.id,
    tmdbEpisodeId: number * 10 + 1,
    seasonNo: spec.special ? 0 : 1,
    episodeNo: 2,
    name: `${name} next`,
    airDate: SOON,
  });

  const [entry] = await tx
    .insert(libraryEntry)
    .values({ userId, titleId: row.id, abandonedAt: spec.abandoned ? new Date() : undefined })
    .returning({ id: libraryEntry.id });

  if (spec.watched || spec.abandoned) {
    await tx.insert(watch).values({
      userId,
      libraryEntryId: entry.id,
      titleId: row.id,
      episodeId: aired.id,
      watchedAt: new Date(),
      source: "app",
      sourceKey: `test-${nextNumber()}`,
    });
  }
}

async function seedFilm(
  tx: Transaction,
  userId: UserId,
  name: string,
  releaseDate: string | null,
): Promise<string> {
  const [row] = await tx
    .insert(title)
    .values({ kind: "film", tmdbId: nextNumber(), name, releaseYear: 2026, releaseDate })
    .returning({ id: title.id });
  await tx.insert(libraryEntry).values({ userId, titleId: row.id });
  return row.id;
}

describe("listCalendarFeed", () => {
  it("holds every upcoming episode of a show in the library, started or not", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "feed-shows");
      await seedShow(tx, reader, "Watching", { watched: true });
      await seedShow(tx, reader, "Queued");

      const { episodes } = await listCalendarFeed(reader, tx);

      expect(episodes.map((row) => [row.titleName, row.airDate, row.episodeName])).toEqual([
        ["Queued", SOON, "Queued next"],
        ["Watching", SOON, "Watching next"],
      ]);
    });
  });

  it("leaves out aired episodes, specials, and shows the reader stopped", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "feed-left-out");
      await seedShow(tx, reader, "Stopped", { abandoned: true });
      await seedShow(tx, reader, "Special", { watched: true, special: true });

      expect((await listCalendarFeed(reader, tx)).episodes).toEqual([]);
    });
  });

  it("holds unreleased films and leaves out released and undated ones", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "feed-films");
      const titleId = await seedFilm(tx, reader, "Coming", SOON);
      await seedFilm(tx, reader, "Out already", LAST_WEEK);
      await seedFilm(tx, reader, "Undated", null);

      const { films } = await listCalendarFeed(reader, tx);

      expect(films).toEqual([
        expect.objectContaining({ titleId, titleName: "Coming", releaseDate: SOON }),
      ]);
    });
  });

  it("holds nothing from another reader's library", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "feed-owner");
      const other = await seedUser(tx, "feed-other");
      await seedShow(tx, other, "Theirs", { watched: true });
      await seedFilm(tx, other, "Their film", SOON);

      expect(await listCalendarFeed(reader, tx)).toEqual({ episodes: [], films: [] });
    });
  });
});

describe("the feed token", () => {
  it("answers to its owner, and to nobody before one is made", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "token-owner");
      const other = await seedUser(tx, "token-other");

      const readerToken = await renewCalendarFeedToken(reader, tx);
      const otherToken = await renewCalendarFeedToken(other, tx);

      expect(readerToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(otherToken).not.toBe(readerToken);
      expect(await calendarFeedOwner(readerToken, tx)).toBe(reader);
      expect(await calendarFeedOwner(otherToken, tx)).toBe(other);
      expect(await calendarFeedOwner("b".repeat(43), tx)).toBeNull();
    });
  });

  it("stops answering to the old token once a new link is made", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "token-renew");

      const first = await renewCalendarFeedToken(reader, tx);
      const second = await renewCalendarFeedToken(reader, tx);

      expect(second).not.toBe(first);
      expect(await calendarFeedOwner(first, tx)).toBeNull();
      expect(await calendarFeedOwner(second, tx)).toBe(reader);
    });
  });
});

/** Stands for a token in an assertion, so that a failure prints this and not the token. */
function mark(token: string | null): string | null {
  return token === null ? null : createHash("sha256").update(token).digest("hex").slice(0, 8);
}

async function storedMark(tx: Transaction, userId: UserId): Promise<string | null> {
  const [row] = await tx
    .select({ token: user.calendarFeedToken })
    .from(user)
    .where(eq(user.id, userId));
  return mark(row.token);
}

describe("ensureCalendarFeedToken", () => {
  it("makes a link when there is none, and hands back the one that stands after that", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "ensure-none");

      const made = await ensureCalendarFeedToken(reader, tx);

      expect(/^[A-Za-z0-9_-]{43}$/.test(made)).toBe(true);
      expect(await calendarFeedOwner(made, tx)).toBe(reader);
      expect(await storedMark(tx, reader)).toBe(mark(made));
      expect(mark(await ensureCalendarFeedToken(reader, tx))).toBe(mark(made));
      expect(await storedMark(tx, reader)).toBe(mark(made));
    });
  });

  it("never replaces a link made by Make a new link", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "ensure-renewed");
      await renewCalendarFeedToken(reader, tx);
      const renewed = await renewCalendarFeedToken(reader, tx);

      expect(mark(await ensureCalendarFeedToken(reader, tx))).toBe(mark(renewed));
      expect(await calendarFeedOwner(renewed, tx)).toBe(reader);
    });
  });

  it("touches no other reader's link, whether they have one or not", async () => {
    await inTransaction(async (tx) => {
      const reader = await seedUser(tx, "ensure-reader");
      const linked = await seedUser(tx, "ensure-linked");
      const unlinked = await seedUser(tx, "ensure-unlinked");
      const theirs = await renewCalendarFeedToken(linked, tx);

      const made = await ensureCalendarFeedToken(reader, tx);

      expect(mark(made)).not.toBe(mark(theirs));
      expect(await storedMark(tx, linked)).toBe(mark(theirs));
      expect(await storedMark(tx, unlinked)).toBeNull();
    });
  });

  /**
   * Two connections, and the second is inside the write while the first is uncommitted: the
   * test waits until Postgres says the first is blocking it, so the two cannot have run one
   * after the other.
   */
  it("gives two calls at once, with no link yet, the same link", async () => {
    const db = database();
    const reader = await db.transaction((tx) => seedUser(tx, "ensure-race"));
    const firstWritten = Promise.withResolvers<{ pid: number; token: string }>();
    const commitFirst = Promise.withResolvers<void>();
    const secondStarted = Promise.withResolvers<number>();

    const pidOf = async (tx: Transaction) => {
      const { rows } = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
      return rows[0].pid;
    };
    const first = db.transaction(async (tx) => {
      const pid = await pidOf(tx);
      firstWritten.resolve({ pid, token: await ensureCalendarFeedToken(reader, tx) });
      await commitFirst.promise;
    });
    void first.catch(firstWritten.reject);
    const one = await firstWritten.promise;

    let secondFinished = false;
    const second = db.transaction(async (tx) => {
      secondStarted.resolve(await pidOf(tx));
      return ensureCalendarFeedToken(reader, tx);
    });
    void second.then(() => {
      secondFinished = true;
    }, secondStarted.reject);

    let met = false;
    try {
      const secondPid = await secondStarted.promise;
      await expect
        .poll(
          async () => {
            if (secondFinished) return true;
            const { rows } = await db.execute<{ blocked: boolean }>(
              sql`select ${one.pid} = any(pg_blocking_pids(${secondPid})) as blocked`,
            );
            met = rows[0].blocked;
            return met;
          },
          { timeout: 15_000 },
        )
        .toBe(true);
    } finally {
      commitFirst.resolve();
      await first;
    }

    const two = await second;
    expect(met).toBe(true);
    expect(mark(two)).toBe(mark(one.token));
    expect(await db.transaction((tx) => storedMark(tx, reader))).toBe(mark(one.token));
  }, 30_000);
});
