import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";

import { setupCsp, validateSetupConfig } from "../web/setup/config.mjs";
import { loadWebSetupModules } from "./setup-web-loader.mjs";
const codes = await import("../supabase/functions/_shared/sign-in-code.ts");

// S6 pieces on their own: the tiny Supabase client (web/setup/src/supabase-lite.ts)
// against the practice cloud, the cloud adapter (lib/setup/cloud.ts) against a
// recording backend, the machine's sign-in and claim additions, and the page
// config. No network: every fetch is the practice cloud or a stub.

let m;
let cleanup = async () => undefined;

before(async () => {
  m = await loadWebSetupModules();
  cleanup = m.cleanup;
});

after(async () => {
  await cleanup();
});

const UID = "AK_FAKE0123456789ABCDEF01";
const SESSION = "11111111-2222-4333-8444-555555555555";

function practiceClient(scenario = "ready", { store } = {}) {
  const practice = m.fakeCloud.createPracticeCloud({ hardwareUid: UID, latencyMs: 0, scenario });
  const requests = [];
  const fetch = (url, init) => {
    requests.push({ body: init.body ?? null, headers: init.headers, url });
    return practice.fetch(url, init);
  };
  const changes = [];
  const auth = m.supabase.createSupabaseLite({
    anonKey: m.fakeCloud.PRACTICE_ANON_KEY,
    fetch,
    store: store ?? m.supabase.memoryStore(),
    url: m.fakeCloud.PRACTICE_URL,
  });
  auth.onAuthChange((change) => changes.push(change));
  return { auth, changes, practice, requests };
}

// --- The client --------------------------------------------------------------------------

test("sign-in: a wrong code is told apart, the right one signs in, and tokens never go in a URL", async () => {
  const { auth, changes, requests } = practiceClient("ready");
  await assert.rejects(auth.requestCode("not-an-email"), (error) => m.supabase.authErrorKind(error) === "invalid_email");
  await auth.requestCode("  you@example.com ");
  await assert.rejects(auth.verifyCode("you@example.com", "111111"), (error) => m.supabase.authErrorKind(error) === "wrong_code");
  assert.equal(auth.isSignedIn(), false);
  await auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  assert.equal(auth.isSignedIn(), true);
  assert.equal(auth.email(), "you@example.com");
  assert.deepEqual(changes, ["signed_in"]);
  await auth.rpc("create_device_onboarding_session", { p_flow_kind: "onboarding" });
  for (const request of requests) {
    assert.doesNotMatch(request.url, /practice-(access|refresh)|246810/, "no secret in a URL");
  }
  const rpcCall = requests.at(-1);
  assert.equal(rpcCall.headers.Authorization, "Bearer practice-access-1");
  assert.equal(rpcCall.headers.apikey, m.fakeCloud.PRACTICE_ANON_KEY);
});

test("sign-in: everybody's limit for code mails is told apart from this person's own tries", () => {
  const kind = (message, status, code) => m.supabase.authErrorKind(new m.supabase.SupabaseError(message, status, code));
  assert.equal(kind("email rate limit exceeded", 429, "over_email_send_rate_limit"), "mail_busy");
  assert.equal(kind("Error sending confirmation email", 500, "unexpected_failure"), "mail_busy");
  assert.equal(kind("Error sending magic link email", 500, "unexpected_failure"), "mail_busy");
  assert.equal(kind(codes.USED_UP_TODAY, 429, "unknown"), "mail_used_up");
  assert.equal(kind(codes.USED_UP_LONGER, 429, "unknown"), "mail_used_up");
  assert.equal(kind(codes.NOT_SENT, 429, "unknown"), "mail_failed");
  assert.match(m.supabase.authErrorText(new m.supabase.SupabaseError(codes.USED_UP_TODAY, 429, "unknown")), /used up\. Try again after \d+:00 [AP]M\. Your board/);
  assert.equal(kind("For security purposes, you can only request this after 58 seconds.", 429, "over_email_send_rate_limit"), "rate_limited");
  assert.equal(kind("Request rate limit reached", 429, "over_request_rate_limit"), "rate_limited");
  assert.equal(kind("Internal Server Error", 500, null), "unavailable");
});

