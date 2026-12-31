"use client";

export interface PageAccountBrowser {
  readonly window: EventTarget & {
    readonly localStorage: Pick<Storage, "getItem" | "setItem">;
  };
  readonly document: EventTarget & { readonly visibilityState: string };
  online(): boolean;
  load(): void;
  now(): number;
}

const KEY = "mediasafe:page-account";

export function createPageAccount(browser: PageAccountBrowser) {
  return function open(account: string): () => void {
    browser.window.localStorage.setItem(KEY, account);
    return () => {};
  };
}

/** The app's own, over the browser's. */
export const openPageFor = createPageAccount({
  get window() {
    return window;
  },
  get document() {
    return document;
  },
  online: () => navigator.onLine,
  load: () => window.location.reload(),
  now: () => performance.now(),
});
