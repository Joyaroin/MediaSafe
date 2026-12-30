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

/** The retry asked last. */
let lastRetry: Promise<unknown> = Promise.resolve();

/**
 * What `ask` answers, or a failure when its request is lost or nothing has come back within
 * `RETRY_LIMIT_MS`. An answer after that is never seen. A redirect to sign-in rejects.
 *
 * One retry is asked at a time, and its limit starts when it is asked: Next sends a page's
 * server actions one after another, so one asked alongside another would spend its limit
 * waiting.
 */
export function answerToRetry<T>(ask: () => Promise<Outcome<T>>): Promise<Outcome<T>> {
  const answer = lastRetry.then(() => withinLimit(ask));
  // For the next one's turn alone: this one's failure is the caller's.
  lastRetry = answer.catch(() => undefined);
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