test("the wrong_code scenario refuses the first code whatever it is", async () => {
  const { auth } = practiceClient("wrong_code");
  await assert.rejects(auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE), (error) => m.supabase.authErrorKind(error) === "wrong_code");
  await auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  assert.equal(auth.isSignedIn(), true);
});

test("a 401 renews the token once and retries; a refused renewal signs out as expired", async () => {
  let clock = 1_000_000_000_000;
  const practice = m.fakeCloud.createPracticeCloud({ hardwareUid: UID, latencyMs: 0, scenario: "ready" });
  const auth = m.supabase.createSupabaseLite({
    anonKey: m.fakeCloud.PRACTICE_ANON_KEY,
    fetch: practice.fetch,
    now: () => clock,
    store: m.supabase.memoryStore(),
    url: m.fakeCloud.PRACTICE_URL,
  });
  const changes = [];
  auth.onAuthChange((change) => changes.push(change));
  await auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  // Close to expiry: renewed before the call.
  clock += 3_590_000;
  await auth.rpc("create_device_onboarding_session", {});
  assert.equal(auth.isSignedIn(), true);

  const expiring = practiceClient("expired_sign_in");
  await expiring.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  await expiring.auth.rpc("create_device_onboarding_session", { p_flow_kind: "onboarding" });
  await assert.rejects(expiring.auth.rpc("bind_device_onboarding_session", { p_hardware_uid: UID, p_session_id: SESSION }));
  assert.equal(expiring.auth.isSignedIn(), false);
  assert.deepEqual(expiring.changes, ["signed_in", "expired"]);
});

test("only the sign-in service's own no ends the sign-in, not a fault in front of it", async () => {
  const clientAnswering = async (answer) => {
    const auth = m.supabase.createSupabaseLite({
      anonKey: m.fakeCloud.PRACTICE_ANON_KEY,
      fetch: async (url) => {
        if (url.includes("grant_type=refresh_token")) return answer();
        return Response.json({ access_token: "practice-access-1", expires_in: 3600, refresh_token: "practice-refresh-1", user: { email: "you@example.com" } });
      },
      store: m.supabase.memoryStore(),
      url: m.fakeCloud.PRACTICE_URL,
    });
    await auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
    return auth;
  };
  const page = (status) => () => new Response("<html>Blocked</html>", { headers: { "content-type": "text/html" }, status });
  for (const [status, answer, kind] of [
    ["403 page", page(403), "unavailable"],
    ["404 page", page(404), "unavailable"],
    ["408", () => Response.json({ code: 408 }, { status: 408 }), "unavailable"],
    ["429", () => Response.json({ code: 429, msg: "Slow down" }, { status: 429 }), "rate_limited"],
    ["500", () => Response.json({ code: 500 }, { status: 500 }), "unavailable"],
    ["522 page", page(522), "unavailable"],
  ]) {
    const auth = await clientAnswering(answer);
    await assert.rejects(auth.refreshAuth(), (error) => m.supabase.authErrorKind(error) === kind, status);
    assert.equal(auth.isSignedIn(), true, status);
  }
  for (const body of [{ error_code: "refresh_token_not_found" }, { code: 400, msg: "Invalid Refresh Token" }, { error: "invalid_grant" }]) {
    const auth = await clientAnswering(() => Response.json(body, { status: 400 }));
    await assert.rejects(auth.refreshAuth());
    assert.equal(auth.isSignedIn(), false, JSON.stringify(body));
  }
});

test("the sessionStorage store keeps only the session fields, and sign-out clears it", async () => {
  const backing = new Map();
  const storage = {
    getItem: (key) => backing.get(key) ?? null,
    removeItem: (key) => backing.delete(key),
    setItem: (key, value) => backing.set(key, value),
  };
  const store = m.supabase.storageStore(storage, "addone-setup-auth-v1:test");
  const { auth } = practiceClient("ready", { store });
  await auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  const saved = JSON.parse(backing.get("addone-setup-auth-v1:test"));
  assert.deepEqual(Object.keys(saved).sort(), ["accessToken", "email", "expiresAt", "refreshToken"]);
  // A new client in the same tab picks the sign-in up.
  const again = m.supabase.createSupabaseLite({ anonKey: "k", fetch: async () => new Response("{}"), store, url: "https://x.invalid" });
  assert.equal(again.isSignedIn(), true);
  await auth.signOut();
  assert.equal(backing.has("addone-setup-auth-v1:test"), false);
  storage.setItem("addone-setup-auth-v1:test", "{not json");
  assert.equal(store.load(), null);
});

