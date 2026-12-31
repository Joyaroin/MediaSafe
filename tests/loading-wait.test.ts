import { afterEach, expect, it, vi } from "vitest";

import { loadingWaitFor, startLoadingWait } from "@/app/loading-wait";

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
