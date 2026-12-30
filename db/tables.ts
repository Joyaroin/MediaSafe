import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";

import { user } from "@/auth-schema";

/**
 * MediaSafe's tables. **Six of them, whole, in one migration**;
 * `title_reconciliation` at the foot of this file is a seventh, added later by
 * amendment 6 (issue #116) and carrying its own reasoning for why it is not one of the six.
 *
 * The ADR's `Schema` section is normative — "the source of truth is the Drizzle schema,
 * and these are the migrations it must generate" — so this file is that SQL, spelled in
 * Drizzle. Read the ADR for why; this file only says what.
 *
 * `list` and `list_membership` were built in step 2 while lists were still out of scope —
 * an empty table costs nothing and one migration is cheaper than two. That bet paid: #133
 * brought custom lists into scope and the tables were already there, with
 * zero rows to migrate when membership repointed at `title` (amendment 7, #143).
 *
 * ── The two splits that shape everything below ───────────────────────────────────────
 *
 * **Borrowed is global; owned is not.** `title` and `episode` are one row per TMDB id,
 * shared by every account, with no `user_id` at all — a Title is "a film or a show as it
 * exists in the world", which is not a per-user fact. So `ON DELETE CASCADE`
 * to `user.id` applies to the owned four only, and deleting an account never empties the
 * database.
 *
 * **Ownership is a column, held true by the database.** Every owned row carries
 * `user_id`, and `watch` carries `title_id` besides. Both are denormalised, deliberately,
 * and neither can drift: a composite foreign key makes the disagreeing row unsatisfiable
 * rather than reviewable.
 */

/**
 * A film or a show as it exists in the world. Every column here is borrowed from TMDB and
 * replaceable by a refresh; MediaSafe owns none of it.
 */
