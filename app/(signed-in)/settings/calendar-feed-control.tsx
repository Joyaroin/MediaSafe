"use client";

import { useEffect, useRef, useState } from "react";

import { PLAIN_BUTTON, SECONDARY_BUTTON_COMPACT } from "@/app/buttons";
import { IN_FLIGHT_FOCUSABLE } from "@/app/button-states";
import { newestChanges, type Answer, type Change, type Visit } from "@/errors/newest-change";
import { referenceFor } from "@/errors/reference";
import { rethrowFromWrite } from "@/errors/signed-out";
import { calendarFeedLinkAction, renewCalendarFeedAction } from "./calendar-feed-actions";
import { SETTING, SETTING_HELP, SETTING_LABEL } from "./settings-group";

/**
 * The calendar feed's link — issue #366, in Settings' Data section.
 *
 * No link until the reader asks for one: the feed is a secret, and a secret nobody wanted is
 * one more thing that can leak. Once made, the URL is printed whole (selectable, for the
 * reader whose browser refuses the clipboard), with *Copy link* and *Make a new link*.
 *
 * A failed make raises the persistent toast with this control's name in the title slot,
 * the shape every Settings write uses (`sign-out-other-devices-button.tsx` argues it). The
 * old link is untouched when that happens, so the printed URL stays as it was. Making the
 * first link and making a new one share one message, which outlasts this control:
 * `errors/newest-change.ts` says which of the two it holds and which answer counts.
 *
 * Charcoal (issue #405): *Copy link* is quiet and *Make a new link* plain — not the
 * hairline-outlined button the board drew, which is not one of the five treatments
 * (handoff §4). *Make a calendar link* is quiet too: Settings has no filled button.
 *
 * **Focus stays with the reader.** While a write runs the buttons carry `aria-disabled` and
 * ignore presses, rather than `disabled`: Chromium blurs a focused button that becomes
 * disabled. *Make a calendar link* is unmounted when the first link lands, so focus goes
 * to *Copy link*, its neighbour in the pair that replaces it — but only if focus was still
 * on *Make a calendar link*; a reader who has moved on is not pulled back.
 *
 * **The link is a private token.** Never print a real one in a screenshot, a fixture or a
 * log — the tests render this with a placeholder.
 */
export function CalendarFeedControl({ url: initialUrl }: { readonly url: string | null }) {
  const [url, setUrl] = useState(initialUrl);
  const [inFlight, setInFlight] = useState(false);
  // How a copy went, and of which link: it says nothing about the one that replaces it.
  const [copied, setCopied] = useState<{ link: string; how: "copied" | "refused" } | null>(null);
  const [renewed, setRenewed] = useState(false);
  const makeRef = useRef<HTMLButtonElement | null>(null);
  const copyRef = useRef<HTMLButtonElement | null>(null);
  const focusCopy = useRef(false);
  // The link the server is known to hold, and the one drawn.
  const held = useRef(initialUrl);
  const shown = useRef(initialUrl);
  const visit = useRef<Visit<string> | null>(null);

  useEffect(() => {
    const arrived = newestChanges.arrive<string>("calendar-feed", {
      saving: (messages) => {
        setInFlight(messages.length > 0);
        if (messages.length === 0) return;
        setCopied(null);
        setRenewed(false);
      },
      holds: (link) => {
        held.current = link;
      },
      draw: () => {
        const link = held.current;
        if (link === null || link === shown.current) return;
        focusCopy.current =
          makeRef.current !== null && document.activeElement === makeRef.current;
        setRenewed(shown.current !== null);
        shown.current = link;
        setUrl(link);
      },
    });
    visit.current = arrived;
    return arrived.leave;
  }, []);

  // Runs after the first link is drawn, when *Copy link* exists to take the focus.
  useEffect(() => {
    if (url !== null && focusCopy.current) {
      focusCopy.current = false;
      copyRef.current?.focus();
    }
  }, [url]);

  const copy = copied !== null && copied.link === url ? copied.how : "idle";

  function change(ask: typeof renewCalendarFeedAction): void {
    void visit.current?.ask(changeOf(ask));
  }

  async function copyLink(link: string): Promise<void> {
    try {
      await navigator.clipboard.writeText(link);
      setCopied({ link, how: "copied" });
    } catch {
      // Not a lost write and not a failed read: the link is on screen, selectable, and the
      // sentence below says to copy it by hand.
      setCopied({ link, how: "refused" });
    }
  }

  return (
    <div className={SETTING}>
      <span className={SETTING_LABEL}>Calendar</span>

      <p className={SETTING_HELP}>
        Subscribe to this link in your calendar app to see upcoming episodes and film release
        days from your library. Anyone with the link can see them, so keep it to yourself.
      </p>

      {url === null ? (
        <button
          type="button"
          ref={makeRef}
          onClick={() => {
            if (!inFlight) change(calendarFeedLinkAction);
          }}
          aria-disabled={inFlight}
          className={`${SECONDARY_BUTTON_COMPACT} ${IN_FLIGHT_FOCUSABLE} mt-1 w-full`}
        >
          {inFlight ? "Making a link" : "Make a calendar link"}
        </button>
      ) : (
        <>
          <p
            className="mt-1 max-w-full break-all rounded-[var(--radius-5)] bg-ground px-3.5 py-3 text-meta leading-snug text-text select-all hair-line"
            data-testid="calendar-feed-url"
          >
            {url}
          </p>

          <div className="flex gap-2">
            <button
              type="button"
              ref={copyRef}
              onClick={() => {
                if (!inFlight) void copyLink(url);
              }}
              aria-disabled={inFlight}
              className={`${SECONDARY_BUTTON_COMPACT} ${IN_FLIGHT_FOCUSABLE} flex-1`}
            >
              {copy === "copied" ? "Copied" : "Copy link"}
            </button>

            <button
              type="button"
              onClick={() => {
                if (!inFlight) change(renewCalendarFeedAction);
              }}
              aria-disabled={inFlight}
              className={`${PLAIN_BUTTON} ${IN_FLIGHT_FOCUSABLE} flex-1`}
            >
              {inFlight ? "Making a new link" : "Make a new link"}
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
            Making a new link stops the old one working everywhere it was added.
          </p>

          <p className={SETTING_HELP}>
            On Android, add the link once in Google Calendar on the web: Other calendars, then
            From URL. It then shows on your phone. The Android app can&apos;t add a link itself.
          </p>
        </>
      )}
    </div>
  );
}

/**
 * `ask` is *Make a calendar link*'s action, which keeps a link that stands, or *Make a new
 * link*'s, which replaces it. A retry asks the newest one asked. Made outside the control, as
 * `errors/newest-change.ts` asks.
 */
function changeOf(ask: typeof renewCalendarFeedAction): Change<string> {
  return {
    message: "calendar-feed",
    title: "Calendar link",
    send: () => write(ask),
  };
}

async function write(ask: typeof renewCalendarFeedAction): Promise<Answer<string>> {
  const outcome = await ask().catch((error: unknown) => {
    rethrowFromWrite(error);
    return { ok: false, reference: referenceFor(error) } as const;
  });

  return outcome.ok ? { ok: true, value: outcome.url } : outcome;
}
