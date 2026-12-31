"use client";

import { useEffect, useRef, useState } from "react";

import { PLAIN_BUTTON, SECONDARY_BUTTON_COMPACT } from "@/app/buttons";
import { IN_FLIGHT_FOCUSABLE } from "@/app/button-states";
import { newestChanges, type Answer, type Change, type Visit } from "@/errors/newest-change";
import { referenceFor } from "@/errors/reference";
import { rethrowFromWrite } from "@/errors/signed-out";
import {
  renewLastWatchedAction,
  switchOffLastWatchedAction,
  switchOnLastWatchedAction,
} from "./last-watched-actions";
import { SETTING, SETTING_HELP, SETTING_LABEL } from "./settings-group";

type What = "on" | "off" | "renew";

/** On and off undo each other, so they share a toast; a new link has its own. */
type Slot = "switch" | "renew";

const slotOf = (what: What): Slot => (what === "renew" ? "renew" : "switch");

const TOAST_TITLE: Record<Slot, string> = {
  switch: "Last watched link",
  renew: "New last watched link",
};

/** What each change's answer tells: whether sharing is on, and which link. */
const TELLS: Record<What, readonly ("switch" | "link")[]> = {
  on: ["switch", "link"],
  off: ["switch"],
  renew: ["link"],
};

/**
 * *Share my last watched title* — issue #530, in Settings' Data section beside the calendar
 * feed, and drawn the way it is: a Label, a line of help, then the link with *Copy link*
 * and *Make a new link*. Off for everyone until they switch it on.
 *
 * - **On** shows the link (printed whole and selectable, with *Copy link*). **Off** hides
 *   it, and the link stops answering. **On again** brings the same link back, because the
 *   server keeps the token while sharing is off. **Make a new link** replaces it, and the
 *   old one never answers again.
 * - The page hands in the link for a reader who already shares, and `null` for one who
 *   doesn't. This control never holds a link while off: a hidden secret is not one the
 *   page should be carrying.
 * - A lost write raises the persistent toast once per lost write, and leaves the row as it
 *   was: a switch that failed to flip is still shown as it was, never as done. The toast's
 *   retry repeats the change that was lost.
 * - **Three writes, two messages.** On and off are inverses, so they share one toast
 *   (*Last watched link*): either one landing makes the other's failure moot, as it does for
 *   *Stop watching* and *Pick it up again* in `watch-marks.ts`. A new link is not their inverse — an off does
 *   not replace a link — so it has its own (*New last watched link*), which only a new link
 *   landing clears and which an off neither clears nor suppresses. The same reasoning as
 *   `add-to-list-control.tsx`: writes that are not each other's undo do not share a message.
 *   Which message's change is running is tracked too, so *Making a new link* is only ever
 *   said while a new link is being made.
 * - The messages outlast this control, and `errors/newest-change.ts` says which change each
 *   holds and which answer counts. A new link's answer tells nothing about on or off, and an
 *   off's nothing about the link, so each is taken from whoever told it last.
 *
 * **Focus stays on the pressed control.** While a write runs the buttons carry
 * `aria-disabled` and ignore presses, rather than `disabled`: Chromium blurs a focused
 * button that becomes disabled, which sent a keyboard reader back to the top of the page.
 * Switching off unmounts *Copy link* and *Make a new link*, but focus is on the switch,
 * which stays, so nothing needs to move.
 *
 * **The link is a private token.** Never print a real one in a screenshot, a fixture or a
 * log — the tests render this with a placeholder.
 */
