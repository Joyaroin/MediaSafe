"use client";

import { useRouter } from "next/navigation";

import { startUpNextOver } from "@/app/restoration-memory";

/** Starts Tonight over after the shared tab navigation has accepted a re-press. */
export function useUpNextRepress(): () => void {
  const router = useRouter();

  return () => {
    startUpNextOver();
    router.refresh();
    window.scrollTo({ top: 0 });
  };
}
