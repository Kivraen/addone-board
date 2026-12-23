import { router, type Href } from "expo-router";

import { showDialog } from "@/lib/dialog";
import { failures } from "@/lib/observability";

/** Something failed that should have worked: says so, and offers to report it with this error. */
export function showProblem(title: string, message: string, error: unknown) {
  failures.note(error, "dialog");
  showDialog(title, message, [
    { text: "OK" },
    { text: "Report a problem", onPress: () => router.push("/report-problem" as Href) },
  ]);
}
