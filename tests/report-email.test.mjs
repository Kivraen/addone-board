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

const hide = {
  created_at: "2026-12-23T04:00:00Z",
  details: "3 reporters in 14 days",
  id: 7,
  user_id: "22222222-2222-4222-8222-222222222222",
};

function storeWith(reports, hides = []) {
  const marked = [];
  let running = false;
  return {
    begin: async () => (running ? false : (running = true)),
    end: async () => void (running = false),
    listPending: async () => reports,
    listPendingHides: async () => hides,
    markHidesSent: async (ids) => void marked.push(...ids),
    markSent: async (ids) => void marked.push(...ids),
    marked,
  };
}

test("a report is emailed once and then marked", async () => {
  const store = storeWith([report]);
  const emails = [];
  assert.deepEqual(await sendPendingReports(store, async (email) => emails.push(email)), { sent: 1 });
  assert.equal(emails.length, 1);
  assert.deepEqual(store.marked, [report.id]);
});

test("two runs at once send one email, and the next run is free again", async () => {
  const store = storeWith([report]);
  const emails = [];
  const slow = async (email) => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    emails.push(email);
  };
  const [first, second] = await Promise.all([sendPendingReports(store, slow), sendPendingReports(store, slow)]);
  assert.equal(emails.length, 1);
  assert.equal(first.sent, 1);
  assert.equal(second.sent, 0);
  await assert.rejects(sendPendingReports(store, async () => Promise.reject(new Error("mail is down"))), /mail is down/);
  assert.equal(await store.begin(), true);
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

test("an automatic hide is mailed too, with the commands that answer it", async () => {
  const store = storeWith([], [hide]);
  const emails = [];
  assert.deepEqual(await sendPendingReports(store, async (email) => emails.push(email)), { sent: 1 });
  assert.deepEqual(store.marked, [hide.id]);
  assert.match(emails[0].subject, /1 person hidden automatically/);
  assert.match(emails[0].textContent, /3 reporters in 14 days/);
  for (const action of ["hide", "unhide", "close_reports"]) {
    assert.ok(emails[0].textContent.includes(`select public.moderate_community_user('${hide.user_id}', '${action}');`));
  }
});

test("a person with several reports is listed once in the commands", () => {
  const { textContent } = buildReportEmail([report, { ...report, id: "33333333-3333-4333-8333-333333333333" }], [hide]);
  assert.equal(textContent.split("'close_reports'").length - 1, 1);
});