test("a fetch that throws is an offline error the binding rules recognise", async () => {
  const auth = m.supabase.createSupabaseLite({
    anonKey: "k",
    fetch: async () => {
      throw new TypeError("Failed to fetch");
    },
    store: m.supabase.memoryStore(),
    url: "https://x.invalid",
  });
  await assert.rejects(auth.requestCode("you@example.com"), (error) => {
    assert.equal(error.status, 0);
    assert.equal(m.supabase.authErrorKind(error), "offline");
    return true;
  });
});

// --- The cloud adapter -------------------------------------------------------------------------

function recordingBackend(handlers = {}) {
  const calls = [];
  let signedIn = true;
  return {
    calls,
    backend: {
      isSignedIn: () => signedIn,
      async refreshAuth() {
        calls.push(["refresh"]);
        if (handlers.refresh) return handlers.refresh();
      },
      async rpc(name, args) {
        calls.push(["rpc", name, args]);
        const handler = handlers[name];
        return handler ? handler(args) : {};
      },
      async select(table, query) {
        calls.push(["select", table, query]);
        const handler = handlers[`select:${table}`];
        return handler ? handler(query) : [];
      },
    },
    signOut: () => {
      signedIn = false;
    },
  };
}

const created = () => [{ claim_token: "a".repeat(36), id: SESSION }];

test("createSession: a new board gets the browser's zone; a set-up board names itself and keeps its zone", async () => {
  const { backend, calls } = recordingBackend({
    create_device_onboarding_session: created,
    "select:devices": () => [{ day_reset_time: "04:30:00", id: "d1", timezone: "Europe/Kyiv" }],
  });
  const cloud = m.cloud.createSetupCloud({ backend, timezone: () => "America/Chicago" });
  assert.deepEqual(await cloud.createSession("onboarding", { hardwareProfile: "addone-v1", hardwareUid: UID }), {
    claimToken: "a".repeat(36),
    sessionId: SESSION,
  });
  // First how many boards the account has (the limit), then the session.
  assert.deepEqual(calls[0], ["select", "devices", { select: "id,hardware_uid" }]);
  assert.deepEqual(calls[1], [
    "rpc",
    "create_device_onboarding_session",
    { p_bootstrap_day_reset_time: "00:00:00", p_bootstrap_timezone: "America/Chicago", p_expected_device_id: null, p_flow_kind: "onboarding", p_hardware_profile_hint: "addone-v1" },
  ]);
  calls.length = 0;
  await cloud.createSession("recovery", { hardwareUid: UID });
  assert.deepEqual(calls[0], ["select", "devices", { hardware_uid: `eq.${UID}`, limit: "1", select: "id,timezone,day_reset_time" }]);
  assert.deepEqual(calls[1][2], {
    p_bootstrap_day_reset_time: "04:30:00",
    p_bootstrap_timezone: "Europe/Kyiv",
    p_expected_device_id: "d1",
    p_flow_kind: "recovery",
    p_hardware_profile_hint: "addone-v1",
  });
});

test("createSession: a set-up board outside the account, a lapsed sign-in and a bad answer", async () => {
  const outside = recordingBackend({ create_device_onboarding_session: created });
  const cloud = m.cloud.createSetupCloud({ backend: outside.backend });
  await assert.rejects(cloud.createSession("recovery", { hardwareUid: UID }), (error) => error.reason === "not_in_account");
  assert.equal(outside.calls.some((call) => call[1] === "create_device_onboarding_session"), false, "nothing created");

  outside.signOut();
  await assert.rejects(cloud.createSession("onboarding", { hardwareUid: UID }), (error) => error.reason === "signed_out");

  const odd = recordingBackend({ create_device_onboarding_session: () => [{ id: "not-a-uuid" }] });
  await assert.rejects(m.cloud.createSetupCloud({ backend: odd.backend }).createSession("onboarding"), /could not be created/);
});

