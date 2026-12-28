// Runs the real mail functions with a made-up database and mail provider. Nothing leaves this process.
import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
import { register } from "node:module";
import { beforeEach, test } from "node:test";

const stub = "export const createClient = () => globalThis.testDatabase;";
register(`data:text/javascript,${encodeURIComponent(`export const resolve = (name, context, next) =>
  name.startsWith("npm:@supabase/supabase-js") ? { shortCircuit: true, url: ${JSON.stringify(`data:text/javascript,${encodeURIComponent(stub)}`)} } : next(name, context);`)}`);

let calls;
let rpcAnswer;
let rows;
// Every question to a table is noted once it is awaited, and answered from `rows`.
globalThis.testDatabase = {
  from(table) {
    const call = { filters: [], table, verb: "select" };
    const chain = new Proxy({}, {
      get: (_, name) => {
        if (name === "then") {
          calls.push(call);
          const answer = { data: null, error: null, ...rows[`${table}.${call.verb}`] };
          return (resolve) => resolve(answer);
        }
        return (...args) => {
          if (["insert", "update", "upsert"].includes(name)) Object.assign(call, { values: args[0], verb: name });
          else if (name !== "select") call.filters.push([name, ...args]);
          return chain;
        };
      },
    });
    return chain;
  },
  rpc: async (name, args) => {
    calls.push({ args, rpc: name });
    return { data: null, error: null, ...rpcAnswer };
  },
};

const env = {
  ADDONE_LIFECYCLE_SYNC_TOKEN: "test-token",
  BREVO_API_KEY: "test-brevo",
  BREVO_WEBHOOK_TOKEN: "test-token",
  BREVO_TEST_RECIPIENTS: "tester@example.test",
  SUPABASE_SERVICE_ROLE_KEY: "test-key",
  SUPABASE_URL: "https://server.test",
  TALLY_FIRST_SETUP_FORM_URL: "https://form.test/first",
  TALLY_WEBHOOK_SIGNING_SECRET: "test-signing",
};
async function load(name) {
  let handler;
  globalThis.Deno = { env: { get: (key) => env[key] }, serve: (given) => (handler = given) };
  await import(`../supabase/functions/${name}/index.ts`);
  return handler;
}
const webhook = await load("brevo-webhook");
const preferences = await load("email-preferences");
const survey = await load("feedback-survey");
const lifecycle = await load("brevo-lifecycle-sync");

let sent;
globalThis.fetch = async (url, init) => {
  sent.push({ body: init?.body ? JSON.parse(init.body) : null, url: String(url) });
  return Response.json({ messageId: "m1" }, { status: 201 });
};

const suppressions = () => calls.filter((call) => call.rpc?.startsWith("suppress_"));
const writes = (table) => calls.filter((call) => call.table === table && call.verb !== "select");

beforeEach(() => {
  calls = [];
  rpcAnswer = {};
  rows = {};
  sent = [];
});

const fromBrevo = (body, token = "test-token") =>
  webhook(new Request("https://server.test/", { body: JSON.stringify(body), headers: { authorization: `Bearer ${token}` }, method: "POST" }));

test("the mail provider's messages count only with its token", async () => {
  assert.equal((await fromBrevo({ email: "a@example.test", event: "unsubscribed" }, "wrong")).status, 401);
  assert.deepEqual(calls, []);
});

// Names from developers.brevo.com/docs/transactional-webhooks; the older spelling is what a webhook is set up with.
for (const [sent, kept] of [
  ["hard_bounce", "hardBounce"], ["hardBounce", "hardBounce"], ["invalid_email", "invalid"],
  ["blocked", "blocked"], ["spam", "spam"], ["unsubscribed", "unsubscribed"],
]) {
  test(`"${sent}" stops the mails to that address`, async () => {
    rpcAnswer = { data: "user-1" };
    const answer = await (await fromBrevo({ email: " A@Example.test", event: sent, secret: "x" })).json();
    assert.equal(answer.results[0].suppressed, true);
    assert.equal(suppressions()[0].args.p_email, "a@example.test");
    assert.equal(suppressions()[0].args.p_reason, `brevo_${kept}`);
    const [{ values }] = writes("brevo_webhook_events");
    assert.equal(values.event_type, kept);
    assert.equal(values.user_id, "user-1");
    assert.equal("secret" in values.payload, false);
  });
}

