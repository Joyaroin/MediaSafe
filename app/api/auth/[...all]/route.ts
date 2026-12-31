/* eslint-disable no-restricted-imports --
 * Both imports below, and the whole file's reason for existing: this is where Better
 * Auth's own HTTP endpoints are mounted. The restriction exists so that no *page*
 * resolves its own session or builds a second instance, and this route does neither — it
 * hands the requests it takes to Better Auth. It is the second and last module allowed
 * to reach `lib/auth.ts`; `lib/session.ts` is the first.
 */
import { toNextJsHandler } from "better-auth/next-js";

import { getAuth } from "@/lib/auth";
import { answerFor } from "@/lib/auth-requests";

/** Said to whoever sent a request the app doesn't make. The app shows none of these. */
const REFUSALS = {
  400: "That request could not be read.",
  403: "That request was not taken.",
  404: "There is nothing here.",
};

/**
 * Sign-in, the Google callback, sign-out and the two Settings writes, under `/api/auth`.
 * The table of what is taken is `lib/auth-requests.ts`. A request in it is handed to Better
 * Auth as it arrived; any other is answered here, before Better Auth sees it.
 *
 * ── Why the handler is wrapped rather than passed ────────────────────────────────────
 *
 * `toNextJsHandler(auth)` is the documented form and it would build the instance at
 * module scope. `lib/auth.ts` explains at length why that must not happen: the instance
 * resolves the connection pool as it initialises, and this module is in the graph
 * `next build` walks — including in CI, which has no `DATABASE_URL` and no secret on
 * purpose. The function form of `toNextJsHandler` takes a request handler instead, so
 * `getAuth()` runs on the first request it takes rather than on the first import.
 * `BETTER_AUTH_URL` is read on each request for the same reason.
 *
 * ── Only GET and POST ────────────────────────────────────────────────────────────────
 *
 * `toNextJsHandler` also returns PATCH, PUT and DELETE. The table has GET and POST rows
 * alone, so the other three are not exported. A HEAD arrives through GET and is not in the
 * table.
 */
export const { GET, POST } = toNextJsHandler(async (request: Request) => {
  const answer = await answerFor(request, process.env.BETTER_AUTH_URL);
  if (answer !== "yes") return new Response(REFUSALS[answer], { status: answer });

  return getAuth().handler(request);
});
