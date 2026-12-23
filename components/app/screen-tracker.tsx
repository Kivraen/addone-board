import { useSegments } from "expo-router";
import { useEffect } from "react";

import { measureScreen } from "@/lib/measure";
import { failures } from "@/lib/observability";

/** Tells the error log, and in a browser the visit counter, which screen is open: the route's pattern, without ids or names. */
export function ScreenTracker() {
  const screen = (useSegments() as string[]).filter((segment) => !segment.startsWith("(")).join("/") || "home";
  useEffect(() => {
    // The report form and the sheets are not where the problem was.
    if (screen !== "report-problem" && screen !== "dialog") failures.setScreen(screen);
    if (screen !== "dialog") measureScreen(screen);
  }, [screen]);
  return null;
}