test("bind goes through runSessionBindLoop: retries a hiccup, skips an old backend, refuses another board", async () => {
  let tries = 0;
  const flaky = recordingBackend({
    bind_device_onboarding_session: () => {
      tries += 1;
      if (tries === 1) throw Object.assign(new Error("Failed to fetch"), { status: 0 });
      return {};
    },
  });
  let clock = 0;
  const options = { now: () => clock, sleep: async (ms) => void (clock += ms) };
  await m.cloud.createSetupCloud({ backend: flaky.backend, ...options }).bind(SESSION, UID);
  assert.equal(tries, 2);
  // The loop's own mark_waiting is not used over USB: the machine marks it after the board accepts.
  assert.equal(flaky.calls.some((call) => call[1] === "mark_device_onboarding_waiting"), false);

  const old = recordingBackend({
    bind_device_onboarding_session: () => {
      throw Object.assign(new Error("Could not find the function"), { code: "PGRST202", status: 404 });
    },
  });
  await m.cloud.createSetupCloud({ backend: old.backend, ...options }).bind(SESSION, UID);

  const other = recordingBackend({
    bind_device_onboarding_session: () => {
      throw Object.assign(new Error("Onboarding session is already bound to another board."), { code: "P0001", status: 400 });
    },
    "select:device_onboarding_sessions": () => [{ expires_at: new Date(Date.now() + 60_000).toISOString(), status: "awaiting_ap" }],
  });
  await assert.rejects(m.cloud.createSetupCloud({ backend: other.backend, ...options }).bind(SESSION, UID), /bound_to_other_board/);
});

test("bind: a sign-in that ends mid-loop is reported as signed_out", async () => {
  const { backend, signOut } = recordingBackend({
    bind_device_onboarding_session: () => {
      signOut();
      throw Object.assign(new Error("JWT expired"), { code: "PGRST301", status: 401 });
    },
  });
  await assert.rejects(m.cloud.createSetupCloud({ backend, sleep: async () => undefined }).bind(SESSION, UID), (error) => error.reason === "signed_out");
});

test("watchSession reports changes once, reads expiry like the app, and stops when settled", async () => {
  const rows = [
    { expires_at: new Date(Date.now() + 60_000).toISOString(), last_error: null, status: "awaiting_cloud" },
    { expires_at: new Date(Date.now() + 60_000).toISOString(), last_error: null, status: "awaiting_cloud" },
    { expires_at: new Date(Date.now() - 1).toISOString(), last_error: null, status: "awaiting_cloud" },
  ];
  let reads = 0;
  const { backend } = recordingBackend({ "select:device_onboarding_sessions": () => [rows[Math.min(reads++, rows.length - 1)]] });
  const ticks = [];
  let cleared = false;
  const cloud = m.cloud.createSetupCloud({
    backend,
    clearInterval: () => {
      cleared = true;
    },
    setInterval: (run) => {
      ticks.push(run);
      return 1;
    },
  });
  const seen = [];
  cloud.watchSession(SESSION, (status) => seen.push(status.status));
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  await flush();
  ticks[0]();
  await flush();
  ticks[0]();
  await flush();
  assert.deepEqual(seen, ["awaiting_cloud", "expired"]);
  assert.equal(cleared, true);
  assert.equal(m.cloud.sessionStatusFromRow({ expires_at: "2000-01-01T00:00:00Z", status: "claimed" }, Date.now()).status, "claimed");
});

// --- The machine's S6 additions -----------------------------------------------------------------

function at(name, ctx = {}) {
  const base = m.machine.initialSetupState({ signedIn: true });
  return { ...base, ctx: { ...base.ctx, hardwareUid: UID, info: { firmware_version: "1.1.0", hardware_uid: UID }, ...ctx }, name };
}

