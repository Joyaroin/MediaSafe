import { betterAuth, type BetterAuthOptions } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError, createAuthMiddleware, getAuthoritativeSessionFromCtx } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";

import * as authSchema from "@/auth-schema";
/* eslint-disable-next-line no-restricted-imports --
 * The one module outside `db/` that may hold the connection, and the narrowest reason
 * for it: Better Auth owns four tables of its own and does its own SQL against them. It
 * is not reading owned rows, so `db/access.ts` has nothing to offer it — that module
 * guards `library_entry`, `watch`, `list` and `list_membership`, and none of those are
 * here.
 *
 * The direction of the dependency is what is being protected, and it still holds:
 * **auth knows about the database, the database knows nothing about auth.** The
 * alternative — a `db/auth-adapter.ts` inside the choke point — would have inverted it
 * and put Better Auth's name in `db/`, which is the thing `db/access.ts` says must not
 * happen. `eslint.config.mjs` names this file, and only this file, for the exemption.
 */
import { getDb } from "@/db/client";
import { isKnownZone, signupTimezoneFrom, TIMEZONE_FALLBACK } from "@/lib/timezone";

/**
 * Better Auth, self-hosted against the same Postgres as everything else.
 *
 * ── Google, and nothing else ─────────────────────────────────────────────────────────
 *
 * **No password, no magic link, no email field anywhere in the system.** That
 * is not a default being left alone — `emailAndPassword` is written out below and turned
 * off, so that the day someone reaches for a password the diff says so. #8 chose Google
 * partly *because* it works on a borrowed browser, which is also why account deletion is
 * self-serve at step 7.
 *
 * ── Why the instance is built on first use and not at import ─────────────────────────
 *
 * `betterAuth()` starts its own async init the moment it is called: it resolves the
 * adapter, which calls `getDb()`, which needs `DATABASE_URL`. Called at module scope that
 * would mean three separate breakages, none of them at a useful moment:
 *
 *  - `next build` walks every route's module graph, and CI builds with no `DATABASE_URL`
 *    and no secret **on purpose** (`.github/workflows/ci.yml` — "CI must never be able to
 *    migrate anything"). The rejection would land as an unhandled rejection in a build
 *    worker rather than as a message.
 *  - `getDb()` throws under vitest by design (`db/client.ts`), so any test that so much as
 *    imported this file would fail on the import.
 *  - Better Auth throws on a missing secret when `NODE_ENV` is production — which is what
 *    `next build` sets.
 *
 * `db/client.ts` already holds this rule for the pool: *importing this module must not
 * need a database.* This is the same rule one layer up. The failure is not softened, only
 * moved to the first request, where issue #41's boundary is what catches it and the
 * reader gets a sentence and a reference id instead of a white page.
 *
 * ── Why the options are exported separately ──────────────────────────────────────────
 *
 * `authOptions` is plain data with no side effects, and two things read it: the Better
 * Auth CLI, through `auth.config.ts`, when it regenerates `auth-schema.ts`; and
 * `tests/auth-configuration.test.ts`, which asserts the things this file promises above.
 * The CLI reading exactly what the test asserts is the point — a claim about the schema
 * that is checked against the same object the generator was pointed at.
 */

/**
 * Empty rather than throwing.
 *
 * To be exact about when this runs, because the paragraph above is about deferral and
 * this is not deferred: `authOptions` is a module-scope object literal, so this — and the
 * `secret` and `baseURL` reads below — happen **at import**, like any other property in a
 * literal. That is fine and is not what the laziness above is protecting. Reading an
 * absent environment variable costs nothing and cannot fail; what would fail is opening
 * the pool and validating the secret, and both of those are inside `betterAuth()`, which
 * `getAuth()` is what defers.
 *
 * Empty rather than throwing, then, because Better Auth's own validation produces a better
 * message than a second one here would — and because a missing Google credential has to
 * fail the sign-in attempt, where issue #41's boundary is, rather than the import, where
 * `next build` is.
 */
