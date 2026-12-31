import { afterEach, expect, it, vi } from "vitest";

import { awaitOwnLoading, giveSlideAgain, loadingWaitFor, startLoadingWait } from "@/app/loading-wait";

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  { answerAt: 0, first: "page" },
  { answerAt: 299, first: "page" },
  { answerAt: 301, first: "loading screen" },
  { answerAt: null, first: "loading screen" },
])("draws the $first first when the page answers at $answerAt ms", async ({ answerAt, first }) => {
  vi.useFakeTimers();
  startLoadingWait("/up-next", "/library", "push", setTimeout);
  const wait = loadingWaitFor("/library");
  expect(wait).not.toBeNull();

  const page = new Promise<string>((resolve) => {
    if (answerAt !== null) setTimeout(() => resolve("page"), answerAt);
  });
  const drawn: string[] = [];
  void Promise.race([page, wait!.then(() => "loading screen")])
    .then((screen) => drawn.push(screen));

  await vi.advanceTimersByTimeAsync(299);
  expect(drawn).toEqual(answerAt !== null && answerAt <= 299 ? ["page"] : []);
  await vi.advanceTimersByTimeAsync(2);
  expect(drawn).toEqual([first]);
});

it("the next tab owns its wait even when the previous one's timer ends", async () => {
  vi.useFakeTimers();
  startLoadingWait("/search", "/library", "push", setTimeout);
  const previous = loadingWaitFor("/library");
  expect(previous).not.toBeNull();
  await vi.advanceTimersByTimeAsync(150);

  startLoadingWait("/search", "/you", "replace", setTimeout);
  const next = loadingWaitFor("/you");
  expect(next).not.toBeNull();
  expect(loadingWaitFor("/library")).toBeNull();
  const drawn = vi.fn();
  void next!.then(drawn);

  await vi.advanceTimersByTimeAsync(150);
  await previous;
  expect(drawn).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(150);
  expect(drawn).toHaveBeenCalledOnce();
});

it.each([
  ["/library", "/library", "push"],
  ["/library", "/titles/123", "push"],
  ["/library", "/search", "traverse"],
] as const)("does not hold loading from %s to %s on %s", (from, to, type) => {
  const schedule = vi.fn();
  startLoadingWait("/up-next", "/library", "push", schedule);
  expect(loadingWaitFor("/library")).not.toBeNull();
  schedule.mockClear();

  startLoadingWait(from, to, type, schedule);
  expect(schedule).not.toHaveBeenCalled();
  expect(loadingWaitFor("/library")).toBeNull();
  expect(loadingWaitFor("/search")).toBeNull();
});

it.each(
  (["page", "router's loading screen"] as const).flatMap((answer) =>
    ([299, 301, 399, 401, null] as const).map((at) => ({ answer, at })),
  ),
)("draws one loading screen at most: the $answer at $at ms", async ({ answer, at }) => {
  vi.useFakeTimers();
  const drawn: string[] = [];
  let over = false;
  startLoadingWait("/up-next", "/library", "push", setTimeout);
  const end = awaitOwnLoading("/library", () => drawn.push("the app's"), setTimeout);
  /** The router draws something, so the move is over. */
  const routerDraws = (what: string) => {
    if (over) return;
    over = true;
    drawn.push(what);
    end();
  };
  if (at !== null) {
    setTimeout(() => {
      if (answer === "page") return routerDraws("the page");
      // The router renders the loading screen it was sent, which waits as `HeldLoading` does.
      void loadingWaitFor("/library")!.then(() => routerDraws("the router's"));
    }, at);
  }

  await vi.advanceTimersByTimeAsync(2_000);

  const appDraws = at === null || at > 400;
  const expected = [
    ...(appDraws ? ["the app's"] : []),
    ...(at === null ? [] : answer === "page" ? ["the page"] : appDraws ? [] : ["the router's"]),
  ];
  expect(drawn).toEqual(expected);
});

it("the router's loading screen waits from 300 ms, and the app's from 400", async () => {
  vi.useFakeTimers();
  const drawn: string[] = [];
  startLoadingWait("/up-next", "/library", "push", setTimeout);
  awaitOwnLoading("/library", () => drawn.push("the app's"), setTimeout);
  void loadingWaitFor("/library")!.then(() => drawn.push("the router's may"));

  await vi.advanceTimersByTimeAsync(299);
  expect(drawn).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(drawn).toEqual(["the router's may"]);
  await vi.advanceTimersByTimeAsync(99);
  expect(drawn).toEqual(["the router's may"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(drawn).toEqual(["the router's may", "the app's"]);
});

it("a move that ends first draws nothing, and leaves the next one its own wait", async () => {
  vi.useFakeTimers();
  const draw = vi.fn();
  startLoadingWait("/up-next", "/library", "push", setTimeout);
  const end = awaitOwnLoading("/library", draw, setTimeout);
  await vi.advanceTimersByTimeAsync(350);
  end();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(draw).not.toHaveBeenCalled();
});

it("once the app's screen is up and the move ends, the router waits for nothing", async () => {
  vi.useFakeTimers();
  startLoadingWait("/up-next", "/library", "push", setTimeout);
  const end = awaitOwnLoading("/library", () => {}, setTimeout);
  await vi.advanceTimersByTimeAsync(400);
  const held = loadingWaitFor("/library");
  const drawn = vi.fn();
  void held!.then(drawn);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(drawn).not.toHaveBeenCalled();

  end();
  expect(loadingWaitFor("/library")).toBeNull();
});

/** What keeps a move's slide for it, as `startLoadingWait` is given it. */
const keeper = () => {
  const kept = { again: vi.fn(), stop: vi.fn() };
  return { ...kept, keep: vi.fn(() => kept) };
};

it("keeps the move's slide until its wait is over, and gives it to its loading screen alone", async () => {
  vi.useFakeTimers();
  const { again, stop, keep } = keeper();
  startLoadingWait("/up-next", "/library", "push", setTimeout, keep);
  expect(keep).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(299);
  expect(stop).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(stop).toHaveBeenCalled();
  expect(again).not.toHaveBeenCalled();

  giveSlideAgain("/you");
  expect(again).not.toHaveBeenCalled();
  giveSlideAgain("/library");
  expect(again).toHaveBeenCalledOnce();
});

it.each([
  ["another tab", "/up-next", "/you", "push"],
  ["the tab the reader is on", "/up-next", "/up-next", "push"],
  ["the browser's Back", "/up-next", "/search", "traverse"],
] as const)("stops keeping it at a press on %s, and never gives it after", async (_, from, to, type) => {
  vi.useFakeTimers();
  const { again, stop, keep } = keeper();
  startLoadingWait("/up-next", "/library", "push", setTimeout, keep);
  await vi.advanceTimersByTimeAsync(150);
  startLoadingWait(from, to, type, setTimeout);
  expect(stop).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(1_000);
  giveSlideAgain("/library");
  giveSlideAgain(to);
  expect(again).not.toHaveBeenCalled();
});

it("keeps nothing for a move that doesn't wait", () => {
  const { keep } = keeper();
  startLoadingWait("/library", "/titles/123", "push", setTimeout, keep);
  startLoadingWait("/library", "/library", "push", setTimeout, keep);
  startLoadingWait("/library", "/search", "traverse", setTimeout, keep);
  expect(keep).not.toHaveBeenCalled();
});