export function LastWatchedControl({ url: initialUrl }: { readonly url: string | null }) {
  const [url, setUrl] = useState(initialUrl);
  // Which messages' changes are running, so a label can name the one that is.
  const [saving, setSaving] = useState<readonly string[]>([]);
  // How a copy went, and of which link: it says nothing about the one that replaces it.
  const [copied, setCopied] = useState<{ link: string; how: "copied" | "refused" } | null>(null);
  const [renewed, setRenewed] = useState(false);
  // What the server is known to hold, and whether a new link is still to be said.
  const server = useRef({ on: initialUrl !== null, link: initialUrl });
  const fresh = useRef(false);
  const visit = useRef<Visit<string | null> | null>(null);

  useEffect(() => {
    const arrived = newestChanges.arrive<string | null>("last-watched", {
      saving: (messages) => {
        setSaving(messages);
        if (messages.length === 0) return;
        setCopied(null);
        setRenewed(false);
      },
      holds: (link, news) => {
        if (news.includes("switch")) server.current.on = link !== null;
        if (!news.includes("link")) return;
        server.current.link = link;
        // A link told without the switch is a new one.
        fresh.current = !news.includes("switch");
      },
      draw: () => {
        // No link is kept while sharing is off.
        if (!server.current.on) server.current.link = null;
        setUrl(server.current.link);
        setRenewed(fresh.current);
        fresh.current = false;
      },
    });
    visit.current = arrived;
    return arrived.leave;
  }, []);

  const on = url !== null;
  const busy = saving.length > 0;
  const copy = copied !== null && copied.link === url ? copied.how : "idle";

  function change(what: What): void {
    void visit.current?.ask(changeOf(what));
  }

  async function copyLink(link: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      setCopied({ link, how: "copied" });
    } catch {
      // Not a lost write: the link is on screen, selectable, and the sentence below says
      // to copy it by hand.
      setCopied({ link, how: "refused" });
    }
  }

  return (
    <div className={SETTING}>
      <span className={SETTING_LABEL}>Last watched</span>

      <p className={SETTING_HELP}>
        Share the title of the last thing you watched. Anyone with the link can see that title
        and nothing else. It is off until you switch it on.
      </p>

      <button
        type="button"
        role="switch"
        aria-checked={on}
        onClick={() => {
          if (!busy) change(on ? "off" : "on");
        }}
        aria-disabled={busy}
        className={`${SECONDARY_BUTTON_COMPACT} ${IN_FLIGHT_FOCUSABLE} w-full`}
      >
        {on ? "Sharing is on. Switch off" : "Sharing is off. Switch on"}
      </button>

      {url === null ? null : (
        <>
          <p
            className="mt-1 max-w-full break-all rounded-[var(--radius-5)] bg-ground px-3.5 py-3 text-meta leading-snug text-text select-all hair-line"
            data-testid="last-watched-url"
          >
            {url}
          </p>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                if (!busy) void copyLink(url);
              }}
              aria-disabled={busy}
              className={`${SECONDARY_BUTTON_COMPACT} ${IN_FLIGHT_FOCUSABLE} flex-1`}
            >
              {copy === "copied" ? "Copied" : "Copy link"}
            </button>

            <button
              type="button"
              onClick={() => {
                if (!busy) change("renew");
              }}
              aria-disabled={busy}
              className={`${PLAIN_BUTTON} ${IN_FLIGHT_FOCUSABLE} flex-1`}
            >
              {saving.includes("renew") ? "Making a new link" : "Make a new link"}
            </button>
          </div>

          <p aria-live="polite" className="text-meta text-dim">
            {copy === "refused"
              ? "This browser wouldn't copy it. Select the link and copy it yourself."
              : renewed
                ? "New link made. The old one no longer works."
                : null}
          </p>

          <p className={SETTING_HELP}>
            Switching off stops the link working until you switch on again, and the same link
            comes back. Making a new link stops the old one working for good.
          </p>
        </>
      )}
    </div>
  );
}

/** Made outside the control, as `errors/newest-change.ts` asks. */
function changeOf(what: What): Change<string | null> {
  const slot = slotOf(what);
  return {
    message: slot,
    title: TOAST_TITLE[slot],
    tells: TELLS[what],
    send: () => write(what),
  };
}

async function write(what: What): Promise<Answer<string | null>> {
  const asked =
    what === "on"
      ? switchOnLastWatchedAction()
      : what === "off"
        ? switchOffLastWatchedAction().then((done) =>
            done.ok ? ({ ok: true, url: null } as const) : done,
          )
        : renewLastWatchedAction();
  const outcome = await asked.catch((error: unknown) => {
    rethrowFromWrite(error);
    return { ok: false, reference: referenceFor(error) } as const;
  });

  return outcome.ok ? { ok: true, value: outcome.url } : outcome;
}
