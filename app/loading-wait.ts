import { DESTINATIONS } from "./destinations";

export const LOADING_WAIT_MS = 300;

type Schedule = (callback: () => void, delay: number) => unknown;

let pending: { tab: string; ready: Promise<void> } | null = null;

export function loadingWaitFor(tab: string): Promise<void> | null {
  return pending?.tab === tab ? pending.ready : null;
}

/** Called for each navigation, with pathnames so changes within one tab keep their own loading. */
export function startLoadingWait(
  from: string,
  to: string,
  type: "push" | "replace" | "traverse",
  schedule: Schedule = setTimeout,
): void {
  pending = null;
  if (type === "traverse" || from === to || !DESTINATIONS.some(({ href }) => href === to)) return;

  pending = {
    tab: to,
    ready: new Promise<void>((resolve) => {
      schedule(resolve, LOADING_WAIT_MS);
    }),
  };
}