export const title = pgTable(
  "title",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(),
    tmdbId: integer("tmdb_id").notNull(),
    /**
     * The one handle on this title that survives TMDB forgetting its own id.
     *
     * `imdb:tt0944947` or `tvdb:121361` — IMDb where TMDB has one, TVDB otherwise, and
     * the source is written into the value because the only thing that will ever read
     * this column has to hand it back to TMDB's `/find/{id}?external_source=` and cannot
     * guess which source it is. One column and one fact, not two columns; the `CHECK`
     * below is what keeps the two spellings from becoming three.
     *
     * **Nullable on purpose, and null on every row today.** TMDB publishes no successor
     * id — a deleted or merged title answers 404 with error code 6 and nothing else — so
     * a title that vanishes upstream can only be re-found by something that is not its
     * TMDB id. The nightly sweep fills this in as it refreshes each title, which is why
     * there is no backfill migration: the sweep is the mechanism, and a second writer
     * would be a second definition of what a mirrored title contains.
     *
     * Nothing reads it yet. It lands early because a title that vanishes before its
     * first refresh has nothing to be re-found by, and that window closes only by
     * starting it.
     */
    externalId: text("external_id"),
    name: text("name").notNull(),
    releaseYear: smallint("release_year"),
    /**
     * The whole date behind `release_year` — a film's release, a show's first air.
     *
     * **Amendment 10, and it supersedes nothing**: `release_year` above stays, still
     * derived from the same TMDB field by the same function, and still what the library
     * grid prints. This column is here because Upcoming is a *list* render that has to
     * order titles by when they arrive, and a year cannot order anything within itself.
     *
     * Nullable, and null is ordinary: TMDB dates neither an announced film nor a show it
     * has no first air date for, and `tmdb/mirror.ts` reads its `""` as absent.
     */
    releaseDate: date("release_date"),
    posterPath: text("poster_path"),
    /**
     * TMDB's wide picture, stored as `poster_path` is: a CDN path, no address and no size,
     * replaced by every refresh, `NULL` included (issue #712).
     */
    backdropPath: text("backdrop_path"),
    /** Shows only; NULL for films. `caught up` versus `finished` turns on this column. */
    inProduction: boolean("in_production"),
    /** Films only. */
    runtimeMins: smallint("runtime_mins"),
    metadataRefreshedAt: timestamp("metadata_refreshed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    /**
     * When this title's episodes were last mirrored **whole** — and NULL while they have
     * not been.
     *
     * **Pending is a fact the database holds, not one each surface infers.** Adding a show
     * writes this row from the series alone and answers the press; the seasons follow
     * after the response, and stamp this column when they land. Inferring *still arriving*
     * from "this title has no episode rows" was rejected outright: it makes a show whose
     * mirror is on its way and a show that genuinely has no episodes the same state, and
     * only one of those is worth telling a reader about.
     *
     * A **film** carries a timestamp from the moment it is added. It has nothing to wait
     * for, so it is never pending — the add stamps it on the way in rather than leaving a
     * column that would have to be read as *does not apply*.
     *
     * **`DEFAULT now()`, and the default is the point.** It is what stamped every row that
     * existed before the column did, without a backfill script (amendment 5's mechanism,
     * amendment 10's precedent), and it is what a row written by anything that has not
     * heard of pending — a fixture, a future writer — gets: complete. The one path that
     * means it writes `NULL` explicitly, which is `db/access.ts`'s `mirrorTitle` taking
     * `"pending"`, and that is the only way a NULL is ever created.
     */
    episodesMirroredAt: timestamp("episodes_mirrored_at", {
      withTimezone: true,
    }).defaultNow(),
    /**
     * The poster's dominant colour, as `#rrggbb` sRGB — issue #361. The title page hero,
     * the featured Up next card and a lifted poster's shadow take its hue
     * (`app/poster-tint.ts`; it is never painted as stored).
     *
     * **Derived, not borrowed.** TMDB does not publish it: it is extracted from the
     * poster image itself, with `sharp`, by `app/api/cron/nightly-sweep/fill-poster-colours.ts`
     * — after an add, and on every sweep for any title with a poster and no colour. That
     * is also the backfill, so there is no second writer. `mirrorTitle` writes `NULL`
     * here whenever the poster path changes, which is what makes a refreshed poster get
     * a fresh colour.
     *
     * NULL is ordinary: no poster, or not extracted yet. Either way the surface draws
     * no tint, never a guessed one.
     */
    posterColour: text("poster_colour"),
  },
  (t) => [
    check("title_kind_check", sql`${t.kind} in ('film','show')`),
    // `#rrggbb`, lower-case — the one spelling `app/poster-tint.ts` parses.
    check("title_poster_colour_check", sql`${t.posterColour} ~ '^#[0-9a-f]{6}$'`),
    /**
     * An external id MediaSafe cannot hand back to TMDB is not evidence, it is a string.
     * `tmdb/mirror.ts` already declines to mirror anything that does not match, and its
     * `ExternalId` union is the same rule in the type system; this is that rule held by
     * the database, on a row every account reads. The pairing is `title.kind`'s exactly —
     * a union in the mapping, a `CHECK` here — and `tests/schema-and-derived-state.test.ts`
     * asserts the two halves still agree.
     */
    check(
      "title_external_id_check",
      sql`${t.externalId} ~ '^(imdb:tt[0-9]+|tvdb:[0-9]+)$'`,
    ),
    // TMDB numbers films and shows separately, so the id alone is not unique.
    unique("title_kind_tmdb_id_key").on(t.kind, t.tmdbId),
    // The nightly metadata sweep reads oldest-first.
    index("title_metadata_refreshed_at_idx").on(t.metadataRefreshedAt),
    // Pending titles are read by `IS NULL` — the sweep asks for them first, and Up next
    // asks which of a reader's titles are still arriving (issue #271).
    index("title_episodes_mirrored_at_idx").on(t.episodesMirroredAt),
  ],
);

/**
 * One instalment of a show.
 *
 * **The row is keyed by `tmdb_episode_id`; `season_no` and `episode_no` are borrowed
 * attributes, not identity.** When TMDB renumbers a season or inserts a special, the
 * numbers update and every existing watch still points at the episode it always meant.
 * Keying a watch by `(show, season_no, episode_no)` instead would silently repoint
 * history — which is why `watch` references this table's `id`.
 *
 * Season 0 is TMDB's specials: mirrored and markable, and excluded from every derived
 * state (`db/views.ts`).
 */
export const episode = pgTable(
  "episode",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    titleId: uuid("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    tmdbEpisodeId: integer("tmdb_episode_id").notNull().unique(),
    /** 0 = specials. */
    seasonNo: smallint("season_no").notNull(),
    episodeNo: smallint("episode_no").notNull(),
    name: text("name"),
    /** NULL where TMDB has not dated it. Never counts as released. */
    airDate: date("air_date"),
    runtimeMins: smallint("runtime_mins"),
    /**
     * This episode's own image, as a TMDB CDN path — `poster_path`'s shape exactly, and
     * like it no blob is stored and no size is chosen here.
     *
     * **Amendment 10 moved it across the line.** It was an *additional image* and
     * so fetched live; the rail of next episodes renders many at once, which made that
     * one catalogue request per card. It arrives in the season response the mirror
     * already fetches, so it costs nothing to store.
     *
     * NULL is ordinary rather than exceptional — unaired episodes and most specials have
     * no still — and the reader renders a placeholder for it.
     */
    stillPath: text("still_path"),
  },
  (t) => [
    unique("episode_title_id_season_no_episode_no_key").on(
      t.titleId,
      t.seasonNo,
      t.episodeNo,
    ),
    // Not redundant with the primary key: it is the foreign-key target that ties a
    // watch's episode to the watch's title.
    unique("episode_id_title_id_key").on(t.id, t.titleId),
  ],
);

/**
 * Your relationship with one title — the fact that it is yours, plus everything MediaSafe
 * owns about it and nothing it borrowed.
 *
 * `abandoned_at` is the one exception to "no state is ever stored", because abandonment
 * is the one thing watches cannot express. It is set by hand, cleared by the application
 * write path in the same transaction as a watch insert, and set — never cleared, never
 * updated — by import on entry creation only.
 */
export const libraryEntry = pgTable(
  "library_entry",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    titleId: uuid("title_id")
      .notNull()
      .references(() => title.id),
    /** A whole number 1-10. One per title, never one per watch. */
    rating: smallint("rating"),
    abandonedAt: timestamp("abandoned_at", { withTimezone: true }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("library_entry_rating_check", sql`${t.rating} between 1 and 10`),
    unique("library_entry_user_id_title_id_key").on(t.userId, t.titleId),
    // Was the foreign-key target for `list_membership`, which repointed at `title` in
    // #143. Nothing references it now. Left standing deliberately: #150 scopes its drop
    // to `list_membership`'s own column and constraints, and this one is on another
    // table, so retiring it is a decision somebody still has to take.
    unique("library_entry_id_user_id_key").on(t.id, t.userId),
    // Foreign-key target for `watch`.
    unique("library_entry_id_user_id_title_id_key").on(t.id, t.userId, t.titleId),
    index("library_entry_user_id_idx").on(t.userId),
  ],
);

/**
 * That you watched one episode, or one film, once. The only thing MediaSafe stores about
 * watching: progress, the five states, rewatches, streaks and stats are all read out of
 * this table and never kept beside it.
 *
 * **Identity comes from where the fact came from**, not from what it says:
 * `UNIQUE (user_id, source, source_key)`. A retried click reuses its UUID and is a no-op;
 * a genuine rewatch mints a new one; an import key is derived from the file, so
 * re-running it is inert. No rule built from `(user, episode, date)` can do all three.
 *
 * `user_id` and `title_id` are both denormalised, and each buys a structural guarantee:
 * `user_id` makes a watch attributed to the wrong account impossible, `title_id` makes a
 * watch of an episode belonging to a different title impossible. Neither can drift from
 * the row it duplicates, because the composite foreign keys below reject the disagreement
 * rather than storing it.
 */
export const watch = pgTable(
  "watch",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id").notNull(),
    libraryEntryId: uuid("library_entry_id").notNull(),
    titleId: uuid("title_id").notNull(),
    /** NULL for films. */
    episodeId: uuid("episode_id"),
    /** NULL = an undated watch: it happened, you do not know when. */
    watchedAt: timestamp("watched_at", { withTimezone: true }),
    /** Where the fact came from — 'app', or an import's own name. */
    source: text("source").notNull(),
    sourceKey: text("source_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /**
     * Three columns, one key. This is what makes `user_id` and `title_id` guarantees
     * rather than copies, and it is what cascades a watch when its entry is removed —
     * transitively cascading it when the account is deleted, because `library_entry`
     * cascades to `user`.
     */
    foreignKey({
      columns: [t.libraryEntryId, t.userId, t.titleId],
      foreignColumns: [libraryEntry.id, libraryEntry.userId, libraryEntry.titleId],
      name: "watch_library_entry_id_user_id_title_id_fk",
    }).onDelete("cascade"),
    /**
     * **`NO ACTION`, deliberately.** TMDB removing an episode somebody has watched must
     * make the refresh *fail* rather than delete history. A cascade here would make data
     * loss the quiet outcome of an upstream edit.
     *
     * `episode_id` is nullable and this is a MATCH SIMPLE key, so a film's watch — no
     * episode — is unconstrained by it, which is why `kind` on the watch was rejected as
     * redundant: a film watch carrying an episode is already unsatisfiable.
     */
    foreignKey({
      columns: [t.episodeId, t.titleId],
      foreignColumns: [episode.id, episode.titleId],
      name: "watch_episode_id_title_id_fk",
    }),
    unique("watch_user_id_source_source_key_key").on(t.userId, t.source, t.sourceKey),
    index("watch_library_entry_id_idx").on(t.libraryEntryId),
    index("watch_episode_id_idx").on(t.episodeId),
    // Streak and year in review, both of which ignore undated watches entirely. Neither
    // ships today: #227 built the streak, #249 retired it with `/stats`, and both are back
    // under *Specced, but later*. The index stays — it is the same cheap bet
    // build step 1 placed, and dropping it would be a migration spent on the assumption
    // that no dated figure ever returns.
    index("watch_user_id_watched_at_idx")
      .on(t.userId, t.watchedAt)
      .where(sql`${t.watchedAt} is not null`),
  ],
);

/** A named group of titles you curate by hand. */
export const list = pgTable(
  "list",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("list_user_id_name_key").on(t.userId, t.name),
    // Foreign-key target for `list_membership`.
    unique("list_id_user_id_key").on(t.id, t.userId),
  ],
);

