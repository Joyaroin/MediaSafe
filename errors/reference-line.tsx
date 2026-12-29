"use client";

import { useState } from "react";

/**
 * The reference id, as it appears on screen.
 *
 * The States register allows one technical string in the whole application and
 * this is it, so it is set the way a printed reference number is set: dim, tabular, and
 * away from the sentences. `data-numeric` turns on `tabular-nums` (globals.css), which is
 * what makes a 32-character hex id readable back over a message a digit at a time.
 *
 * It is copyable because the alternative on a phone is selecting 32 characters by hand,
 * and the phone is the surface this product is used on. It is a plain button — text alone,
 * with a copy icon to say it is one. The line draws as tall as its words, and the button's
 * target is stretched past them by the `before:` box, so the panel it sits in does not grow.
 */
export function ReferenceLine({ reference }: { reference: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    // A refusal here is not worth a word to the reader: the id is on screen and can still
    // be selected. `navigator.clipboard` is absent over plain HTTP and can be denied.
    try {
      await navigator.clipboard.writeText(reference);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <p className="code-line text-dim">
      <button
        type="button"
        onClick={copy}
        // `text-left` because the id wraps on a phone, and a wrapped centred id is
        // harder to read back than a wrapped ragged-right one.
        className="relative inline-flex items-center gap-1.5 rounded-[var(--radius-1)] text-left transition-colors duration-[var(--dur-fast)] before:absolute before:inset-x-0 before:-inset-y-3 before:content-[''] hover:text-text"
        data-numeric
      >
        <span className="min-w-0 wrap-anywhere">Reference {reference}</span>
        <CopyIcon />
      </button>
      {copied ? <span className="ml-2">Copied</span> : null}
    </p>
  );
}

/** Two sheets, one over the other: the usual *copy* mark. Decorative — the words are the name. */
function CopyIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-3.5 w-3.5 shrink-0"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1" />
    </svg>
  );
}