function credential(name: string): string {
  return process.env[name] ?? "";
}

export const authOptions = {
  /**
   * A function rather than an adapter, so nothing opens a connection until Better Auth
   * actually initialises. `getDb()` is the same process-wide pool the rest of the app
   * uses — one pool, one driver, one data path.
   */
  database: (options: BetterAuthOptions) =>
    drizzleAdapter(getDb(), {
      provider: "pg",
      // The generated tables, by the names the CLI wrote them under. Passing the schema
      // is what makes the adapter use these tables rather than reflecting names.
      schema: authSchema,
    })(options),

  secret: process.env.BETTER_AUTH_SECRET,
  baseURL: process.env.BETTER_AUTH_URL,

  /**
   * Off, in writing. See above — this is the single most important line in the file to
   * find in a diff.
   */
  emailAndPassword: { enabled: false },

  socialProviders: {
    google: {
      clientId: credential("GOOGLE_CLIENT_ID"),
      clientSecret: credential("GOOGLE_CLIENT_SECRET"),
    },
  },

  user: {
    additionalFields: {
      /**
       * `user.timezone`, declared here rather than patched into `auth-schema.ts`.
       *
       * That is the whole requirement and it is a mechanical one: `auth-schema.ts` is
       * generated, and the CLI overwrites it. A column added by hand survives exactly
       * until the next `npm run auth:generate` — at which point it disappears from the
       * schema drizzle-kit diffs against, and the *next* migration drops it. Declared
       * here, it is regenerated every time instead.
       *
       * `input: false` because nothing a client sends may set it. The zone comes from
       * the cookie the sign-in control wrote, through the hook below, and step 7's
       * control will change it through Better Auth's own update path.
       *
       * `required: true` makes the column `NOT NULL`, which is what lets every derived
       * query downstream write `AT TIME ZONE u.timezone` with no "or else" branch.
       */
      timezone: {
        type: "string",
        required: true,
        defaultValue: TIMEZONE_FALLBACK,
        /**
         * `input: true` — issue #126, step 7's control. This was `false` from build step
         * 1 until now, because until now nothing was meant to set this field but the
         * create hook below. `authClient.updateUser({ timezone })` is Better Auth's own
         * update path, and it is gated by this flag: flipping it is the whole change
         * that lets `timezone-control.tsx` use it rather than a bespoke server action or
         * a hand-written column write, either of which would be a second way to change a
         * user row that the rest of this codebase reaches through Better Auth alone.
         *
         * The validator below is what keeps the flip safe: a client can now reach this
         * field, so the zone reaching the database must be checked here rather than
         * merely trusted, the same posture `signupTimezoneFrom` already takes with the
         * signup cookie. It has no bearing on account creation — `databaseHooks.user
         * .create.before` sets this field on the data it hands the adapter directly,
         * which is not client input and does not pass through a field validator.
         */
        input: true,
        validator: {
          input: {
            "~standard": {
              version: 1,
              vendor: "mediasafe",
              validate: (value: unknown) =>
                typeof value === "string" && isKnownZone(value)
                  ? { value }
                  : { issues: [{ message: "Unrecognised timezone." }] },
            },
          },
        },
      },

      /**
       * Records that the first-run **Bring your library in** offer has been answered, so
       * that declining it is a decline and not a dismissal — the app must not ask again
       * at the next cold open (issue #70, blocking #75).
       *
       * Same mechanism as `timezone` above and for the same reason: declared here rather
       * than patched into `auth-schema.ts`, which the CLI overwrites whole.
       *
       * `required: false` and no `defaultValue`, unlike `timezone` — the absence of a
       * value *is* the unanswered state, so every existing row is correctly unanswered on
       * migration rather than being backfilled into an answer nobody gave.
       *
       * Nothing reads or writes this field yet. That is deliberate, matching
       * `library_entry.abandoned_at`'s precedent: it isolates this migration from the
       * screen in #75 that will read and write it, so that screen starts with no schema
       * change on its critical path.
       */
      importOfferAnsweredAt: {
        type: "date",
        required: false,
        input: false,
      },

      /**
       * The secret in the reader's calendar feed URL — issue #366. A calendar app cannot
       * sign in, so `/api/calendar/<token>.ics` is authenticated by this value alone, and
       * replacing it (Settings' *Make a new link*) is what kills an old URL.
       *
       * Declared here for `timezone`'s reason. `required: false` because a reader who never
       * asked for a feed has no secret to leak: the column stays null until they make one.
       * `input: false` because the server mints it (`db/access.ts`); a client choosing its
       * own token would be choosing a guessable one.
       * `unique` so the feed's lookup by token is an index read and two accounts can never
       * answer to one URL.
       * `returned: false`: the session doesn't hold it, and Settings reads it through
       * `db/access.ts`.
       */
      calendarFeedToken: {
        type: "string",
        required: false,
        input: false,
        returned: false,
        unique: true,
      },

      /**
       * The secret in the reader's last-watched link — issue #528. `/api/last-watched/<token>`
       * answers without a session, so this value is the whole credential, as
       * `calendarFeedToken` is the calendar feed's. It is its own field, not the calendar's:
       * the two links are shared with different audiences and must be replaced independently.
       *
       * `required: false`, null until sharing is first switched on: a reader who never
       * shares has no secret to leak. It is **kept** when sharing is switched off, which is
       * what lets switching it back on bring the same link back; "New link" replaces it.
       * `input: false` and `unique` for `calendarFeedToken`'s reasons: the server mints it
       * (`switchOnLastWatchedSharing`, `renewLastWatchedToken` in `db/access.ts`), and the
       * lookup by token is one index read. `returned: false` for `calendarFeedToken`'s reason.
       */
      lastWatchedToken: {
        type: "string",
        required: false,
        input: false,
        returned: false,
        unique: true,
      },

      /**
       * Whether the last-watched link answers — issue #528. Off for every reader until
       * they switch it on, so nothing of anyone's is public by default. `required: true`
       * with a default makes the column `NOT NULL DEFAULT false`: there is no third,
       * "unanswered" state to read. `input: false`: only the settings writes change it.
       */
      sharesLastWatched: {
        type: "boolean",
        required: true,
        defaultValue: false,
        input: false,
      },
    },
  },

  session: {
    /** ~1 year, per #8. */
    expiresIn: 60 * 60 * 24 * 365,
    /**
     * Sliding: a session seen today is extended, at most once a day. Without this the
     * year is a hard year and everyone is signed out on the same anniversary.
     */
    updateAge: 60 * 60 * 24,
    /**
     * **Off, deliberately.** Better Auth will otherwise cache the session in a signed
     * cookie and answer `getSession` from it without touching the database.
     *
     * The spec asks for "real server-side revocation", and a cached session is exactly
     * the thing that is not revoked: deleting the row would leave a cookie that still
     * validates for the length of the cache. One query per request is the price of the
     * sign-out in the acceptance criteria meaning what it says.
     */
    cookieCache: { enabled: false },
  },

  /**
   * *Rate limiting is Better Auth's default with storage in Postgres.*
   *
   * `enabled` is written out because Better Auth's own default is production-only, and a
   * limiter that has never run anywhere but production is a limiter nobody has seen work.
   * `storage: "database"` is what puts it in Postgres rather than in the memory of one
   * serverless instance, where on Vercel it would be reset by the next cold start and
   * shared by nobody.
   *
   * This is the fifth table the CLI generates. The four in the acceptance criteria are
   * the identity ones; `rate_limit` is bookkeeping, and it lives in the same single
   * migration history as the rest for the same reason they do.
   */
  rateLimit: {
    enabled: true,
    storage: "database",
  },

  /**
   * *Whose address a request is counted against.* The limiter above keys on it, so getting
   * it wrong is either one bucket shared by everyone or a fresh bucket per request.
   *
   * Every request reaches the cluster through the Cloudflare Tunnel, so the connection the
   * app sees is cloudflared's, and Traefik writes cloudflared's pod address into
   * `X-Forwarded-For`. Cloudflare's edge puts the visitor's address in `CF-Connecting-IP`,
   * overwriting whatever the visitor sent, so that header is read first. `X-Forwarded-For`
   * stays as the fallback for anything that arrives without it, i.e. from inside the cluster.
   *
   * This is trustworthy only because nothing reaches Traefik except through the tunnel
   * (`morioh-cho-gitops`, `platform/traefik/values.yaml`: a ClusterIP Service). With a
   * public port in front of it, anyone could send their own `CF-Connecting-IP` and get a
   * new bucket on every request.
   */
  advanced: {
    ipAddress: {
      ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
    },
  },

  /**
   * Where a failed sign-in is sent when Better Auth has no address of the app's for it, as
   * with a callback whose state is missing or matches no sign-in: the sign-in page, which
   * says it failed. Root-relative, so it is on whichever address the callback was.
   */
  onAPIError: { errorURL: "/sign-in" },

  /**
   * ── The two sign-outs end their sessions here, in one query — issue #851 ─────────────
   *
   * Each runs before Better Auth's own endpoint and throws when its delete does, so a
   * failed one is answered as an error. `adapter.deleteMany` and not `internalAdapter`,
   * whose delete is skipped when the read before it fails. This app has no
   * `databaseHooks.session` and no `secondaryStorage` for it to go round.
   */
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      // Better Auth's endpoint runs after this: it clears the cookie.
      if (ctx.path === "/sign-out") {
        const token = await ctx.getSignedCookie(
          ctx.context.authCookies.sessionToken.name,
          ctx.context.secret,
        );
        if (token) {
          await ctx.context.adapter.deleteMany({
            model: "session",
            where: [{ field: "token", value: token }],
          });
        }
      }

      // Answered here: Better Auth's endpoint does not run.
      if (ctx.path === "/revoke-other-sessions") {
        const current = await getAuthoritativeSessionFromCtx(ctx);
        if (!current) {
          throw APIError.from("UNAUTHORIZED", { message: "Unauthorized", code: "UNAUTHORIZED" });
        }
        await ctx.context.adapter.deleteMany({
          model: "session",
          where: [
            { field: "userId", value: current.user.id },
            { field: "token", operator: "ne", value: current.session.token },
          ],
        });
        return ctx.json({ status: true });
      }
    }),
  },

  databaseHooks: {
    user: {
      create: {
        /**
         * The one moment an account's zone is decided. See `lib/timezone.ts` for why it
         * arrives on a cookie and why it is validated rather than trusted.
         *
         * Runs on the request Google redirected back to us with, so `context` is the
         * OAuth callback and its `Cookie` header is the browser's. A sign-up with no
         * usable cookie gets the fallback, which is the same value the column defaults
         * to — this hook never leaves the field unset.
         */
        before: async (user, context) => {
          const cookieHeader =
            context?.headers?.get("cookie") ??
            context?.request?.headers.get("cookie") ??
            null;

          return { data: { ...user, timezone: signupTimezoneFrom(cookieHeader) } };
        },
      },
    },
  },

  /**
   * Last in the array, as Better Auth requires. It is what lets a server action set the
   * session cookie — without it, sign-out from a server action would revoke the row and
   * leave the cookie in place.
   */
  plugins: [nextCookies()],
} satisfies BetterAuthOptions;

let instance: ReturnType<typeof betterAuth<typeof authOptions>> | undefined;

/**
 * The Better Auth instance, built once per process on first use.
 *
 * Two callers, and there should never be a third: `lib/session.ts`, which is the only
 * place a session becomes a user id, and `app/api/auth/[...all]/route.ts`, which mounts
 * the HTTP endpoints. `eslint.config.mjs` names both.
 */
export function getAuth() {
  instance ??= betterAuth(authOptions);
  return instance;
}
