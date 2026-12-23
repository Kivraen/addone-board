import { type Href, useRouter } from "expo-router";
import { useEffect, useRef } from "react";

import { useDialogStore } from "@/lib/dialog";

import { ToastHost } from "./toast-host";

// iOS presents nothing new while a sheet is still on its way out.
const AFTER_CLOSE_MS = 450;

/** Opens the native sheet (app/dialog.tsx) for each question, one after the other. */
export function DialogHost() {
  const router = useRouter();
  const current = useDialogStore((state) => state.queue[0]?.id ?? null);
  const closedAt = useRef(0);
  useEffect(() => {
    if (current === null) return;
    const wait = Math.max(0, closedAt.current + AFTER_CLOSE_MS - Date.now());
    const timer = setTimeout(() => router.push("/dialog" as Href), wait);
    return () => {
      clearTimeout(timer);
      closedAt.current = Date.now();
    };
  }, [current, router]);
  return <ToastHost />;
}
