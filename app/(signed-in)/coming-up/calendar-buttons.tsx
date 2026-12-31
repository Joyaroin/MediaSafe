"use client";

import { useRef, useState } from "react";

import { IN_FLIGHT_FOCUSABLE } from "@/app/button-states";
import { referenceFor } from "@/errors/reference";
import { rethrowFromWrite } from "@/errors/signed-out";
import { writeFailures, type WriteFailureHandle } from "@/errors/write-failure";
import { calendarFeedLinkAction } from "../settings/calendar-feed-actions";
import { ADD_LABEL, CALENDAR_BUTTON, CALENDAR_ROW, COPY_LABEL } from "./calendar-shape";

/**
 * *Add to my calendar* and *Copy link* under Coming up's heading (spec #722, section 12;
 * issue #777).
 *
 * **Neither replaces a link, and this holds none.** Every press asks the server for the one
 * that stands (`calendarFeedLinkAction`), so a page left open after *Make a new link* can't
 * hand over a dead address. The one exception is a link the browser refused to copy: it is
 * shown to select, as that press's answer, and goes at the next press.
 *
 * While one is being answered both ignore presses, with `aria-disabled` rather than
 * `disabled` so the focus stays. A failure raises the persistent message Settings raises.
 *
 * **The link is a private token.** It is never logged or reported from here.
 */
export function CalendarButtons() {
  const [asking, setAsking] = useState(false);
  const [copied, setCopied] = useState(false);
  const [warned, setWarned] = useState(false);
  const [added, setAdded] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  /** Read by a press, which can come twice before `asking` is drawn. */
  const busy = useRef(false);
  const lost = useRef<Press>("add");
  const raised = useRef<WriteFailureHandle | null>(null);
  const place = useRef<HTMLDivElement | null>(null);

  async function press(kind: Press): Promise<void> {
    if (busy.current) return;
    busy.current = true;
    setAsking(true);
    setCopied(false);
    setRefused(null);

    const answer = calendarFeedLinkAction().catch((error: unknown) => {
      rethrowFromWrite(error);
      return { ok: false, reference: referenceFor(error) } as const;
    });
    // Before anything is awaited: Safari lets the clipboard be written inside the press only.
    const copying =
      kind === "copy"
        ? copyWhenKnown(
            answer.then((outcome) => {
              if (!outcome.ok) throw new Error("There is no link to copy.");
              return outcome.url;
            }),
          ).then(
            () => true,
            () => false,
          )
        : null;

    try {
      const outcome = await answer;

      if (!outcome.ok) {
        lost.current = kind;
        if (raised.current?.standing()) return;
        raised.current = writeFailures.raise({
          title: "Calendar link",
          reference: outcome.reference,
          retry: () => void press(lost.current),
        });
        return;
      }

      if (copying === null) {
        setAdded(true);
        // Asks the device's calendar app to subscribe.
        window.location.assign(outcome.url.replace(/^https?:/i, "webcal:"));
      } else if (await copying) {
        setCopied(true);
        setWarned(true);
      } else {
        // Pressed from the message after the reader left this screen, there is nowhere to
        // show the link, so the message stays.
        if (place.current === null) return;
        setWarned(false);
        setRefused(outcome.url);
      }

      raised.current?.resolve();
      raised.current = null;
    } finally {
      busy.current = false;
      setAsking(false);
    }
  }

  return (
    <div ref={place}>
      <div className={CALENDAR_ROW}>
        <button
          type="button"
          onClick={() => void press("add")}
          aria-disabled={asking}
          className={`${CALENDAR_BUTTON} ${IN_FLIGHT_FOCUSABLE}`}
        >
          {ADD_LABEL}
        </button>

        <button
          type="button"
          onClick={() => void press("copy")}
          aria-disabled={asking}
          className={`${CALENDAR_BUTTON} ${IN_FLIGHT_FOCUSABLE}`}
        >
          {/* *Copy link* keeps its room under *Copied*, so neither button changes size. */}
          <span className="grid justify-items-center">
            <span className={`col-start-1 row-start-1 ${copied ? "invisible" : ""}`}>
              {COPY_LABEL}
            </span>
            {copied ? <span className="col-start-1 row-start-1">Copied</span> : null}
          </span>
        </button>
      </div>

      {/* The sentences are announced and the link is not, as in Settings, so it stands between
          two live regions. Both are always here: one that arrives with its words may say nothing. */}
      <div className="px-gutter text-meta text-dim lg:max-w-3xl">
        <div aria-live="polite">
          {added ? (
            <p className="pt-2">
              Nothing opened? Copy the link and add it in your calendar app. On Android, add it in
              Google Calendar on the web.
            </p>
          ) : null}

          {warned ? (
            <p className="pt-2">
              {copied ? <span className="sr-only">Copied. </span> : null}
              Anyone with this link can see your dates, so keep it to yourself.
            </p>
          ) : null}
        </div>

        {refused !== null ? (
          <p
            className="mt-2 max-w-full break-all rounded-[var(--radius-5)] bg-ground px-3.5 py-3 leading-snug text-text select-all hair-line"
            data-testid="coming-up-calendar-link"
          >
            {refused}
          </p>
        ) : null}

        <div aria-live="polite">
          {refused !== null ? (
            <p className="pt-2">
              This browser wouldn&apos;t copy it. Select the link and copy it yourself.
            </p>
          ) : null}
        </div>
      </div>
    </div>
  );
}

type Press = "add" | "copy";

/**
 * Copies a link still on its way. The clipboard is given a promise of the text, and is called
 * before anything is awaited, which is what Safari asks of a press.
 */
async function copyWhenKnown(link: Promise<string>): Promise<void> {
  const text = link.then((url) => new Blob([url], { type: "text/plain" }));
  // Its failure is `link`'s, which the press hears of by itself; a clipboard that throws
  // before reading it would leave it unhandled.
  text.catch(() => undefined);

  try {
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);
  } catch {
    // A browser with no `ClipboardItem`, or one that takes no promise in it.
    await navigator.clipboard.writeText(await link);
  }
}