/**
 * That one **title** belongs to one list, at one position.
 *
 * **Not a library entry** — repointed by amendment 7 (issue #143). A list may
 * hold anything in the catalogue, so membership cannot be gated on owning the title, and
 * a title leaving your library does not edit a grouping you ordered by hand.
 *
 * That moves ownership rather than dropping it. It is enforced twice, and both keys are
 * doing separate work: `(list_id, user_id)` makes a row whose owner disagrees with its
 * list's owner unsatisfiable, and the direct key to `user.id` is what cascades the row
 * away with the account. Neither goes through `library_entry` any more.
 *
 * `position` exists because a list is a ranking — "best things I watched in 2025".
 * `UNIQUE (list_id, position)` must therefore be **`DEFERRABLE INITIALLY DEFERRED`**, so
 * a whole reorder commits as one transaction instead of colliding with itself halfway
 * through — now load-bearing rather than anticipatory, because reordering is being built.
 *
 * **Drizzle cannot express that, and drizzle-kit did not emit it** — verified by reading
 * the generated SQL before committing it. The clause is hand-written into
 * `drizzle/0001_mediasafe_tables_and_views.sql`, which carries the note; a test in
 * `tests/schema-and-derived-state.test.ts` reads `pg_constraint` so that a future
 * regeneration cannot drop it silently.
 */
