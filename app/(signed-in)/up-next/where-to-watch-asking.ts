import type { TitleWhereToWatch } from "@/app/api/where-to-watch/[kind]/[tmdbId]/route";
import type { TitleKind } from "@/tmdb/mirror";

/**
 * **How Tonight asks where to watch** — issue #773, spec #722 §9, over #780's route. No React:
 * the fetch and the clock are handed in, and `tests/where-to-watch-asking.test.ts` works both.
 *
 * ── Who is asked about ───────────────────────────────────────────────────────────────
 *
 * Whatever has a place on screen: the pick's card and each *Keep watching* row `want` their
 * title while they are drawn, but for a row that is closing. So a title that leaves the screen
 * before its turn, the whole of them when the reader leaves Tonight, is not sent.
 *
 * ── The order ────────────────────────────────────────────────────────────────────────
 *
 * One queue: the pick first, then the rows as they came, **at most `AT_ONCE` open**, so a
 * mark always finds a free connection. A new pick goes ahead of rows still waiting.
 *
 * ── What is kept ─────────────────────────────────────────────────────────────────────
 *
 * An answer for `KEPT_MS`, a failure until Tonight is next opened (`open`). Both in memory,
 * for one reader (`forReader`). Nothing here throws: every way a request can go wrong is the
 * answer `"failed"`.
 */

export const AT_ONCE = 4;
export const GIVE_UP_MS = 10_000;
export const KEPT_MS = 6 * 60 * 60 * 1000;

export type Answer = TitleWhereToWatch | "failed";

export type Place = "pick" | "row";

export interface Clock {
  now(): number;
  /** Runs `run` after `ms`. What it returns cancels that. */
  after(ms: number, run: () => void): () => void;
}

export type AskingFetch = (
  path: string,
  init: { readonly redirect: "manual"; readonly signal: AbortSignal },
) => Promise<{ readonly status: number; json(): Promise<unknown> }>;

export interface Asking {
  /** This title has a place on screen, until what comes back is called. */
  want(kind: TitleKind, tmdbId: number, place: Place): () => void;
  /** `undefined` until there is one. */
  answer(kind: TitleKind, tmdbId: number): Answer | undefined;
  subscribe(onChange: () => void): () => void;
  /** Tonight has been opened: failures and old answers are forgotten and asked for again. */
  open(): void;
  /** Whose screen this is. Another reader's answers are dropped, sent or not. */
  forReader(reader: string): void;
}

interface Wanted {
  readonly kind: TitleKind;
  readonly tmdbId: number;
  pick: number;
  row: number;
}

export function createAsking({
  fetch,
  clock,
}: {
  readonly fetch: AskingFetch;
  readonly clock: Clock;
}): Asking {
  const wanted = new Map<string, Wanted>();
  const answers = new Map<string, { readonly answer: Answer; readonly at: number }>();
  /** The requests out, each with what gives it up. */
  const out = new Map<string, () => void>();
  const listeners = new Set<() => void>();
  let reader: string | null = null;
  let due = false;

  const keyOf = (kind: TitleKind, tmdbId: number) => `${kind}/${tmdbId}`;

  function emit(): void {
    for (const listener of listeners) listener();
  }

  /** Sends once the places of one render are all in, so the pick is first whatever their order. */
  function sendSoon(): void {
    if (due) return;
    due = true;
    queueMicrotask(() => {
      due = false;
      while (out.size < AT_ONCE) {
        const next = nextToAsk();
        if (next === undefined) return;
        send(...next);
      }
    });
  }

  function nextToAsk(): [string, Wanted] | undefined {
    let row: [string, Wanted] | undefined;
    for (const [key, title] of wanted) {
      if (answers.has(key) || out.has(key)) continue;
      if (title.pick > 0) return [key, title];
      row ??= [key, title];
    }
    return row;
  }

  function send(key: string, { kind, tmdbId }: Wanted): void {
    const request = new AbortController();
    let over = false;
    const giveUp = () => {
      over = true;
      stopClock();
      request.abort();
    };
    const finish = (answer: Answer) => {
      if (over) return;
      over = true;
      stopClock();
      out.delete(key);
      answers.set(key, { answer, at: clock.now() });
      emit();
      sendSoon();
    };
    const stopClock = clock.after(GIVE_UP_MS, () => {
      finish("failed");
      request.abort();
    });
    out.set(key, giveUp);
    read(`/api/where-to-watch/${kind}/${tmdbId}`, request.signal).then(finish, () =>
      finish("failed"),
    );
  }

  /**
   * The route's own 200 in its own shape, or `"failed"`. A redirect is not followed: with no
   * session cookie the request is sent to sign-in, and a followed one would come back a 200.
   */
  async function read(path: string, signal: AbortSignal): Promise<Answer> {
    const response = await fetch(path, { redirect: "manual", signal });
    if (response.status !== 200) return "failed";
    return whereToWatchIn(await response.json()) ?? "failed";
  }

  return {
    want(kind, tmdbId, place) {
      const key = keyOf(kind, tmdbId);
      let title = wanted.get(key);
      if (title === undefined) {
        /* Old only to a title coming onto the screen: nothing drawn loses its answer. */
        if (isOld(answers.get(key))) answers.delete(key);
        title = { kind, tmdbId, pick: 0, row: 0 };
        wanted.set(key, title);
      }
      title[place] += 1;
      sendSoon();

      const taken = title;
      let gone = false;
      return () => {
        if (gone) return;
        gone = true;
        taken[place] -= 1;
        if (taken.pick + taken.row === 0 && wanted.get(key) === taken) wanted.delete(key);
      };
    },

    answer: (kind, tmdbId) => answers.get(keyOf(kind, tmdbId))?.answer,

    subscribe(onChange) {
      listeners.add(onChange);
      return () => {
        listeners.delete(onChange);
      };
    },

    open() {
      let forgot = false;
      for (const [key, kept] of answers) {
        if (kept.answer !== "failed" && !isOld(kept)) continue;
        answers.delete(key);
        forgot = true;
      }
      if (forgot) emit();
      sendSoon();
    },

    forReader(next) {
      if (next === reader) return;
      /* Silent: it is called as Tonight renders, ahead of its places. */
      if (reader !== null) {
        for (const giveUp of out.values()) giveUp();
        out.clear();
        answers.clear();
      }
      reader = next;
    },
  };

  function isOld(kept: { readonly at: number } | undefined): boolean {
    return kept !== undefined && clock.now() - kept.at >= KEPT_MS;
  }
}

/** What the route's 200 holds, read with no trust in it, or `null`. */
function whereToWatchIn(body: unknown): TitleWhereToWatch | null {
  if (typeof body !== "object" || body === null) return null;
  const { services, rentOrBuy } = body as { services?: unknown; rentOrBuy?: unknown };
  if (!Array.isArray(services) || typeof rentOrBuy !== "boolean") return null;

  const read: TitleWhereToWatch["services"][number][] = [];
  for (const service of services as unknown[]) {
    if (typeof service !== "object" || service === null) return null;
    const { name, logoPath } = service as { name?: unknown; logoPath?: unknown };
    if (typeof name !== "string" || name.trim() === "") return null;
    if (logoPath !== null && typeof logoPath !== "string") return null;
    read.push({ name, logoPath });
  }
  return { services: read, rentOrBuy };
}
