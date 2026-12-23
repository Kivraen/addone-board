// Errors the app catches and shows. Each is remembered for "Report a problem", and sent
// to the crash reporter unless it is part of normal use. Pure: tested in
// tests/problem-report.test.mjs.

import type { CrashReporter } from "./crash-reporter-core.ts";
import { isExpectedFailure, messageOf, redactText } from "./privacy-core.ts";

export interface LastFailure {
  at: number;
  message: string;
  screen: string;
}

const SAME_ERROR_PAUSE_MS = 10 * 60_000;
// One phone in a loop must not use up everyone's monthly allowance.
const MOST_PER_START = 20;
const REMEMBERED_MS = 30 * 60_000;

export function createFailureLog(reporter: Pick<CrashReporter, "captureHandledException">, now: () => number = Date.now) {
  let screen = "start";
  let last: LastFailure | null = null;
  let sent = 0;
  const sentAt = new Map<string, number>();

  return {
    /** The route's pattern, such as "devices/[deviceId]/history", never its address. */
    setScreen(next: string) {
      screen = next || "start";
    },
    note(error: unknown, area: string) {
      const message = redactText(messageOf(error), 300);
      last = { at: now(), message, screen };
      if (isExpectedFailure(error) || sent >= MOST_PER_START) return;
      // By its words only: one failure can pass here twice, from the save and from the dialog.
      const before = sentAt.get(message);
      if (before !== undefined && now() - before < SAME_ERROR_PAUSE_MS) return;
      sentAt.set(message, now());
      sent += 1;
      reporter.captureHandledException(error instanceof Error ? error : new Error(message), { area, extra: { screen } });
    },
    last(): LastFailure | null {
      return last && now() - last.at < REMEMBERED_MS ? last : null;
    },
    /** At a sign-out: the next person's report must not hold this one's error. */
    clear() {
      last = null;
    },
  };
}