test("a sign-in that ends before the board has anything sends the user back to sign in", () => {
  for (const name of ["creating_session", "binding", "choosing_wifi"]) {
    for (const event of [{ expired: true, type: "SIGNED_OUT" }, { reason: "signed_out", step: "bind", type: "CLOUD_FAILED" }]) {
      const { effects, state } = m.machine.reduce(at(name, { claimToken: "tok", sessionAttempts: 2, sessionId: SESSION }), event);
      assert.equal(state.name, "signing_in", `${name} ${event.type}`);
      assert.equal(state.ctx.claimToken, null);
      assert.equal(state.ctx.signedIn, false);
      assert.equal(state.ctx.authNotice, "expired");
      assert.deepEqual(effects, []);
      // After sign-in the account is checked for a setup to finish first.
      const checking = m.machine.reduce(state, { type: "SIGNED_IN" });
      assert.equal(checking.state.name, "checking_account");
      assert.deepEqual(checking.effects, [{ checkId: checking.state.ctx.accountCheckId, hardwareUid: checking.state.ctx.hardwareUid, type: "findUnfinished" }]);
      const back = m.machine.reduce(checking.state, { setup: null, type: "UNFINISHED" });
      assert.equal(back.state.name, "creating_session");
      assert.equal(back.state.ctx.authNotice, null);
      assert.equal(back.state.ctx.sessionAttempts, 1, "a fresh round of session attempts");
    }
  }
  // Once the board holds the claim, it decides.
  const waiting = m.machine.reduce(at("waiting_for_board", { sessionId: SESSION }), { expired: true, type: "SIGNED_OUT" }).state;
  assert.equal(waiting.name, "waiting_for_board");
  assert.equal(waiting.ctx.signedIn, false);
  // Signing out on purpose shows no "expired" notice.
  assert.equal(m.machine.reduce(at("choosing_wifi"), { type: "SIGNED_OUT" }).state.ctx.authNotice, null);
});

test("a set-up board outside the account fails before anything is sent, with nothing to retry", () => {
  const { effects, state } = m.machine.reduce(at("creating_session"), { reason: "not_in_account", step: "create", type: "CLOUD_FAILED" });
  assert.equal(state.name, "failed");
  assert.equal(state.failure.code, "owned_by_other_account");
  assert.equal(state.failure.retryTo, null);
  assert.deepEqual(effects, []);
  const copy = m.copy.failureMessage("owned_by_other_account", null, null);
  assert.equal(copy.primary, "other_account");
});

test("a refused claim takes its reason from the session once it arrives", () => {
  const failed = m.machine.reduce(at("waiting_for_board", { sessionId: SESSION }), {
    event: { event: "claim_failed", final: true, reason: "claim_refused" },
    type: "BOARD_EVENT",
  }).state;
  assert.equal(failed.failure.code, "claim_refused");
  const refined = m.machine.reduce(failed, {
    status: { lastError: "Too many new boards are being added right now. Try again tomorrow.", status: "failed" },
    type: "SESSION_STATUS",
  }).state;
  assert.equal(refined.failure.message, "Too many new boards are being added right now. Try again tomorrow.");
  assert.equal(m.copy.failureMessage(refined.failure.code, null, refined.failure.message).title, "New boards have to wait");
  const owned = m.copy.failureMessage("claim_refused", null, "This board belongs to another account. The owner can remove it in the app, or you can wipe the board to start fresh.");
  assert.equal(owned.title, "This board belongs to another account");
});

test("copy: every S6 failure code has its own words, and waiting lines quote the network", () => {
  for (const [code, detail] of [
    ["cloud_failed", null],
    ["cloud_failed", "cloud_unavailable"],
    ["bind_failed", null],
    ["wifi_failed", null],
    ["no_result", null],
    ["provision_refused", "not_available"],
    ["provision_refused", "busy"],
    ["session_expired", null],
    ["session_cancelled", null],
    ["unreliable_link", null],
  ]) {
    assert.notEqual(m.copy.failureMessage(code, null, detail).title, "Something went wrong", `${code} ${detail}`);
  }
  assert.match(m.copy.waitingLine({ event: "wifi_connected" }, "Home"), /"Home"/);
  assert.match(m.copy.waitingLine(null, ""), /your Wi-Fi/);
});

// --- Config -------------------------------------------------------------------------------------

function jwt(payload) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256", typ: "JWT" })}.${part(payload)}.sig`;
}