export const listMembership = pgTable(
  "list_membership",
  {
    listId: uuid("list_id").notNull(),
    titleId: uuid("title_id")
      .notNull()
      .references(() => title.id),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    position: integer("position").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.listId, t.titleId] }),
    foreignKey({
      columns: [t.listId, t.userId],
      foreignColumns: [list.id, list.userId],
      name: "list_membership_list_id_user_id_fk",
    }).onDelete("cascade"),
    unique("list_membership_list_id_position_key").on(t.listId, t.position),
  ],
);

/**
 * That one title was repointed at a different TMDB id, because the id it had was gone.
 *
 * **The seventh table, and the only one the schema did not specify** — added by amendment 6
 * (issue #116). An open question asked what the nightly refresh does when a title's TMDB id
 * vanishes; the answer is `tmdb/reconcile.ts`, and *"every reconciliation is recorded"* is
 * the half of that answer a table has to hold. Old id, new id, the external id that
 * evidenced it, and when — enough to see what happened and to reverse it by hand.
 *
 * ── Not an admin surface ─────────────────────────────────────────────────────────────
 *
 * A badge is forbidden, and this is not one. Nothing reads this table: no screen, no
 * badge, no notice, no query in `db/access.ts` outside the write below. It is a log Adham
 * reads through the database, exactly as *"to see who signed up, Adham queries the
 * database"* already establishes. The *reporting* half lives in Sentry, where the sweep's
 * failures already go; this is the half you can `UPDATE` from.
 *
 * ── Borrowed or owned? Neither, and that is why it is its own table ──────────────────
 *
 * A reconciliation is not a fact about the world MediaSafe borrowed — TMDB does not
 * publish it, and a refresh cannot reproduce it. Nor is it owned by an account: `title`
 * is global, so a repoint happens to everybody at once and belongs to nobody. It is a
 * record of **what this application did**, which is a third thing, and the reason it is a
 * row rather than a column on `title`: a title can vanish and be reconciled more than
 * once, and a column would keep only the last time and silently lose the chain.
 *
 * ── No `kind` column ─────────────────────────────────────────────────────────────────
 *
 * `from_tmdb_id` is ambiguous on its own — TMDB numbers films and shows separately — and
 * the temptation is to denormalise `title.kind` beside it. It is not taken: `kind` is on
 * the row `title_id` points at, that row cannot be missing while this one exists, and a
 * denormalised copy would need a composite foreign key to be a *guarantee* rather than a
 * copy that can drift (the standard this file holds `watch.user_id` and `watch.title_id`
 * to). That key would mean a new `UNIQUE (id, kind)` on `title` that nothing else wants.
 * One join answers it instead.
 *
 * ── No index ─────────────────────────────────────────────────────────────────────────
 *
 * Deliberate, and stated so it is not read as an omission. This table gains a row only
 * when TMDB deletes or merges a title somebody has in their library; a library of ~472
 * titles will produce a handful in the life of the application, and every index here
 * would be a decision with no query behind it.
 */
