import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import ts from "typescript";

import { NEW_HABIT_STARTED_MESSAGE } from "../lib/device-command-messages.ts";
import { createFailureLog } from "../lib/observability/failures-core.ts";
import { isExpectedFailure, redactText, scrubBreadcrumb, scrubEvent } from "../lib/observability/privacy-core.ts";
import { problemDetails, problemMail } from "../lib/problem-report-core.ts";
import { buildProblemEmail, sendProblemReports } from "../supabase/functions/_shared/problem-email.ts";
import { readErrorReports, webAppCsp } from "../web/app/config.mjs";

const ID = "91000000-0000-4000-8000-000000000001";
const PRIVATE = /anna|@example|91000000|AK_04|eyJ|Guitar|hunter22/i;

function log(now = () => 0) {
  const sent = [];
  return { sent, failures: createFailureLog({ captureHandledException: (error, context) => void sent.push([error.message, context]) }, now) };
}

test("private things are removed from an error, the useful part stays", () => {
  const text = redactText(
    `anna.b@example.com board ${"AK_" + "04528AAF"} user ${ID} token=eyJhbGciOi.eyJzdWIi.abc password: hunter22x invalid name "Guitar" at https://a.co/x?email=anna /community/u/@anna_b`,
  );
  assert.doesNotMatch(text, PRIVATE);
  assert.match(text, /invalid name/);
  const history = "week_targets must be a 21-entry array of weekly targets between 1 and 7.";
  assert.equal(redactText(history), history);
});

test("names and numbers are removed however they are written", () => {
  for (const text of [
    "invalid name 'Guitar'",
    "invalid name ‘Guitar’",
    "invalid name 'Anna's Guitar' given",
    "invalid name ‘Anna’s Guitar’ given",
    "Key (username)=(anna_b) already exists.",
    "Key (name)=(Guitar (new)) already exists.",
    "Failing row contains (1, Guitar, null).",
    'invalid name "Play\nGuitar"',
    'invalid name "Guitar',
    'bad {\\"name\\":\\"Guitar\\"} "a \\" Guitar"',
    "GET /friends/anna failed",
    "password is hunter22",
  ]) assert.doesNotMatch(redactText(text), PRIVATE, text);
  for (const text of ["call +1 555 010 0199", "call (555) 010-0199", "call 555 010 0199", "2026-12-23 555 010 0199"]) assert.doesNotMatch(redactText(text), /0199/, text);
  assert.doesNotMatch(redactText(`board ${["a4", "cf", "12", "0b", "9e", "7d"].join(":")}`), /cf/);
  assert.match(redactText("Key (username)=(anna_b) already exists."), /^Key \(username\)=\(…\) already exists\.$/);
  for (const text of ["Cannot read property 'days' of undefined", "Can't save 2026-12-23 08:29, it isn't there", "Password is required"]) assert.equal(redactText(text), text);
});

test("a slow or broken database is reported, a lost connection is not", () => {
  for (const message of ["canceling statement due to statement timeout", "current transaction is aborted, commands ignored until end of transaction block", "Timed out acquiring connection from connection pool."]) assert.equal(isExpectedFailure(new Error(message)), false, message);
  for (const message of ["The request timed out", "Aborted", NEW_HABIT_STARTED_MESSAGE]) assert.equal(isExpectedFailure(new Error(message)), true, message);
});