test("the page config: the dev default is valid; service-role keys, production and paths are refused", () => {
  const raw = JSON.parse(readFileSync(path.join(m.repoRoot, "web/setup/setup-config.json"), "utf8"));
  const config = validateSetupConfig(raw);
  assert.equal(config.origin, raw.supabaseUrl);
  assert.equal(validateSetupConfig({ supabaseAnonKey: "sb_publishable_abc-123", supabaseUrl: "https://abc.supabase.co" }).supabaseAnonKey, "sb_publishable_abc-123");
  assert.throws(() => validateSetupConfig({ supabaseAnonKey: "sb_secret_abc123", supabaseUrl: "https://abc.supabase.co" }), /not a Supabase key/);
  assert.throws(() => validateSetupConfig({ supabaseAnonKey: "sb_publishable_abc", supabaseUrl: "https://ndaxtojifxnvigelapon.supabase.co" }), /production/);
  assert.throws(() => validateSetupConfig({ supabaseAnonKey: jwt({ ref: "abc", role: "service_role" }), supabaseUrl: "https://abc.supabase.co" }), /anon key/);
  assert.throws(() => validateSetupConfig({ supabaseAnonKey: jwt({ ref: "ndaxtojifxnvigelapon", role: "anon" }), supabaseUrl: "https://ndaxtojifxnvigelapon.supabase.co" }), /production/);
  assert.equal(
    validateSetupConfig({ supabaseAnonKey: jwt({ ref: "ndaxtojifxnvigelapon", role: "anon" }), supabaseUrl: "https://ndaxtojifxnvigelapon.supabase.co" }, { allowProduction: true }).origin,
    "https://ndaxtojifxnvigelapon.supabase.co",
  );
  assert.throws(() => validateSetupConfig({ supabaseAnonKey: jwt({ ref: "abc", role: "anon" }), supabaseUrl: "https://xyz.supabase.co" }), /another project/);
  assert.throws(() => validateSetupConfig({ supabaseAnonKey: jwt({ role: "anon" }), supabaseUrl: "http://abc.supabase.co" }), /https/);
  assert.throws(() => validateSetupConfig({ supabaseAnonKey: jwt({ role: "anon" }), supabaseUrl: "https://abc.supabase.co/rest" }), /bare/);
  assert.ok(setupCsp(config.origin).includes(`connect-src 'self' ${raw.supabaseUrl};`));
  assert.match(setupCsp(config.origin), /script-src 'self';/);
  assert.doesNotMatch(setupCsp(config.origin), /unsafe/);
});

test("no S6 page file logs to the console", () => {
  for (const file of ["lib/setup/cloud.ts", "web/setup/src/supabase-lite.ts", "web/setup/src/fake-cloud.ts", "web/setup/src/main.ts", "web/setup/src/fake-board.ts"]) {
    assert.doesNotMatch(readFileSync(path.join(m.repoRoot, file), "utf8"), /console\.(log|info|debug|warn|error)/, file);
  }
});

// --- An answer that is cut off halfway --------------------------------------------------

test("a cut-off answer is never read as an empty one", async () => {
  const store = m.supabase.memoryStore();
  store.save({ accessToken: "test-access", email: "you@example.com", expiresAt: 9_999_999_999, refreshToken: "test-refresh" });
  const cutOff = (status) => {
    const response = new Response("[", { status });
    response.text = () => Promise.reject(new TypeError("network error"));
    return response;
  };
  let status = 200;
  const backend = m.supabase.createSupabaseLite({
    anonKey: "k",
    fetch: async () => cutOff(status),
    store,
    url: m.fakeCloud.PRACTICE_URL,
  });
  const cloud = m.cloud.createSetupCloud({ backend });
  const offline = (error) => m.supabase.authErrorKind(error) === "offline";
  await assert.rejects(cloud.ownsBoard(UID), offline, "not: this board isn't yours");
  // Ends properly, but is only half an answer.
  const half = m.supabase.createSupabaseLite({ anonKey: "k", fetch: async () => new Response('[{"id":'), store, url: m.fakeCloud.PRACTICE_URL });
  await assert.rejects(half.select("devices", {}), offline);
  for (const text of ["", "{}", "null"]) {
    const empty = m.supabase.createSupabaseLite({ anonKey: "k", fetch: async () => new Response(text), store, url: m.fakeCloud.PRACTICE_URL });
    await assert.rejects(empty.select("devices", {}), offline, `"${text}" is no list`);
  }
  // A refusal keeps its status, also without its text.
  status = 403;
  await assert.rejects(backend.select("devices", {}), { status: 403 });
});

