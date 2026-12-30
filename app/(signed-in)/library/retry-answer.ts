import { referenceFor } from "@/errors/reference";
import { rethrowFromRead } from "@/errors/signed-out";
import { TMDB_REQUEST_TIMEOUT_MS } from "@/tmdb/request-limit";
import type { Outcome } from "./live-facts";

/**
 * How a *Try again* on a live fact of a title's page ends — where to watch, the synopsis and
 * the cast alike. It ends in an answer or in *failed*, never in loading for ever.
 */

/** Where one live fact of a title's page stands. */
export type Phase<T> =
  | { readonly kind: "loading" }
  | { readonly kind: "loaded"; readonly value: T }
  | { readonly kind: "failed"; readonly reference: string | null };

export function phaseOf<T>(outcome: Outcome<T>): Phase<T> {
  return outcome.ok
    ? { kind: "loaded", value: outcome.value }
    : { kind: "failed", reference: outcome.reference };
}

/** The read's own limit on the server, and four seconds for the way there and back. */
export const RETRY_LIMIT_MS = TMDB_REQUEST_TIMEOUT_MS + 4_000;

/** One visit to a title's page, and the retry it asked last. */
let visit = { over: false, lastRetry: Promise.resolve() as Promise<unknown> };

/**
 * The reader left the page: its retries still waiting their turn are never asked, and the
 * next page's wait for none of them. Coming back to the same title is a new visit.
 */
export function endVisit(): void {
  visit.over = true;
  visit = { over: false, lastRetry: Promise.resolve() };
}

/**
 * What `ask` answers, or a failure when its request is lost or nothing has come back within
 * `RETRY_LIMIT_MS`. An answer after that is never seen. A redirect to sign-in rejects.
 *
 * A visit's retries are asked one at a time, and each one's limit starts when it is asked:
 * Next sends a page's server actions one after another, so one asked alongside another would
 * spend its limit waiting. That holds only while the one before is answered. One that ran out
 * of time still holds Next's queue, so the retry after it spends its limit unsent, until the
 * lost request ends or the reader leaves the page.
 */
export function answerToRetry<T>(ask: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const asked = visit;
  const answer = asked.lastRetry.then(
    (): Outcome<T> | Promise<Outcome<T>> =>
      asked.over ? { ok: false, reference: null } : withinLimit(ask),
  );
  // For the next one's turn alone: this one's failure is the caller's.
  asked.lastRetry = answer.catch(() => undefined);
  return answer;
}

function withinLimit<T>(ask: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  let limit: ReturnType<typeof setTimeout>;
  const silence = new Promise<Outcome<T>>((resolve) => {
    limit = setTimeout(() => resolve({ ok: false, reference: null }), RETRY_LIMIT_MS);
  });
  const answered = ask().catch((error: unknown): Outcome<T> => {
    rethrowFromRead(error);
    return { ok: false, reference: referenceFor(error, { surface: "live-fact-retry" }) };
  });

  return Promise.race([answered, silence]).finally(() => clearTimeout(limit));
}