export const titleReconciliation = pgTable(
  "title_reconciliation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /**
     * Cascades, like `episode` does. Nothing here outlives the title it describes: the
     * only thing this row is *for* is repointing that row back, and with the row gone
     * there is nothing to repoint.
     */
    titleId: uuid("title_id")
      .notNull()
      .references(() => title.id, { onDelete: "cascade" }),
    /** The id that 404'd — what `title.tmdb_id` was, and what reversing this restores. */
    fromTmdbId: integer("from_tmdb_id").notNull(),
    /** The one surviving id the external id resolved to. */
    toTmdbId: integer("to_tmdb_id").notNull(),
    /**
     * The external id that evidenced the repoint, in `title.external_id`'s own spelling
     * and under the same `CHECK`.
     *
     * `NOT NULL`, where `title.external_id` is nullable, and that is the point of the
     * column: **there is no such thing as an unevidenced reconciliation.** A title with
     * no external id stored is quarantined and never reaches this table
     * (`tmdb/reconcile.ts`), so a row here without one would be a record of a guess.
     *
     * Copied rather than joined, unlike `kind` above, because it is not the same fact as
     * `title.external_id`: that column is borrowed and is overwritten by every refresh,
     * including with `NULL`. This is what it said **at the moment the decision was made**,
     * which is the only version of it that explains the decision.
     */
    evidenceExternalId: text("evidence_external_id").notNull(),
    reconciledAt: timestamp("reconciled_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    /** `title_external_id_check`'s twin. An id TMDB cannot be handed back is not evidence. */
    check(
      "title_reconciliation_evidence_external_id_check",
      sql`${t.evidenceExternalId} ~ '^(imdb:tt[0-9]+|tvdb:[0-9]+)$'`,
    ),
    /**
     * A repoint to the id you already had is not a repoint. `tmdb/reconcile.ts` excludes
     * the 404'd id from the survivors it counts, and this is that rule held by the
     * database — the pairing `title.kind` and `title.external_id` both already use.
     */
    check(
      "title_reconciliation_from_to_check",
      sql`${t.fromTmdbId} <> ${t.toTmdbId}`,
    ),
  ],
);