test("keeping the days fails when the answer about the board is cut off", async () => {
  const store = m.supabase.memoryStore();
  store.save({ accessToken: "test-access", email: "you@example.com", expiresAt: 9_999_999_999, refreshToken: "test-refresh" });
  const backend = m.supabase.createSupabaseLite({
    anonKey: "k",
    fetch: async (url) => {
      if (url.includes("device_onboarding_sessions")) return new Response(JSON.stringify([{ device_id: "d1", status: "claimed" }]));
      const response = new Response("[");
      response.text = () => Promise.reject(new TypeError("network error"));
      return response;
    },
    store,
    url: m.fakeCloud.PRACTICE_URL,
  });
  await assert.rejects(m.cloud.createSetupCloud({ backend }).keepDays(SESSION), (error) => m.supabase.authErrorKind(error) === "offline");
});

test("createSession: a sixth board is refused before anything is sent; one of the five is not", async () => {
  const uids = Array.from({ length: 5 }, (_, index) => ({ hardware_uid: `board-${index}`, id: `id-${index}` }));
  const full = recordingBackend({ create_device_onboarding_session: created, "select:devices": () => uids });
  const cloud = m.cloud.createSetupCloud({ backend: full.backend });
  await assert.rejects(cloud.createSession("onboarding", { hardwareUid: UID }), (error) => error.reason === "board_limit");
  assert.equal(full.calls.some(([kind]) => kind === "rpc"), false, "no session is made");
  await cloud.createSession("onboarding", { hardwareUid: "board-2" });

  const four = recordingBackend({ create_device_onboarding_session: created, "select:devices": () => uids.slice(1) });
  await m.cloud.createSetupCloud({ backend: four.backend }).createSession("onboarding", { hardwareUid: UID });
  // Neither is a habit in the app: it has no board.
  const app = recordingBackend({ create_device_onboarding_session: created, "select:devices": () => [...uids.slice(1), { hardware_uid: "app-habit:1", id: "id-app" }] });
  await m.cloud.createSetupCloud({ backend: app.backend }).createSession("onboarding", { hardwareUid: UID });

  // Without an answer the cloud decides, as before.
  const silent = recordingBackend({
    create_device_onboarding_session: created,
    "select:devices": () => {
      throw Object.assign(new Error("Failed to fetch"), { status: 0 });
    },
  });
  await m.cloud.createSetupCloud({ backend: silent.backend }).createSession("onboarding", { hardwareUid: UID });
});

