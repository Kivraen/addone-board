// The mails about AddOne itself: something needs a person, someone new joined, and a summary each
// month. Counts and sizes only. Pure: tested in tests/status-email.test.mjs. See Docs/ops/status-mails.md.

export type Figures = {
  /** Habits without a board, and how many more fit under their limit. Missing until their migration is applied. */
  app_habits?: number;
  app_habits_room?: number;
  at: string;
  boards: number;
  boards_seen_7d: number;
  boards_self_built: number;
  boards_used_7d: number;
  commands_stuck: number;
  cron_failures_1d: number | null;
  database_bytes: number;
  file_bytes: number | null;
  mails_failed_1d: number;
  new_board_limit_1d: number;
  people: number;
  people_30d: number;
  people_new: number;
  reports_waiting: number;
  seen_2d: number;
  seen_3h: number;
  self_built_new: number;
  /** People who were mailed a sign-in code in the last day. Missing until its migration is applied. */
  sign_in_mails_1d?: number;
};

/** What the server's own script measured. Sent along with each hourly call. */
export type ServerFigures = {
  at: string;
  certificates?: Record<string, string>;
  disk_used_percent?: number;
  /** What the gateway says of its own two connections: to the boards and to the database. */
  gateway_ok?: boolean;
  memory_free_mb?: number;
};

/** The time of the last checked backup, as the server sends it. A date in the future would hide a backup that stopped. */
export function backupTime(value: unknown, now: number): string | null {
  const at = typeof value === "string" ? Date.parse(value) : NaN;
  return at > 0 && at <= now + HOUR ? new Date(at).toISOString() : null;
}

/** The name under which the server sends the certificate of the boards' connection. */
export const BOARDS_CERTIFICATE = "boards";

export type Probe = { name: string; ok: boolean; why?: string };

export type FixedDate = { action: string; name: string; on: string };

export type Check = {
  action?: string;
  /** Asks for a person at once and again each day, not each week. */
  down?: boolean;
  id: string;
  line: string;
  means?: string;
  state: "ok" | "unknown" | "warn";
  title: string;
};

export type Memory = {
  /** When each open matter was found and last mailed. */
  alerts: Record<string, { mailed_at: string; since: string; title: string }>;
  news_at: string | null;
  news_mailed_at: string | null;
  summary_month: string | null;
};

/** The beginning of each subject stays as it is: Gmail sorts these mails by it (Docs/ops/status-mails.md). */
export type StatusEmail = { htmlContent: string; subject: string; textContent: string };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MB = 1024 * 1024;

const DATABASE_LIMIT_MB = 500;
const DATABASE_WARN_MB = 350;
const FILES_LIMIT_MB = 1024;
const FILES_WARN_MB = 700;
// Leaves room for a few hundred more people while somebody looks.
const APP_HABITS_ROOM_WARN = 0.2;
// Someone who asks for two codes counts once, so it warns early.
const SIGN_IN_MAILS_WARN = 0.6;
const DISK_WARN_PERCENT = 85;
const MEMORY_WARN_MB = 200;
const CERTIFICATE_WARN_DAYS = 21;
// Made by hand, and boards must know the new one before the old one ends.
const BOARDS_CERTIFICATE_WARN_DAYS = 60;
const BACKUP_WARN_DAYS = 2;
const DATE_WARN_DAYS = 30;
const SERVER_SILENT_HOURS = 3;

const ASK_CLAUDE = "Docs/SELF_HOSTING.md has the parts of the server.";

const daysUntil = (date: string, now: number) => Math.floor((Date.parse(date) - now) / DAY);
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
const day = (date: string | number) =>
  new Date(date).toLocaleDateString("en-US", { day: "numeric", month: "long", timeZone: "UTC", year: "numeric" });

