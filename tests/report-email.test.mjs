import assert from "node:assert/strict";
import { test } from "node:test";

import { buildReportEmail, sendPendingReports } from "../supabase/functions/_shared/report-email.ts";

const report = {
  created_at: "2026-12-23T03:00:00Z",
  details: "private words",
  id: "11111111-1111-4111-8111-111111111111",
  reason: "spam",
  reported_user_id: "22222222-2222-4222-8222-222222222222",
};

function storeWith(reports) {
  const marked = [];
  return { listPending: async () => reports, markSent: async (ids) => void marked.push(...ids), marked };
}

test("a report is emailed once and then marked", async () => {
  const store = storeWith([report]);
  const emails = [];
  assert.deepEqual(await sendPendingReports(store, async (email) => emails.push(email)), { sent: 1 });
  assert.equal(emails.length, 1);
  assert.deepEqual(store.marked, [report.id]);
});

test("nothing to report sends no email", async () => {
  const store = storeWith([]);
  const result = await sendPendingReports(store, async () => assert.fail("no email expected"));
  assert.deepEqual(result, { sent: 0 });
});

test("a failed email leaves the report waiting", async () => {
  const store = storeWith([report]);
  await assert.rejects(
    sendPendingReports(store, async () => {
      throw new Error("mail is down");
    }),
    /mail is down/,
  );
  assert.deepEqual(store.marked, []);
});

test("the email leaves out what the reporter wrote", () => {
  const email = buildReportEmail([report, report]);
  assert.match(email.subject, /2 new reports/);
  assert.match(email.textContent, new RegExp(report.id));
  assert.doesNotMatch(email.textContent, /private words/);
});