test("a message that could not be kept is asked for again, one that is known already is not", async () => {
  rpcAnswer = { error: { message: "database is away" } };
  assert.equal((await fromBrevo({ email: "a@example.test", event: "unsubscribed" })).status, 500);
  rpcAnswer = { data: "user-1" };
  rows = { "brevo_webhook_events.insert": { error: { code: "23505" } } };
  assert.equal((await fromBrevo({ email: "a@example.test", event: "unsubscribed" })).status, 200);
});

test("a delivery that worked or only waits stops nothing, and an unknown message is not kept", async () => {
  await fromBrevo([{ email: "a@example.test", event: "delivered" }, { email: "a@example.test", event: "soft_bounce" }, { email: "a@example.test", event: "opened" }]);
  assert.deepEqual(suppressions(), []);
  assert.deepEqual(writes("brevo_webhook_events").map((call) => call.values.event_type), ["delivered", "softBounce"]);
});

const link = (query, init) => preferences(new Request(`https://server.test/?token=mail-link${query}`, init));
const knownLink = { "email_preference_tokens.select": { data: { expires_at: "2999-01-01T00:00:00Z", id: "link-1", user_id: "user-1" } } };

test("the unsubscribe link stops the mails, and the link itself is looked up only by its hash", async () => {
  rows = knownLink;
  const response = await link("&action=unsubscribe_all");
  assert.equal(response.status, 200);
  assert.match(await response.text(), /You are unsubscribed/);
  assert.deepEqual(suppressions().map((call) => call.args.p_user_id), ["user-1"]);
  assert.deepEqual(calls[0].filters[0], ["eq", "token_hash", createHash("sha256").update("mail-link").digest("hex")]);
});

test("the page doesn't say unsubscribed when the server refused", async () => {
  rows = knownLink;
  rpcAnswer = { error: { message: "refused" } };
  const response = await link("&action=unsubscribe_all");
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /You are unsubscribed/);
  const saved = await link("", { body: JSON.stringify({ allNonServiceEmailEnabled: false }), headers: { accept: "application/json", "content-type": "application/json" }, method: "POST" });
  assert.equal(saved.status, 500);
});

test("an unknown or old link changes nothing", async () => {
  assert.equal((await link("&action=unsubscribe_all")).status, 404);
  rows = { "email_preference_tokens.select": { data: { expires_at: "2001-01-01T00:00:00Z", id: "link-1", user_id: "user-1" } } };
  assert.equal((await link("&action=unsubscribe_all")).status, 404);
  assert.deepEqual(suppressions(), []);
});

test("all mail off also turns off each kind", async () => {
  rows = { ...knownLink, "email_preferences.select": { data: { user_id: "user-1" } } };
  const body = JSON.stringify({ allNonServiceEmailEnabled: false, boardProgressEnabled: true, habitCoachingEnabled: true, productNewsEnabled: true });
  assert.equal((await link("", { body, headers: { "content-type": "application/json" }, method: "POST" })).status, 200);
  const [{ values }] = writes("email_preferences");
  for (const kind of ["all_non_service_email", "board_progress", "habit_coaching", "product_news"]) assert.equal(values[`${kind}_enabled`], false, kind);
  assert.equal(suppressions().length, 1);
});

const answers = JSON.stringify({ data: { fields: [{ label: "feedback_token", value: "survey-link" }, { label: "May we follow up?", value: "Yes" }], responseId: "r1" } });
const fromTally = (signature) => survey(new Request("https://server.test/", { body: answers, headers: { "tally-signature": signature }, method: "POST" }));

