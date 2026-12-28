export type ProblemReport = {
  created_at: string;
  details: Record<string, string> | null;
  id: string;
  message: string;
  tries: number;
  user_id: string;
};

type ProblemStore = {
  /** Writes the try down. False when another run was faster: that one sends the mail. */
  countTry: (id: string, tries: number) => Promise<boolean>;
  emailOf: (userId: string) => Promise<string | null>;
  listPending: () => Promise<ProblemReport[]>;
  markSent: (id: string) => Promise<void>;
};

export type ProblemEmail = { replyTo?: { email: string }; subject: string; textContent: string };

const LABELS: [string, string][] = [
  ["app", "App"],
  ["device", "Device"],
  ["screen", "Screen of the last error"],
  ["last_error", "Last error"],
  ["boards", "Boards"],
];

/** Unlike a report about a person, this one is only useful with what was written. */
export function buildProblemEmail(report: ProblemReport, sender: string | null): ProblemEmail {
  // By whole characters: a cut in the middle of an emoji makes a broken subject.
  const start = Array.from(report.message.replace(/\s+/g, " ").trim());
  const details = LABELS.flatMap(([key, label]) => (report.details?.[key] ? [`${label}: ${report.details[key]}`] : []));
  return {
    // An answer to this mail goes to the person who wrote it.
    ...(sender ? { replyTo: { email: sender } } : {}),
    subject: `AddOne problem report: ${start.length > 60 ? `${start.slice(0, 60).join("")}…` : start.join("")}`,
    textContent: [report.message, "", "--", ...details, `Sent: ${report.created_at}`, `Report: ${report.id}`].join("\n"),
  };
}

/** One mail each. A report whose mail fails goes behind the ones that were tried less, so it never holds them back. */
export async function sendProblemReports(store: ProblemStore, sendEmail: (email: ProblemEmail) => Promise<unknown>) {
  let sent = 0;
  let failed = 0;
  for (const report of await store.listPending()) {
    try {
      // Before the mail, so that a report that breaks the whole run is behind the others too.
      if (!(await store.countTry(report.id, report.tries + 1))) continue;
      await sendEmail(buildProblemEmail(report, await store.emailOf(report.user_id)));
      await store.markSent(report.id);
      sent += 1;
    } catch {
      failed += 1;
    }
  }
  if (failed > 0) throw new Error(`${failed} problem reports were not emailed; ${sent} were.`);
  return { sent };
}