test("an error event leaves with the account id and nothing else about the person", () => {
  const event = scrubEvent({
    breadcrumbs: [
      { category: "ui.click", message: "Follow Anna" },
      { category: "console", message: "anna@example.com" },
      { category: "navigation", data: { to: "/community/u/anna" } },
      { category: "fetch", data: { body: "Guitar", method: "GET", status_code: 400, url: `https://x.supabase.co/rest/v1/profiles?user_id=eq.${ID}` } },
    ],
    contexts: { device: { model: "iPhone17,1", name: "Annas iPhone" } },
    exception: { values: [{ type: "Error", value: 'bad "Guitar"' }] },
    extra: { __serialized__: { code: "23514", details: { habit: "Guitar" }, hint: "Guitar", message: "bad row for anna@example.com" }, list: ["Guitar"], screen: "devices/[deviceId]/history" },
    request: { headers: { Referer: "https://app/u/anna", "User-Agent": "Safari" }, url: "https://app.justadd.one/community/u/anna" },
    server_name: "Annas-MacBook",
    user: { email: "anna@example.com", id: "account" },
  });
  assert.doesNotMatch(JSON.stringify(event), PRIVATE);
  assert.deepEqual(event.user, { id: "account" });
  assert.equal(event.breadcrumbs.length, 1);
  assert.deepEqual(event.request, { headers: { "User-Agent": "Safari" } });
  assert.equal(event.extra.screen, "devices/[deviceId]/history");
  assert.deepEqual(event.extra.__serialized__, { code: "23514", message: "bad row for [email]" });
  assert.equal(scrubBreadcrumb({ message: "x" }), null);
});

test("a caught error is sent once with its screen, and kept for the report", () => {
  let time = 0;
  const { failures, sent } = log(() => time);
  failures.setScreen("devices/[deviceId]/history");
  failures.note(new Error("week_targets must be a 21-entry array."), "save");
  failures.note(new Error("week_targets must be a 21-entry array."), "dialog");
  assert.deepEqual(sent, [["week_targets must be a 21-entry array.", { area: "save", extra: { screen: "devices/[deviceId]/history" } }]]);
  assert.equal(failures.last().screen, "devices/[deviceId]/history");
  time = 11 * 60_000;
  failures.note(new Error("week_targets must be a 21-entry array."), "save");
  assert.equal(sent.length, 2);
  time = 60 * 60_000;
  assert.equal(failures.last(), null);
});

