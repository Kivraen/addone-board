// Who the Report screen is about, handed over in memory by the page that
// opened it (a person page, the Blocked card, the Blocked list). Never in the
// URL, and never looked up again: after a block the person can't be read any
// more, and a lookup would spend the search budget (get_community_person).
// Pure: tested in tests/community-rules.test.mjs.

import type { ReportTarget } from "./types";

/** The Report screen's route. It carries nothing about the person. */
export const REPORT_ROUTE = "/community/report";

let current: ReportTarget | null = null;

/** Sets who to report and returns the route to open. */
export function openReportFor(target: ReportTarget) {
  current = { userId: target.userId, displayName: target.displayName, handle: target.handle };
  return REPORT_ROUTE;
}

export function reportTarget(): ReportTarget | null {
  return current;
}

export function clearReportTarget() {
  current = null;
}
