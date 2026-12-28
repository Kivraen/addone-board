import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { codesComeAgainAt } from "../lib/sign-in-codes.ts";
import { hookAnswer, KEPT_FOR_OTHER_MAILS, mailContent, mailFor, NOT_SENT, sendCode, signedByAuth, USED_UP_LONGER, USED_UP_TODAY } from "../supabase/functions/_shared/sign-in-code.ts";

const mail = { code: "123456", to: "you@example.com" };

/** Sends one code; `resend` and `brevo` are [status, answer], or an error to throw. */
async function send({ brevo = [201, {}], left = 250, plan, resend }) {
  const asked = [];
  const answer = (value) => {
    if (value instanceof Error) throw value;
    return new Response(JSON.stringify(value[1]), { status: value[0] });
  };
  const problem = await sendCode(mail, {
    brevoKey: "test-b",
    fetch: async (url, init) => {
      asked.push({ body: init.body ? JSON.parse(init.body) : null, url });
      if (url.includes("resend")) return answer(resend);
      if (url.endsWith("/account")) return answer(left instanceof Error ? left : [200, { plan: plan ?? [{ credits: 0, type: "sms" }, { credits: left, type: "free" }] }]);
      return answer(brevo);
    },
    from: { email: "code@example.com", name: "AddOne" },
    resendKey: "test-r",
  });
  return { asked, problem, services: asked.map(({ url }) => (url.includes("resend") ? "resend" : url.endsWith("/account") ? "left" : "brevo")) };
}

const DAY = [429, { name: "daily_quota_exceeded" }];
const MONTH = [429, { name: "monthly_quota_exceeded" }];

test("a code goes out once, through the first service", async () => {
  const { asked, problem, services } = await send({ resend: [200, { id: "1" }] });
  assert.equal(problem, null);
  assert.deepEqual(services, ["resend"]);
  assert.deepEqual(asked[0].body.to, ["you@example.com"]);
  assert.match(asked[0].body.text, /123456/);
});

test("the second service takes over at the limit, after a fault and without an answer", async () => {
  for (const resend of [DAY, MONTH, [500, {}], [429, { name: "rate_limit_exceeded" }], new Error("timeout")]) {
    const { asked, problem, services } = await send({ resend });
    assert.equal(problem, null);
    assert.deepEqual(services, ["resend", "left", "brevo"]);
    assert.deepEqual(asked[2].body.to, [{ email: "you@example.com" }]);
    assert.match(asked[2].body.htmlContent, /123456/);
  }
});

test("the second service sends no code that would arrive too late, and keeps mails for the status mails", async () => {
  const { problem, services } = await send({ left: KEPT_FOR_OTHER_MAILS, resend: DAY });
  assert.deepEqual(services, ["resend", "left"]);
  assert.equal(problem, USED_UP_TODAY);
  assert.equal((await send({ left: KEPT_FOR_OTHER_MAILS + 1, resend: DAY })).problem, null);
  assert.equal((await send({ left: new Error("timeout"), resend: DAY })).problem, null, "not known: a try is better than no code");
  assert.equal((await send({ plan: [{ credits: 5, type: "subscription" }], resend: DAY })).problem, null, "a paid plan has no daily limit");
});

test("each way of failing has its own sentence", async () => {
  assert.equal((await send({ left: 0, resend: MONTH })).problem, USED_UP_LONGER);
  assert.equal((await send({ left: 0, resend: [500, {}] })).problem, USED_UP_LONGER);
  assert.equal((await send({ brevo: [500, {}], resend: [500, {}] })).problem, NOT_SENT);
  // App versions before this one show a sentence of the server only when it names AddOne.
  for (const sentence of [USED_UP_TODAY, USED_UP_LONGER, NOT_SENT]) {
    assert.match(sentence, /AddOne/);
    assert.deepEqual(hookAnswer(sentence), { error: { http_code: 429, message: sentence } });
  }
  assert.deepEqual(hookAnswer(null), {});
});

test("the hour is the reader's own", () => {
  const now = new Date("2026-12-28T17:30:00Z");
  assert.equal(codesComeAgainAt(USED_UP_TODAY, now, "America/Los_Angeles").replace(/\s/, " "), "4:00 PM");
  assert.equal(codesComeAgainAt(USED_UP_TODAY, now, "Asia/Kathmandu").replace(/\s/, " "), "5:45 AM");
  assert.equal(codesComeAgainAt(USED_UP_LONGER, now), null);
  assert.equal(codesComeAgainAt("email rate limit exceeded", now), null);
});

test("only sign-in codes are mailed", () => {
  const body = (email_action_type) => ({ email_data: { email_action_type, token: "123456" }, user: { email: "you@example.com" } });
  for (const type of ["signup", "magiclink", "email"]) assert.deepEqual(mailFor(body(type)), mail);
  for (const type of ["recovery", "invite", "email_change", "password_changed_notification"]) assert.equal(mailFor(body(type)), null);
});

test("the mail reads as Supabase's own template", () => {
  const template = readFileSync(new URL("../supabase/templates/confirmation.html", import.meta.url), "utf8");
  assert.equal(mailContent("123456").html, template.replace("{{ .Token }}", "123456"));
  assert.doesNotMatch(mailContent("<b>").html, /<b>/);
});

test("only requests signed by the sign-in service count", async () => {
  const key = Buffer.from("test-secret-test-secret-test-sec");
  const secret = `v1,whsec_${key.toString("base64")}`;
  const now = Date.parse("2026-12-28T12:00:00Z");
  const at = String(now / 1000);
  const signature = `v1,${createHmac("sha256", key).update(`id1.${at}.{}`).digest("base64")}`;
  const headers = (change) => new Headers({ "webhook-id": "id1", "webhook-signature": signature, "webhook-timestamp": at, ...change });
  assert.equal(await signedByAuth("{}", headers(), secret, now), true);
  assert.equal(await signedByAuth("{}", headers({ "webhook-signature": `v1,AAAA ${signature}` }), secret, now), true, "two keys while one is replaced");
  assert.equal(await signedByAuth("{ }", headers(), secret, now), false);
  assert.equal(await signedByAuth("{}", headers({ "webhook-id": "id2" }), secret, now), false);
  assert.equal(await signedByAuth("{}", headers(), secret, now + 301_000), false, "too old");
  assert.equal(await signedByAuth("{}", headers({ "webhook-timestamp": "x" }), secret, now), false);
  assert.equal(await signedByAuth("{}", headers({ "webhook-signature": "v1,%%%" }), secret, now), false);
  assert.equal(await signedByAuth("{}", new Headers(), secret, now), false);
  assert.equal(await signedByAuth("{}", headers(), "", now), false, "no secret set lets nobody in");
});
