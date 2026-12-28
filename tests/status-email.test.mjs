import assert from "node:assert/strict";
import { test } from "node:test";

import { FIXED_DATES } from "../supabase/functions/_shared/status-dates.ts";
import { alertMail, backupTime, checkAll, newsMail, summaryMail } from "../supabase/functions/_shared/status-email.ts";

const NOW = Date.parse("2026-12-24T12:17:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms) => new Date(ms).toISOString();

const figures = {
  at: iso(NOW), boards: 5, boards_seen_7d: 4, boards_self_built: 2, boards_used_7d: 3, commands_stuck: 0, cron_failures_1d: 0,
  database_bytes: 59 * 1024 * 1024, file_bytes: 1024 * 1024, mails_failed_1d: 0, new_board_limit_1d: 0, people: 6, people_30d: 2,
  people_new: 0, reports_waiting: 0, seen_2d: 4, seen_3h: 3, self_built_new: 0, sign_in_mails_1d: 3,
};
const server = { at: iso(NOW), certificates: { "justadd.one": iso(NOW + 60 * DAY) }, disk_used_percent: 40, gateway_ok: true, memory_free_mb: 2000 };
const fine = { backupAt: iso(NOW - DAY), dates: [], figures, now: NOW, probes: [{ name: "Website", ok: true }], server, signInMailLimit: 100 };
const empty = { alerts: {}, news_at: iso(NOW - HOUR), news_mailed_at: null, summary_month: "2026-12" };
const warnings = (change) => checkAll({ ...fine, ...change }).filter((check) => check.state === "warn").map((check) => check.id);

test("when all is well, no mail goes out", () => {
  const checks = checkAll(fine);
  assert.deepEqual(checks.filter((check) => check.state !== "ok"), []);
  assert.deepEqual(alertMail(checks, empty, NOW), { alerts: {}, mail: null });
  assert.equal(newsMail(figures, empty, NOW), null);
  assert.equal(summaryMail(checks, figures, empty, NOW), null);
});

test("each limit warns at its point and not before", () => {
  const withFigures = (change) => warnings({ figures: { ...figures, ...change } });
  const mb = 1024 * 1024;
  assert.deepEqual(withFigures({ database_bytes: 349 * mb }), []);
  assert.deepEqual(withFigures({ database_bytes: 350 * mb }), ["database-size"]);
  assert.deepEqual(withFigures({ file_bytes: 700 * mb }), ["file-size"]);
  assert.deepEqual(withFigures({ sign_in_mails_1d: 59 }), []);
  assert.deepEqual(withFigures({ sign_in_mails_1d: 60 }), ["sign-in-mails"]);
  assert.deepEqual(withFigures({ sign_in_mails_1d: undefined }), [], "before its migration it is not known, and no alarm");
  assert.deepEqual(warnings({ figures: { ...figures, sign_in_mails_1d: 500 }, signInMailLimit: null }), []);
  assert.deepEqual(withFigures({ app_habits: 1600, app_habits_room: 400 }), []);
  assert.deepEqual(withFigures({ app_habits: 1601, app_habits_room: 399 }), ["app-habits"]);
  assert.deepEqual(withFigures({ app_habits: 3, app_habits_room: 0 }), ["app-habits"], "more habits than a lowered limit");
  assert.deepEqual(withFigures({ seen_3h: 0 }), ["boards-silent"]);
  assert.deepEqual(withFigures({ seen_2d: 1, seen_3h: 0 }), [], "one unplugged board is no alarm");
  assert.deepEqual(withFigures({ commands_stuck: 1, cron_failures_1d: 1, mails_failed_1d: 1, new_board_limit_1d: 1, reports_waiting: 1 }),
    ["commands-stuck", "new-board-limit", "reports-waiting", "mails-failed", "database-jobs"]);
  assert.deepEqual(warnings({ backupAt: iso(NOW - 2 * DAY + 1) }), []);
  assert.deepEqual(warnings({ backupAt: iso(NOW - 2 * DAY) }), ["backup"]);
  assert.equal(backupTime("2026-12-24T10:21:00Z", Date.parse("2026-12-24T10:32:00Z")), "2026-12-24T10:21:00.000Z");
  for (const wrong of [undefined, null, 5, "", "soon", "2027-12-24T10:21:00Z"]) assert.equal(backupTime(wrong, Date.parse("2026-12-24T10:32:00Z")), null);
  assert.deepEqual(warnings({ server: { ...server, disk_used_percent: 85, memory_free_mb: 199 } }), ["server-disk", "server-memory"]);
  assert.deepEqual(warnings({ server: { ...server, certificates: { "a.b": iso(NOW + 20.5 * DAY), "c.d": iso(NOW + 21 * DAY) } } }), ["certificate-a-b"]);
  assert.deepEqual(warnings({ server: { ...server, certificates: { boards: iso(NOW + 59 * DAY) }, gateway_ok: false } }), ["gateway", "certificate-boards"]);
  assert.deepEqual(warnings({ server: { ...server, at: iso(NOW - 4 * HOUR) } }), ["server-figures"]);
  assert.deepEqual(warnings({ dates: [{ action: "Pay it.", name: "Apple fee", on: iso(NOW + 29 * DAY) }] }), ["date-apple-fee"]);
});

test("what can't be read is said, never counted as fine", () => {
  const checks = checkAll({ ...fine, backupAt: null, figures: { ...figures, cron_failures_1d: null, file_bytes: null }, server: null });
  assert.deepEqual(checks.filter((check) => check.state === "unknown").map((check) => check.id), ["file-size", "database-jobs", "backup", "server-figures"]);
  const summary = summaryMail(checks, figures, { ...empty, summary_month: null }, NOW);
  assert.match(summary.textContent, /Could not be read\nProfile photos/);
  assert.deepEqual(
    checkAll({ ...fine, server: { at: iso(NOW), certificates: { "a.b": "" } } }).filter((check) => check.state === "unknown").map((check) => check.id),
    ["gateway", "server-disk", "server-memory", "certificate-a-b"],
  );
});

test("an outage is mailed at once, again after a day, and when it is over", () => {
  const down = checkAll({ ...fine, probes: [{ name: "Website", ok: false, why: "answered 502" }] });
  const first = alertMail(down, empty, NOW);
  assert.equal(first.mail.subject, "AddOne needs you: Website is down");
  assert.match(first.mail.textContent, /answered 502/);
  assert.match(first.mail.textContent, /What to do:/);

  const memory = { ...empty, alerts: first.alerts };
  assert.equal(alertMail(down, memory, NOW + HOUR).mail, null);
  assert.equal(alertMail(down, memory, NOW + 22 * HOUR).mail, null);
  assert.match(alertMail(down, memory, NOW + 24 * HOUR - 60_000).mail.textContent, /Open since December 24, 2026/);

  const over = alertMail(checkAll(fine), memory, NOW + 2 * HOUR);
  assert.equal(over.mail.subject, "AddOne solved: Website is down");
  assert.match(over.mail.textContent, /Website is down/);
  assert.deepEqual(over.alerts, {});
});

test("a slow matter comes back weekly, and one mail holds everything that is due", () => {
  const checks = checkAll({ ...fine, backupAt: iso(NOW - 40 * DAY), server: { ...server, disk_used_percent: 90 } });
  const first = alertMail(checks, empty, NOW);
  assert.equal(first.mail.subject, "AddOne needs you: 2 things need a look");
  assert.equal(alertMail(checkAll({ ...fine, backupAt: iso(NOW - 40 * DAY) }), { alerts: {} }, NOW).mail.subject, "AddOne needs you: Backup needs a look");
  assert.equal(alertMail(checks, { ...empty, alerts: first.alerts }, NOW + 6 * DAY).mail, null);
  assert.ok(alertMail(checks, { ...empty, alerts: first.alerts }, NOW + 7 * DAY).mail);
});

test("a warning whose figure can't be read any more stays open", () => {
  const warned = alertMail(checkAll({ ...fine, figures: { ...figures, cron_failures_1d: 2 } }), empty, NOW);
  const later = alertMail(checkAll({ ...fine, figures: { ...figures, cron_failures_1d: null } }), { ...empty, alerts: warned.alerts }, NOW + HOUR);
  assert.equal(later.mail, null);
  assert.deepEqual(later.alerts, warned.alerts);
});

test("good news comes once a day at most", () => {
  const one = newsMail({ ...figures, self_built_new: 1 }, empty, NOW);
  assert.equal(one.subject, "AddOne good news: Someone built an AddOne");
  const many = { ...figures, people_new: 7, self_built_new: 3 };
  assert.equal(newsMail(many, { ...empty, news_mailed_at: iso(NOW - 5 * HOUR) }, NOW), null);
  const next = newsMail(many, { ...empty, news_mailed_at: iso(NOW - DAY + 60_000) }, NOW);
  assert.equal(next.subject, "AddOne good news: 3 new self-built boards");
  assert.match(next.textContent, /7 new people joined\./);
  assert.equal(newsMail({ ...figures, people_new: 1 }, empty, NOW).subject, "AddOne good news: 1 new person joined");
});

test("the summary comes once a month and names the next one", () => {
  const checks = checkAll(fine);
  const january = Date.parse("2027-01-01T00:17:00Z");
  const mail = summaryMail(checks, figures, empty, january);
  assert.equal(mail.subject, "AddOne summary: 6 people, 5 boards, all fine");
  assert.match(mail.textContent, /next summary comes on February 1, 2027/);
  assert.equal(summaryMail(checks, figures, { ...empty, summary_month: "2027-01" }, january + DAY), null);
  assert.match(summaryMail(checks, figures, empty, Date.parse("2027-12-01T00:17:00Z")).textContent, /January 1, 2028/);
});

test("nothing from outside becomes markup", () => {
  const mail = alertMail(checkAll({ ...fine, probes: [{ name: "Website", ok: false, why: "<b>x</b>" }] }), empty, NOW).mail;
  assert.doesNotMatch(mail.htmlContent, /<b>/);
});

test("a figure that only disappears is not solved", () => {
  const soon = { ...server, certificates: { "justadd.one": iso(NOW + 5 * DAY) }, disk_used_percent: 95, gateway_ok: false };
  const first = alertMail(checkAll({ ...fine, server: soon }), empty, NOW);
  const memory = { ...empty, alerts: first.alerts };
  assert.equal(Object.keys(first.alerts).length, 3);
  const without = alertMail(checkAll({ ...fine, server: { at: server.at } }), memory, NOW + HOUR);
  assert.equal(without.mail, null);
  assert.deepEqual(without.alerts, first.alerts);
  assert.match(alertMail(checkAll(fine), memory, NOW + HOUR).mail.subject, /^AddOne solved: 3 things$/);
});

test("every fixed date is a real day, named once", () => {
  for (const { action, name, on } of FIXED_DATES) {
    assert.match(on, /^\d{4}-\d{2}-\d{2}$/, name);
    assert.equal(new Date(`${on}T00:00:00Z`).toISOString().slice(0, 10), on, name);
    assert.ok(action.length > 0, name);
  }
  assert.equal(new Set(FIXED_DATES.map(({ name }) => name)).size, FIXED_DATES.length);
});