test("a board that refuses or doesn't answer is noted, though its request went through", async () => {
  const hook = await readFile(new URL("../hooks/use-devices.ts", import.meta.url), "utf8");
  assert.match(hook, /return requireConfirmedOutcome\(outcome, messages\);\s+\} catch \(error\) \{\s+failures\.note\(error, "board"\);\s+throw error;/);
  assert.doesNotMatch(hook, /requireConfirmedOutcome\(\s+await commands\.(run|toggleToday)/);
  const { failures, sent } = log();
  failures.note(new Error("Invalid week target."), "board");
  assert.deepEqual([sent.length, failures.last().message], [1, "Invalid week target."]);
});

test("no connection and the server's limits are not sent, but the report still names them", () => {
  const { failures, sent } = log();
  for (const message of ["Network request failed", "Failed to fetch", "rate_limited", "JWT expired"]) failures.note(new Error(message), "read");
  assert.equal(sent.length, 0);
  assert.equal(failures.last().message, "JWT expired");
  failures.clear();
  assert.equal(failures.last(), null);
});

test("a loop of different errors stops at 20", () => {
  const { failures, sent } = log();
  for (let index = 0; index < 100; index += 1) failures.note(new Error(`Broken ${index}`), "read");
  assert.equal(sent.length, 20);
});

test("a report holds no board names or ids", () => {
  const details = problemDetails({
    appVersion: "2.0.1",
    boards: [{ firmwareVersion: "2.0.0", id: ID, isLive: true, name: "Guitar" }],
    build: "30",
    device: "ios 26.1",
    failure: { message: "Broken", screen: "home" },
  });
  assert.deepEqual(details, { app: "2.0.1 (30)", boards: "2.0.0 online", device: "ios 26.1", last_error: "Broken", screen: "home" });
  const mail = decodeURIComponent(problemMail("hello@example.invalid", "It broke", details));
  assert.match(mail, /^mailto:hello@example\.invalid\?subject=AddOne problem report&body=It broke/);
  assert.match(mail, /last error: Broken/);
});

const report = { created_at: "2026-12-23T09:00:00Z", details: { app: "2.0.1", odd: "x" }, id: "r1", tries: 0, message: `Line one\nline two ${"x".repeat(80)}`, user_id: ID };

test("the mail has a one-line subject, the words, and answers go to the sender", () => {
  const email = buildProblemEmail(report, "anna@example.invalid");
  assert.doesNotMatch(email.subject, /\n/);
  assert.match(email.textContent, /Line one\nline two/);
  assert.match(email.textContent, /App: 2\.0\.1/);
  assert.doesNotMatch(email.textContent, /odd/);
  assert.deepEqual(email.replyTo, { email: "anna@example.invalid" });
  assert.equal(buildProblemEmail(report, null).replyTo, undefined);
  assert.ok(buildProblemEmail({ ...report, message: "x".repeat(59) + "🎸🎸" }, null).subject.endsWith("x🎸…"));
});

test("one mail that fails stays waiting and does not hold back the next", async () => {
  const marked = [];
  const tried = [];
  const store = { countTry: async (id, tries) => tried.push([id, tries]) > 0, emailOf: async () => null, listPending: async () => [report, { ...report, id: "r2", message: "Second" }], markSent: async (id) => void marked.push(id) };
  await assert.rejects(
    sendProblemReports(store, async (email) => {
      if (email.textContent.startsWith("Line one")) throw new Error("mail is down");
    }),
    /1 problem reports were not emailed; 1 were/,
  );
  assert.deepEqual(marked, ["r2"]);
  assert.deepEqual(tried, [["r1", 1], ["r2", 1]]);
});

test("a report that another run has taken is not mailed again", async () => {
  const mailed = [];
  const store = { countTry: async (id) => id !== "r1", emailOf: async () => null, listPending: async () => [report, { ...report, id: "r2" }], markSent: async () => {} };
  assert.deepEqual(await sendProblemReports(store, async (email) => mailed.push(email)), { sent: 1 });
  assert.equal(mailed.length, 1);
});

test("a browser build sends errors only when told where, and only a public address is taken", () => {
  assert.deepEqual(readErrorReports(""), { dsn: "", origin: null });
  const host = "o1.ingest.us.sentry.io";
  const dsn = `https://abc123@${host}/42`;
  assert.deepEqual(readErrorReports(dsn), { dsn, origin: "https://o1.ingest.us.sentry.io" });
  assert.throws(() => readErrorReports(`https://abc:secret@${host}/42`), /without a secret/);
  assert.throws(() => readErrorReports("https://abc@evil.example/42"));
  assert.match(webAppCsp("https://a.co", { reports: "https://o1.ingest.us.sentry.io" }), /wss:\/\/a\.co https:\/\/o1\.ingest\.us\.sentry\.io;/);
  assert.doesNotMatch(webAppCsp("https://a.co"), /sentry/);
});

test("the browser version sends its reports without taps, addresses or a page's own address", async () => {
  const source = (await readFile(new URL("../lib/observability/sentry-sdk.web.ts", import.meta.url), "utf8"))
    .replace(/^import .*$/gm, "")
    .replace('require("@sentry/browser")', "globalThis.browserSentry");
  const { outputText } = ts.transpileModule(`const Constants = { expoConfig: { name: "AddOne", version: "9.9.9" } };\n${source}`, {
    compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 },
  });
  let options;
  globalThis.browserSentry = new Proxy({}, { get: (_, name) => (name === "init" ? (value) => (options = value) : (given) => ({ given, name })) });
  try {
    const { Sentry, shortFrame } = await import(`data:text/javascript,${encodeURIComponent(outputText)}`);
    Sentry.init({ dsn: "x" });
    assert.equal(options.release, "AddOne@9.9.9", "without it a report does not say which version failed");
    const parts = Object.fromEntries(options.defaultIntegrations.map(({ given, name }) => [name, given]));
    assert.deepEqual(parts.breadcrumbsIntegration, { console: false, dom: false, history: false });
    assert.ok("globalHandlersIntegration" in parts, "an error nobody caught is reported");
    assert.equal(shortFrame({ filename: "https://app.justadd.one/_expo/static/js/web/index-1a.js?x=1" }).filename, "app:///index-1a.js");
    assert.equal(shortFrame({ filename: "https://app.justadd.one/community/u/anna.b" }).filename, "app:///page");
    assert.equal(shortFrame({ filename: "<anonymous>" }).filename, "<anonymous>");
    const component = () => null;
    assert.equal(Sentry.wrap(component), component);
  } finally {
    delete globalThis.browserSentry;
  }
});
