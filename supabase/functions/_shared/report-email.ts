export type PendingReport = {
  created_at: string;
  id: string;
  reason: string;
  reported_user_id: string;
};

type ReportStore = {
  listPending: () => Promise<PendingReport[]>;
  markSent: (ids: string[]) => Promise<void>;
};

/**
 * The email names each report by id only. What people wrote and who they are
 * stays in the database, because the email passes through a mail provider.
 */
export function buildReportEmail(reports: PendingReport[]) {
  const count = reports.length === 1 ? "1 new report" : `${reports.length} new reports`;
  const lines = reports.map(
    (report) =>
      `${report.created_at}  ${report.reason}\n  report ${report.id}\n  about user ${report.reported_user_id}`,
  );

  return {
    subject: `AddOne: ${count} to review within 24 hours`,
    textContent: [
      `${count} in the community.`,
      "",
      ...lines,
      "",
      "Read the details in the Supabase SQL editor:",
      "select * from public.user_reports where status = 'open' order by created_at;",
      "",
      "What to do next: Docs/ops/ugc-moderation-runbook.md",
    ].join("\n"),
  };
}

/** Reports stay pending when the email fails, so the next hourly run tries again. */
export async function sendPendingReports(
  store: ReportStore,
  sendEmail: (email: { subject: string; textContent: string }) => Promise<unknown>,
) {
  const reports = await store.listPending();
  if (reports.length === 0) {
    return { sent: 0 };
  }

  await sendEmail(buildReportEmail(reports));
  await store.markSent(reports.map((report) => report.id));
  return { sent: reports.length };
}
