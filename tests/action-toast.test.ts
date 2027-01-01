import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import {
  NO_ACTION_TOAST,
  dismissAction,
  raiseAction,
  type ActionToastState,
} from "@/app/(signed-in)/library/action-toast";
import { actionToasts, createActionToastStore } from "@/app/(signed-in)/library/action-toast-store";
import { ActionToasts } from "@/app/(signed-in)/library/action-toast-toasts";

const UNDO_SEVERANCE = () => {};
const UNDO_FARGO = () => {};

describe("offer ownership follows the press", () => {
  it("shows an immediate stroke while an earlier mark is pending, then ignores the mark's late answer", () => {
    const store = createActionToastStore();
    const mark = store.begin();
    expect(store.get().offer).toBeNull();
    const stroke = store.begin();
    stroke.show({ title: "Fargo", message: "4 episodes marked", undo: UNDO_FARGO });
    expect(store.get().offer?.title).toBe("Fargo");

    mark.show({ title: "Severance", undo: UNDO_SEVERANCE });
    expect(store.get().offer?.undo).toBe(UNDO_FARGO);
  });

  it("gives a later mark the slot, even when a replaced stroke fails before the mark lands", () => {
    const store = createActionToastStore();
    const stroke = store.begin();
    stroke.show({ title: "Fargo", undo: UNDO_FARGO });
    expect(store.get().offer?.title).toBe("Fargo");

    const mark = store.begin();
    expect(store.get().offer).toBeNull();
    stroke.dismiss();
    mark.show({ title: "Severance", undo: UNDO_SEVERANCE });
    expect(store.get().offer?.title).toBe("Severance");
    stroke.dismiss();
    expect(store.get().offer?.undo).toBe(UNDO_SEVERANCE);
  });

  it("takes away a lost stroke's own offer", () => {
    const store = createActionToastStore();
    const stroke = store.begin();
    stroke.show({ title: "Fargo", undo: UNDO_FARGO });
    expect(store.get().offer?.title).toBe("Fargo");
    stroke.dismiss();
    expect(store.get().offer).toBeNull();
  });

  it("runs only the named offer once and never revives a superseded offer after Undo", () => {
    const store = createActionToastStore();
    const undo = vi.fn();
    const earlier = store.begin();
    store.begin().show({ title: "Fargo", undo });
    const offer = store.get().offer!;
    expect(offer.title).toBe("Fargo");

    expect(store.dismiss(offer.id)).toBe(true);
    offer.undo();
    expect(store.dismiss(offer.id)).toBe(false);
    earlier.show({ title: "Severance", undo: UNDO_SEVERANCE });
    expect(undo).toHaveBeenCalledOnce();
    expect(store.get().offer).toBeNull();
  });

  it("gives each visible offer six seconds even if the previous timer would have expired sooner", () => {
    vi.useFakeTimers();
    try {
      const store = createActionToastStore();
      store.begin().show({ title: "Fargo", undo: UNDO_FARGO });
      vi.advanceTimersByTime(5000);
      store.begin().show({ title: "Severance", undo: UNDO_SEVERANCE });
      vi.advanceTimersByTime(5999);
      expect(store.get().offer?.title).toBe("Severance");
      vi.advanceTimersByTime(1);
      expect(store.get().offer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("raising an offer", () => {
  it("shows the offer that was raised", () => {
    const state = raiseAction("a1", { title: "Severance", undo: UNDO_SEVERANCE });
    expect(state.offer?.title).toBe("Severance");
    expect(state.offer?.id).toBe("a1");
  });

  it("carries the episode when there is one", () => {
    const state = raiseAction("a1", {
      title: "Severance",
      episode: "Season 2, Episode 4 — Woe's Hollow",
      undo: UNDO_SEVERANCE,
    });
    expect(state.offer?.episode).toBe("Season 2, Episode 4 — Woe's Hollow");
  });

  /** A film's watch names no episode — `LostWrite.episode`'s own optionality, restated
   *  here rather than defaulted to an empty string a toast would have to hide. */
  it("leaves the episode out for a film", () => {
    const state = raiseAction("a1", { title: "The Worst Person in the World", undo: UNDO_SEVERANCE });
    expect(state.offer?.episode).toBeUndefined();
  });

  it("hands back the undo it was given, unchanged", () => {
    const state = raiseAction("a1", { title: "Severance", undo: UNDO_SEVERANCE });
    expect(state.offer?.undo).toBe(UNDO_SEVERANCE);
  });
});

describe("a dismissal only ever speaks for the offer it names", () => {
  it("clears the offer it names", () => {
    const raised = raiseAction("a1", { title: "Severance", undo: UNDO_SEVERANCE });
    expect(dismissAction(raised, "a1")).toEqual(NO_ACTION_TOAST);
  });

  it("leaves a newer offer standing against an older offer's id", () => {
    const first = raiseAction("a1", { title: "Severance", undo: UNDO_SEVERANCE });
    const second = raiseAction("a2", { title: "Fargo", undo: UNDO_FARGO });

    const afterStaleDismissal = dismissAction(second, first.offer!.id);

    expect(afterStaleDismissal).toBe(second);
    expect(afterStaleDismissal.offer?.title).toBe("Fargo");
  });

  it("ignores a dismissal once nothing is showing", () => {
    expect(dismissAction(NO_ACTION_TOAST, "a1")).toBe(NO_ACTION_TOAST);
  });
});

describe("the resting state", () => {
  it("shows nothing", () => {
    const state: ActionToastState = NO_ACTION_TOAST;
    expect(state.offer).toBeNull();
  });
});

describe("a second action — issue #357", () => {
  /**
   * Marking one episode with unwatched episodes before it offers to mark those too, on the
   * same toast, instead of a separate *mark up to* control on every row.
   */
  it("hands back the second action it was given, unchanged", () => {
    const also = { count: () => 3, subscribe: () => () => {}, run: () => {} };
    const state = raiseAction("a", {
      title: "Severance",
      episode: "Season 2, Episode 4",
      undo: () => {},
      also,
    });

    expect(state.offer?.also).toBe(also);
  });

  it("draws the second action beside Undo, and only when there is one", () => {
    actionToasts.begin().show({
      title: "Severance",
      undo: () => {},
      also: { count: () => 3, subscribe: () => () => {}, run: () => {} },
    });
    const withAlso = renderToStaticMarkup(createElement(ActionToasts));

    expect(withAlso).toContain(">Undo<");
    expect(withAlso).toContain(">Also mark 3 earlier<");

    actionToasts.begin().show({ title: "Severance", undo: () => {} });
    const without = renderToStaticMarkup(createElement(ActionToasts));

    expect(without.match(/>Undo</g)).toHaveLength(1);
    expect(without).not.toContain("Also mark");
  });

  it("announces only the current offer after replacing a visible one, and once that it can be undone", () => {
    actionToasts.begin().show({ title: "Fargo", undo: UNDO_FARGO });
    expect(renderToStaticMarkup(createElement(ActionToasts))).toContain("Fargo");

    actionToasts.begin().show({ title: "Severance", undo: UNDO_SEVERANCE });
    const markup = renderToStaticMarkup(createElement(ActionToasts));
    expect(markup).not.toContain("Fargo");
    expect(markup.match(/role="status"/g)).toHaveLength(1);
    expect(markup).toMatch(/role="status"[^>]*><span>Severance\. Watched\. You can undo this\.<\/span>/);
    expect(markup.match(/You can undo this/g)).toHaveLength(1);
    expect(markup.match(/data-undo-bar=/g)).toHaveLength(1);
  });
});

describe("what the toast says — issue #357", () => {
  it.each([
    ["Taken off Comfort shows.", "Severance. Taken off Comfort shows. You can undo this."],
    ["4 episodes marked", "Severance. 4 episodes marked. You can undo this."],
  ])("tells a screen reader that %s can be undone, in sentences", (message, spoken) => {
    actionToasts.begin().show({ title: "Severance", message, undo: () => {} });
    expect(renderToStaticMarkup(createElement(ActionToasts))).toContain(`<span>${spoken}</span>`);
  });

  it("says Watched unless the write says something else", () => {
    actionToasts.begin().show({ title: "Severance", undo: () => {} });
    expect(shown().line).toBe("Watched");

    actionToasts.begin().show({ title: "Severance", message: "Taken off Comfort shows.", undo: () => {} });
    expect(shown().line).toBe("Taken off Comfort shows");
  });
});

/** The message as drawn: its two lines, its picture, and the line that shows its time. */
function shown() {
  const markup = renderToStaticMarkup(createElement(ActionToasts));
  const [title, line] = [...markup.matchAll(/<p class="truncate[^"]*">([^<]*)<\/p>/g)].map((one) => one[1]);
  return {
    markup,
    title,
    line,
    picture: markup.match(/<img[^>]*src="([^"]*)"/)?.[1] ?? null,
    time: markup.match(/<span[^>]*data-undo-time[^>]*>/)?.[0] ?? null,
  };
}

describe("one row: the poster, the title and what happened — issue #857", () => {
  it.each([
    ["an episode", { code: "S2 E2", episode: "Season 2, Episode 2 — Pasta" }, "Watched · S2 E2"],
    ["a special", { code: "Specials E3" }, "Watched · Specials E3"],
    ["a film", {}, "Watched"],
    ["Not tonight", { message: "Put away until tomorrow." }, "Put away until tomorrow"],
    ["a title taken off a list", { message: "Taken off Halloween." }, "Taken off Halloween"],
    ["a painted stroke", { message: "4 episodes marked" }, "4 episodes marked"],
  ])("says of %s what happened, without a full stop", (_, offer, line) => {
    actionToasts.begin().show({ title: "The Bear", ...offer, undo: () => {} });
    expect(shown()).toMatchObject({ title: "The Bear", line });
  });

  it("keeps the episode in full for a screen reader, and hides the two lines from it", () => {
    actionToasts.begin().show({
      title: "The Bear",
      episode: "Season 2, Episode 2 — Pasta",
      code: "S2 E2",
      undo: () => {},
    });
    const { markup } = shown();

    expect(markup).toContain(
      "<span>The Bear. Season 2, Episode 2 — Pasta. Watched. You can undo this.</span>",
    );
    expect(markup).toMatch(/<div aria-hidden="true"[^>]*><p class="truncate[^"]*">The Bear</);
  });

  it("draws the offer's poster, and no picture for a title with none", () => {
    actionToasts.begin().show({ title: "The Bear", posterPath: "/bear.jpg", undo: () => {} });
    expect(shown().picture).toBe("https://image.tmdb.org/t/p/w92/bear.jpg");

    for (const posterPath of [null, undefined, ""]) {
      actionToasts.begin().show({ title: "The Bear", posterPath, undo: () => {} });
      expect(shown().picture).toBeNull();
    }
  });

  it("runs its line out in the time the store counts, hidden from a screen reader", () => {
    vi.useFakeTimers();
    try {
      actionToasts.begin().show({ title: "The Bear", undo: () => {} });
      const { time } = shown();
      expect(time).toContain('aria-hidden="true"');
      const runs = Number(time!.match(/animation-duration:(\d+)ms/)![1]);

      vi.advanceTimersByTime(runs - 1);
      expect(actionToasts.get().offer?.title).toBe("The Bear");
      vi.advanceTimersByTime(1);
      expect(actionToasts.get().offer).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