export function checkAll(input: {
  backupAt: string | null;
  dates: FixedDate[];
  figures: Figures;
  now: number;
  probes: Probe[];
  server: ServerFigures | null;
  /** How many mails with a code can go out in a day (ADDONE_SIGN_IN_MAILS_PER_DAY). Null when it isn't set. */
  signInMailLimit?: number | null;
}): Check[] {
  const { backupAt, dates, figures, now, probes, server, signInMailLimit } = input;
  const checks: Check[] = [];
  const add = (warn: boolean, check: Omit<Check, "state">) => checks.push({ ...check, state: warn ? "warn" : "ok" });
  const unknown = (id: string, title: string, line: string) => checks.push({ id, line, state: "unknown", title });

  for (const probe of probes) {
    add(!probe.ok, {
      action: ASK_CLAUDE,
      down: true,
      id: `down-${slug(probe.name)}`,
      line: probe.ok ? "Answers." : `Did not answer in three tries (${probe.why ?? "no reason given"}).`,
      means: "People can't use this part until it is back. Boards keep counting days by themselves.",
      title: probe.ok ? probe.name : `${probe.name} is down`,
    });
  }

  const allSilent = figures.seen_2d >= 2 && figures.seen_3h === 0;
  add(allSilent, {
    action: ASK_CLAUDE,
    down: true,
    id: "boards-silent",
    line: allSilent
      ? `${figures.seen_2d} boards were connected in the last 2 days, none in the last 3 hours.`
      : `${figures.seen_3h} connected in the last 3 hours.`,
    means: "One silent board is just unplugged. All at once means that boards can't reach the server.",
    title: allSilent ? "No board is connected" : "Boards reach the server",
  });
  add(figures.commands_stuck > 0, {
    action: ASK_CLAUDE,
    down: true,
    id: "commands-stuck",
    line: figures.commands_stuck > 0 ? `${plural(figures.commands_stuck, "change")} from the app waiting for over an hour, for boards that are online.` : "Nothing is stuck.",
    means: "People change something in the app and their board doesn't follow.",
    title: "App to board",
  });

  const databaseMb = Math.round(figures.database_bytes / MB);
  add(databaseMb >= DATABASE_WARN_MB, {
    action: `${ASK_CLAUDE} Old data can be cleaned up, or a bigger plan has more room.`,
    id: "database-size",
    line: `${databaseMb} of ${DATABASE_LIMIT_MB} MB.`,
    means: "At the limit the database stops saving: no check-ins, no new people.",
    title: "Database size",
  });
  if (figures.file_bytes === null) unknown("file-size", "Profile photos", "Could not be read.");
  else {
    const filesMb = Math.round(figures.file_bytes / MB);
    add(filesMb >= FILES_WARN_MB, {
      action: `${ASK_CLAUDE} A bigger plan has more room.`,
      id: "file-size",
      line: `${filesMb} of ${FILES_LIMIT_MB} MB.`,
      means: "At the limit nobody can add a profile photo.",
      title: "Profile photos",
    });
  }
  if (figures.sign_in_mails_1d === undefined || !signInMailLimit) unknown("sign-in-mails", "Sign-in codes", "Could not be read, or their daily limit isn't set.");
  else {
    add(figures.sign_in_mails_1d >= signInMailLimit * SIGN_IN_MAILS_WARN, {
      action: `${ASK_CLAUDE} A bigger plan of the mail service lifts the limit at once.`,
      id: "sign-in-mails",
      line: `${figures.sign_in_mails_1d} people asked for a code in the last day, of ${signInMailLimit} mails a day.`,
      means: "At the limit nobody can sign in or join until the next day. Who is signed in stays signed in.",
      title: "Sign-in codes",
    });
  }
  add(figures.new_board_limit_1d > 0, {
    action: `${ASK_CLAUDE} If these are real people, the limit can be raised.`,
    id: "new-board-limit",
    line: figures.new_board_limit_1d > 0 ? "Many new boards in one day: the daily limit is near or reached." : "Not reached.",
    means: "At the limit new boards can't join until the next day. It is either a big day or abuse.",
    title: "Limit for new boards",
  });
  if (figures.app_habits !== undefined && figures.app_habits_room !== undefined) {
    const limit = figures.app_habits + figures.app_habits_room;
    add(figures.app_habits_room < limit * APP_HABITS_ROOM_WARN, {
      action: `${ASK_CLAUDE} The limit can be raised if the database has room.`,
      id: "app-habits",
      line: `${figures.app_habits} of ${limit}.`,
      means: "At the limit nobody new can start without a board. Everyone who has started keeps going.",
      title: "Habits without a board",
    });
  }
  add(figures.reports_waiting > 0, {
    action: ASK_CLAUDE,
    id: "reports-waiting",
    line: figures.reports_waiting > 0 ? `${plural(figures.reports_waiting, "report")} from people not mailed after 3 hours.` : "Nothing is waiting.",
    means: "Someone reported a problem or a person, and nobody was told.",
    title: "Report mails",
  });
  add(figures.mails_failed_1d > 0, {
    action: ASK_CLAUDE,
    id: "mails-failed",
    line: figures.mails_failed_1d > 0 ? `${plural(figures.mails_failed_1d, "mail")} to people failed in the last day.` : "None failed in the last day.",
    means: "Welcome and progress mails don't arrive. Sign-in codes go another way and are not part of this.",
    title: "Mails to people",
  });
  if (figures.cron_failures_1d === null) unknown("database-jobs", "Database clean-up", "Could not be read.");
  else {
    add(figures.cron_failures_1d > 0, {
      action: ASK_CLAUDE,
      id: "database-jobs",
      line: figures.cron_failures_1d > 0 ? `${plural(figures.cron_failures_1d, "job")} failed in the last day.` : "No job failed in the last day.",
      means: "Old data stays and the database grows. Requests to delete an account may wait.",
      title: "Database clean-up",
    });
  }

  if (!backupAt) unknown("backup", "Backup", "No date of a good backup is known.");
  else {
    const age = Math.max(0, Math.floor((now - Date.parse(backupAt)) / DAY));
    add(age >= BACKUP_WARN_DAYS, {
      action: "Find out why the nightly backup stopped.",
      id: "backup",
      line: `The last good one is from ${day(backupAt)}, ${plural(age, "day")} ago.`,
      means: "If the database is lost, everything since that day is gone.",
      title: "Backup",
    });
  }

  const serverAge = server ? now - Date.parse(server.at) : Infinity;
  if (!server) unknown("server-figures", "Server", "It has not sent its figures yet.");
  else if (!(serverAge <= SERVER_SILENT_HOURS * HOUR)) {
    add(true, {
      action: ASK_CLAUDE,
      id: "server-figures",
      line: `The last figures are from ${day(server.at)}.`,
      means: "A full disk or a certificate that is about to end would go unnoticed.",
      title: "The server sends no figures",
    });
  } else {
    if (server.gateway_ok === undefined) unknown("gateway", "Live connection", "Could not be read.");
    else {
      add(!server.gateway_ok, {
        action: ASK_CLAUDE,
        down: true,
        id: "gateway",
        line: server.gateway_ok ? "Connected to the boards and the database." : "It lost the boards or the database, and has not come back by itself.",
        means: "Changes from the app reach boards late.",
        title: server.gateway_ok ? "Live connection" : "The live connection is down",
      });
    }
    if (server.disk_used_percent === undefined) unknown("server-disk", "Server disk", "Could not be read.");
    else {
      add(server.disk_used_percent >= DISK_WARN_PERCENT, {
        action: ASK_CLAUDE,
        id: "server-disk",
        line: `${Math.round(server.disk_used_percent)}% used.`,
        means: "When it is full, the website and the boards' connection stop.",
        title: "Server disk",
      });
    }
    if (server.memory_free_mb === undefined) unknown("server-memory", "Server memory", "Could not be read.");
    else {
      add(server.memory_free_mb < MEMORY_WARN_MB, {
        action: ASK_CLAUDE,
        id: "server-memory",
        line: `${Math.round(server.memory_free_mb)} MB free.`,
        means: "Without free memory, parts of the server get stopped.",
        title: "Server memory",
      });
    }
    const certificates = Object.entries(server.certificates ?? {});
    if (certificates.length === 0) unknown("certificates", "Certificates", "Could not be read.");
    for (const [key, until] of certificates) {
      const boards = key === BOARDS_CERTIFICATE;
      const name = boards ? "the boards' connection" : key;
      if (!Number.isFinite(Date.parse(until))) {
        unknown(`certificate-${slug(key)}`, `Certificate of ${name}`, "Could not be read.");
        continue;
      }
      const left = daysUntil(until, now);
      add(left < (boards ? BOARDS_CERTIFICATE_WARN_DAYS : CERTIFICATE_WARN_DAYS), {
        action: `${ASK_CLAUDE} ${boards ? "This one is made by hand and never renews itself." : "It should have renewed itself by now."}`,
        id: `certificate-${slug(key)}`,
        line: `Valid until ${day(until)}${left >= 0 ? `, ${plural(left, "more day")}` : ", which has passed"}.`,
        means: boards ? "After that day boards may refuse the live connection." : "After that day browsers refuse to open it.",
        title: `Certificate of ${name}`,
      });
    }
  }

  for (const date of dates) {
    const left = daysUntil(date.on, now);
    add(left < DATE_WARN_DAYS, {
      action: date.action,
      id: `date-${slug(date.name)}`,
      line: left >= 0 ? `Due ${day(date.on)}, in ${plural(left, "day")}.` : `Was due ${day(date.on)}.`,
      title: date.name,
    });
  }
  return checks;
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

type Block = { heading?: string; lines: string[] };

function email(subject: string, title: string, parts: Block[], foot: string): StatusEmail {
  // One thing alone: its name is the title already.
  const blocks = parts.map((part) => (part.heading === title ? { lines: part.lines } : part));
  const text = [title, ...blocks.map((block) => [block.heading, ...block.lines].filter(Boolean).join("\n")), "--", foot].join("\n\n");
  const html = blocks
    .map(
      (block) =>
        `<div style="margin:0 0 20px">${block.heading ? `<div style="font-weight:600;margin:0 0 4px">${escapeHtml(block.heading)}</div>` : ""}${block.lines
          .map((line) => `<div style="margin:0 0 4px">${escapeHtml(line)}</div>`)
          .join("")}</div>`,
    )
    .join("");
  return {
    htmlContent: `<!doctype html><html><body style="margin:0;padding:24px;font:16px/1.5 -apple-system,Segoe UI,Roboto,sans-serif"><div style="max-width:560px;margin:0 auto"><h1 style="font-size:20px;line-height:1.3;margin:0 0 20px">${escapeHtml(title)}</h1>${html}<div style="font-size:13px;opacity:.7">${escapeHtml(foot)}</div></div></body></html>`,
    subject,
    textContent: text,
  };
}

const WARNING_AGAIN = { down: DAY, other: 7 * DAY };

/** One mail for all that is new or due again, or null. Also what to remember once it is sent. */
export function alertMail(checks: Check[], memory: Memory, now: number): { alerts: Memory["alerts"]; mail: StatusEmail | null } {
  const at = new Date(now).toISOString();
  const alerts: Memory["alerts"] = {};
  const due: Check[] = [];
  for (const check of checks.filter((each) => each.state === "warn")) {
    const before = memory.alerts[check.id];
    const again = check.down ? WARNING_AGAIN.down : WARNING_AGAIN.other;
    // An hour less, because the job never runs at exactly the same minute.
    const isDue = !before || now - Date.parse(before.mailed_at) >= again - HOUR;
    if (isDue) due.push(check);
    alerts[check.id] = { mailed_at: isDue ? at : before.mailed_at, since: before?.since ?? at, title: check.title };
  }
  const seen = new Map(checks.map((check) => [check.id, check]));
  const over: string[] = [];
  for (const [id, before] of Object.entries(memory.alerts)) {
    if (alerts[id]) continue;
    // Solved only when it was read and is fine. A figure that is missing now stays open.
    if (seen.get(id)?.state === "ok") over.push(before.title);
    else alerts[id] = before;
  }
  if (due.length === 0 && over.length === 0) return { alerts, mail: null };

  const blocks: Block[] = due.map((check) => ({
    heading: check.title,
    lines: [
      check.line,
      ...(check.means ? [check.means] : []),
      ...(check.action ? [`What to do: ${check.action}`] : []),
      ...(memory.alerts[check.id] ? [`Open since ${day(memory.alerts[check.id].since)}.`] : []),
    ],
  }));
  if (over.length > 0) blocks.push({ heading: "Solved", lines: over });
  const title = due.length === 0 ? (over.length === 1 ? over[0] : `${over.length} things`) : due.length === 1 ? due[0].title : `${due.length} things need a look`;
  return {
    alerts,
    mail: email(
      due.length === 0 ? `AddOne solved: ${title}` : `AddOne needs you: ${title}${due.length === 1 && !due[0].down ? " needs a look" : ""}`,
      due.length === 0 ? "Solved, nothing to do" : title,
      blocks,
      "What is down is mailed again each day, everything else each week, until it is solved.",
    ),
  };
}

/** Someone new. The first of a day at once, the rest of that day together in the next one. */
export function newsMail(figures: Figures, memory: Memory, now: number): StatusEmail | null {
  if (figures.people_new + figures.self_built_new === 0) return null;
  if (memory.news_mailed_at && now - Date.parse(memory.news_mailed_at) < DAY - HOUR) return null;
  const lines: string[] = [];
  if (figures.self_built_new > 0) {
    lines.push(
      figures.self_built_new === 1
        ? "Someone built an AddOne and connected it for the first time."
        : `${figures.self_built_new} self-built boards connected for the first time.`,
    );
  }
  if (figures.people_new > 0) lines.push(`${plural(figures.people_new, "new person", "new people")} joined.`);
  const title =
    figures.self_built_new > 0
      ? figures.self_built_new === 1
        ? "Someone built an AddOne"
        : `${figures.self_built_new} new self-built boards`
      : `${plural(figures.people_new, "new person", "new people")} joined`;
  return email(`AddOne good news: ${title}`, title, [{ lines }, { lines: [`Now ${plural(figures.people, "person", "people")} and ${plural(figures.boards, "board")}, ${figures.boards_self_built} of them self-built.`] }], "At most one of these a day. Your own test accounts are not counted.");
}

export const monthOf = (now: number) => new Date(now).toISOString().slice(0, 7);

/** The first one goes out when this is turned on, then one in the first hour of each month. */
export function summaryMail(checks: Check[], figures: Figures, memory: Memory, now: number): StatusEmail | null {
  if (memory.summary_month === monthOf(now)) return null;
  const open = checks.filter((check) => check.state === "warn");
  const unread = checks.filter((check) => check.state === "unknown");
  const today = new Date(now);
  const next = day(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1));
  const line = (check: Check) => `${check.title}: ${check.line}`;
  return email(
    `AddOne summary: ${plural(figures.people, "person", "people")}, ${plural(figures.boards, "board")}, ${open.length > 0 ? `${open.length} to look at` : unread.length > 0 ? `${unread.length} not known` : "all fine"}`,
    "AddOne, monthly summary",
    [
      {
        heading: "People and boards",
        lines: [
          `${plural(figures.people, "person", "people")}, ${figures.people_30d} new in the last 30 days.`,
          `${plural(figures.boards, "board")}, ${figures.boards_self_built} of them self-built.`,
          `${figures.boards_seen_7d} connected and ${figures.boards_used_7d} checked in within the last 7 days.`,
        ],
      },
      ...(open.length > 0 ? [{ heading: "Needs a look", lines: open.map(line) }] : []),
      { heading: "Fine", lines: checks.filter((check) => check.state === "ok").map(line) },
      ...(unread.length > 0 ? [{ heading: "Could not be read", lines: unread.map(line) }] : []),
      {
        heading: "Not watched here",
        lines: ["Traffic of the database (Supabase mails you itself near the limit).", "Whether sign-in codes arrive.", "Errors in the apps (Sentry mails those)."],
      },
    ],
    `The next summary comes on ${next}. If it doesn't, something is wrong.`,
  );
}
