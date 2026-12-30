"use client";

import { useEffect } from "react";

import { takeLostChange } from "./signed-out";
import { writeFailures } from "./write-failure";

/**
 * Says a change was lost to a reader sign-in sent straight on, because they had signed in
 * again elsewhere by the time they reached it — issue #697. It draws nothing: the toast is
 * the app's own. Which title it was is not known here, so it says that much and offers no
 * retry.
 */
export function LostChangeToast() {
  useEffect(() => {
    if (takeLostChange()) writeFailures.raise({ title: "Your last change", reference: null });
  }, []);

  return null;
}