test("restoreDays: a new, empty board takes the habit started in the app; one that may have days keeps them", async () => {
  const boardId = "aaaaaaaa-2222-4333-8444-555555555555";
  const deviceId = "bbbbbbbb-2222-4333-8444-555555555555";
  const noDays = Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false));
  const joined = "2026-12-26T10:00:00Z";
  const report = (more = {}) => [{ board_days: noDays, created_at: "2026-12-26T10:00:03Z", day_log: { bits: "0".repeat(42), end: "2026-12-26", n: 168 }, ...more }];
  const handlers = (habit, reports = report) => ({
    "select:device_onboarding_sessions": () => [{ claimed_at: joined, device_id: deviceId, status: "claimed" }],
    "select:device_runtime_snapshots": () => reports(),
    "select:devices": (query) => (query.in_app ? habit() : [{ id: deviceId, recovery_state: "ready" }]),
  });
  const names = (calls) => calls.filter(([kind]) => kind === "rpc").map(([, name]) => name);

  const moved = recordingBackend(handlers(() => [{ board_id: boardId }]));
  assert.equal(await m.cloud.createSetupCloud({ backend: moved.backend }).restoreDays(SESSION), "app");
  assert.deepEqual(names(moved.calls), ["move_app_habit_to_board", "complete_device_onboarding_session"]);
  const { p_request_id: _request, ...args } = moved.calls.find(([, name]) => name === "move_app_habit_to_board")[2];
  assert.deepEqual(args, { p_replaces_days: false, p_source_board_id: boardId, p_target_device_id: deviceId });

  const asked = recordingBackend(handlers(() => [{ board_id: boardId }]));
  assert.equal(await m.cloud.createSetupCloud({ backend: asked.backend }).restoreDays(SESSION, { ask: true }), false);
  assert.deepEqual(names(asked.calls), []);

  // The board says itself whether it holds days. A move would replace them.
  const oneDay = noDays.map((week, row) => (row === 3 ? [true, ...week.slice(1)] : week));
  for (const more of [{ board_days: oneDay }, { day_log: { bits: `${"0".repeat(41)}8`, end: "2026-12-26", n: 168 } }, { day_log: "?" }, { board_days: null }]) {
    const full = recordingBackend(handlers(() => [{ board_id: boardId }], () => report(more)));
    assert.equal(await m.cloud.createSetupCloud({ backend: full.backend }).restoreDays(SESSION), false);
    assert.deepEqual(names(full.calls), []);
  }

  // What it reported before it joined says nothing: wait for the next report, but not forever.
  let asks = 0;
  const waits = [];
  const sleep = async (ms) => void waits.push(ms);
  const early = () => report({ created_at: "2026-12-26T09:59:59Z" });
  const late = recordingBackend(handlers(() => [{ board_id: boardId }], () => ((asks += 1) < 4 ? (asks === 1 ? [] : early()) : report())));
  assert.equal(await m.cloud.createSetupCloud({ backend: late.backend, sleep }).restoreDays(SESSION), "app");
  assert.equal(waits.length, 3);
  waits.length = 0;
  const silent = recordingBackend(handlers(() => [{ board_id: boardId }], early));
  assert.equal(await m.cloud.createSetupCloud({ backend: silent.backend, sleep }).restoreDays(SESSION), false);
  assert.equal(waits.reduce((sum, ms) => sum + ms, 0), 20_000);
  assert.deepEqual(names(silent.calls), []);

  // Nobody started one, or the server doesn't know them yet: the habit step comes as always.
  for (const habit of [() => [], () => { throw Object.assign(new Error("column devices.in_app does not exist"), { code: "42703", status: 400 }); }]) {
    const none = recordingBackend(handlers(habit));
    assert.equal(await m.cloud.createSetupCloud({ backend: none.backend }).restoreDays(SESSION), false);
    assert.deepEqual(names(none.calls), []);
  }

  // The server refused, or only its answer got lost: the board itself says which.
  for (const [carries, answer, sent] of [[boardId, "app", ["move_app_habit_to_board", "complete_device_onboarding_session"]], ["its-own", false, ["move_app_habit_to_board"]]]) {
    const unsure = recordingBackend({
      ...handlers(() => [{ board_id: boardId }]),
      move_app_habit_to_board: () => {
        throw Object.assign(new Error("Failed to fetch"), { status: 0 });
      },
      "select:devices": (query) => (query.in_app ? [{ board_id: boardId }] : query.select === "board_id" ? [{ board_id: carries }] : [{ id: deviceId, recovery_state: "ready" }]),
    });
    assert.equal(await m.cloud.createSetupCloud({ backend: unsure.backend }).restoreDays(SESSION), answer);
    assert.deepEqual(names(unsure.calls), sent);
  }

  // The connection is gone for a moment: the board is asked again, and never named anew while it carries the habit.
  for (const [fails, answer] of [[3, "app"], [Infinity, false]]) {
    let checks = 0;
    waits.length = 0;
    const gone = recordingBackend({
      ...handlers(() => [{ board_id: boardId }]),
      move_app_habit_to_board: () => {
        throw Object.assign(new Error("Failed to fetch"), { status: 0 });
      },
      "select:devices": (query) => {
        if (query.in_app) return [{ board_id: boardId }];
        if (query.select !== "board_id") return [{ id: deviceId, recovery_state: "ready" }];
        checks += 1;
        if (checks <= fails) throw Object.assign(new Error("Failed to fetch"), { status: 0 });
        return [{ board_id: boardId }];
      },
    });
    assert.equal(await m.cloud.createSetupCloud({ backend: gone.backend, sleep }).restoreDays(SESSION), answer);
    assert.equal(checks, 4);
    assert.equal(waits.length, 3);
  }

  // The move went through and the end of setup didn't: trying again doesn't move twice.
  let ends = 0;
  const lost = recordingBackend({
    ...handlers(() => [{ board_id: boardId }]),
    complete_device_onboarding_session: () => {
      ends += 1;
      if (ends === 1) throw Object.assign(new Error("Failed to fetch"), { status: 0 });
    },
  });
  const cloud = m.cloud.createSetupCloud({ backend: lost.backend });
  await assert.rejects(cloud.restoreDays(SESSION));
  assert.equal(await cloud.restoreDays(SESSION), "app");
  assert.equal(names(lost.calls).filter((name) => name === "move_app_habit_to_board").length, 1);
});
