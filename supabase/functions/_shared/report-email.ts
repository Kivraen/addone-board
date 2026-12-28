export type PendingReport = {
  created_at: string;
  id: string;
  reason: string;
  reported_user_id: string;
};

/** Someone was hidden without a person looking (community_support_alerts). */
export type PendingHide = {
  created_at: string;
  details: string | null;
  id: number;
  user_id: string;
};

type ReportStore = {
  /** False while another run mails them: a report is marked only after its mail. */
  begin: () => Promise<boolean>;
  end: () => Promise<void>;
  listPending: () => Promise<PendingReport[]>;
  listPendingHides: () => Promise<PendingHide[]>;
  markHidesSent: (ids: number[]) => Promise<void>;
  markSent: (ids: string[]) => Promise<void>;
};

/**
 * The email names each report by id only. What people wrote and who they are
 * stays in the database, because the email passes through a mail provider.
 */
export function buildReportEmail(reports: PendingReport[], hides: PendingHide[] = []) {
  const counts = [
    reports.length ? (reports.length === 1 ? "1 new report" : `${reports.length} new reports`) : "",
    hides.length ? (hides.length === 1 ? "1 person hidden automatically" : `${hides.length} people hidden automatically`) : "",
  ].filter(Boolean);
  const count = counts.join(", ");
  const users = [...new Set([...hides.map((hide) => hide.user_id), ...reports.map((report) => report.reported_user_id)])];

  return {
    subject: `AddOne: ${count} to review within 24 hours`,
    textContent: [
      `${count}.`,
      "",
      ...hides.map((hide) => `${hide.created_at}  hidden automatically: ${hide.details ?? ""}\n  user ${hide.user_id}`),
      ...reports.map(
        (report) => `${report.created_at}  ${report.reason}\n  report ${report.id}\n  about user ${report.reported_user_id}`,
      ),
      "",
      "Read the details in the Supabase SQL editor:",
      "select * from public.user_reports where status = 'open' order by created_at;",
      "",
      "Then, for each person, one of the first two and the last line:",
      ...users.flatMap((user) => [
        "",
        `select public.moderate_community_user('${user}', 'hide');  -- keep hidden`,
        `select public.moderate_community_user('${user}', 'unhide');  -- show again`,
        `select public.moderate_community_user('${user}', 'close_reports');`,
      ]),
      "",
      "More: Docs/ops/ugc-moderation-runbook.md",
    ].join("\n"),
  };
}

/** Both stay pending when the email fails, so the next hourly run tries again. */
export async function sendPendingReports(
  store: ReportStore,
  sendEmail: (email: { subject: string; textContent: string }) => Promise<unknown>,
) {
  if (!(await store.begin())) {
    return { sent: 0, skipped: "another run is not finished" };
  }
  try {
    const [reports, hides] = await Promise.all([store.listPending(), store.listPendingHides()]);
    if (reports.length + hides.length === 0) {
      return { sent: 0 };
    }

    await sendEmail(buildReportEmail(reports, hides));
    if (reports.length) await store.markSent(reports.map((report) => report.id));
    if (hides.length) await store.markHidesSent(hides.map((hide) => hide.id));
    return { sent: reports.length + hides.length };
  } finally {
    // One that can't be ended ends by itself after five minutes.
    await store.end().catch(() => {});
  }
}
