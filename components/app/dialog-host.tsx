import { type Href, useRouter } from "expo-router";
import { useEffect } from "react";

import { untilSheetLeft, useDialogStore } from "@/lib/dialog";

import { ToastHost } from "./toast-host";

/** Opens the native sheet (app/dialog.tsx) for each question, one after the other. */
export function DialogHost() {
  const router = useRouter();
  const current = useDialogStore((state) => state.queue[0]?.id ?? null);
  useEffect(() => {
    if (current === null) return;
    const timer = setTimeout(() => router.push("/dialog" as Href), untilSheetLeft());
    return () => clearTimeout(timer);
  }, [current, router]);
  return <ToastHost />;
}