test("survey answers are kept only when signed, and once", async () => {
  assert.equal((await fromTally("")).status, 401);
  assert.equal((await fromTally(createHmac("sha256", "another").update(answers).digest("base64"))).status, 401);
  assert.deepEqual(calls, []);

  const signature = createHmac("sha256", env.TALLY_WEBHOOK_SIGNING_SECRET).update(answers).digest("base64");
  const known = { data: { email_outbox_id: null, expires_at: null, id: "t1", source: "email", survey_stage: "week_11", user_id: "user-1" } };
  rows = { "feedback_survey_tokens.select": known };
  assert.equal((await (await fromTally(signature)).json()).stored, true);
  const [{ values }] = writes("feedback_survey_responses");
  assert.equal(values.user_id, "user-1");
  assert.equal(values.follow_up_opt_in, true);
  rows["feedback_survey_responses.insert"] = { error: { code: "23505", message: "twice" } };
  assert.equal((await (await fromTally(signature)).json()).deduped, true);
});

// One mail waits for user-1, and everything is allowed. Each test takes one permission away.
const waiting = { attempts: 0, brevo_template_id: null, email_kind: "board_progress_week_11", id: "mail-1", payload: {}, status: "queued", user_id: "user-1" };
const allowed = {
  "account_deletion_requests.select": { data: [] },
  "email_lifecycle_state.select": { data: { suppressed_at: null } },
  "email_outbox.select": { data: [waiting] },
  "email_outbox.update": { data: waiting },
  "email_preferences.select": { data: { all_non_service_email_enabled: true, board_progress_enabled: true, habit_coaching_enabled: true, product_news_enabled: true } },
  "email_sequence_definitions.select": { data: { brevo_template_id: 7, email_kind: waiting.email_kind, owner_approved_at: "2026-01-01", send_enabled: true, stage_key: "week_11", stream: "board_progress" } },
};
const run = (token = "test-token") => lifecycle(new Request("https://server.test/", { headers: { "x-addone-lifecycle-sync-token": token }, method: "POST" }));
const mails = () => sent.filter(({ url }) => url.endsWith("/smtp/email"));

test("a waiting mail goes out once to someone who wants it, with a way to stop", async () => {
  rows = allowed;
  rpcAnswer = { data: "tester@example.test" };
  const answer = await (await run()).json();
  assert.equal(answer.results[0].result?.blocked, false, JSON.stringify(answer));
  assert.equal(mails().length, 1);
  assert.deepEqual(mails()[0].body.to, [{ email: "tester@example.test" }]);
  assert.match(mails()[0].body.params.unsubscribe_url, /action=unsubscribe_all/);
});

for (const [why, change, email = "tester@example.test"] of [
  ["whoever isn't a tester while only testers get mail", {}, "someone@example.test"],
  ["whoever turned all mail off", { "email_preferences.select": { data: { all_non_service_email_enabled: false, board_progress_enabled: true } } }],
  ["whoever turned this kind off", { "email_preferences.select": { data: { all_non_service_email_enabled: true, board_progress_enabled: false } } }],
  ["an address the mail provider gave back", { "email_lifecycle_state.select": { data: { suppressed_at: "2026-01-01", suppression_reason: "brevo_hardBounce" } } }],
  ["whoever is deleting the account", { "account_deletion_requests.select": { data: [{ id: "d1" }] } }],
  ["anyone, when the text isn't approved", { "email_sequence_definitions.select": { data: { ...allowed["email_sequence_definitions.select"].data, owner_approved_at: null } } }],
]) {
  test(`no mail to ${why}`, async () => {
    rows = { ...allowed, ...change };
    rpcAnswer = { data: email };
    const answer = await (await run()).json();
    assert.equal(answer.results[0].result?.blocked, true, JSON.stringify(answer));
    assert.deepEqual(sent, []);
  });
}

test("a run without the right token does nothing", async () => {
  rows = allowed;
  assert.equal((await run("wrong")).status, 401);
  assert.deepEqual([calls, sent], [[], []]);
});
