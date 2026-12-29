import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// Review fixes for the S6 setup page: stale cloud results, request timeouts,
// refresh rules, secrets kept out of logs, the Wi-Fi form rules, practice mode
// off localhost, provisioning without a claim token. No network: every fetch
// is the practice cloud or a stub.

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
const S1 = "11111111-2222-4333-8444-555555555555";
const S2 = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const TOKEN = "b".repeat(36);
const PASSWORD = "correct horse battery";
const FAST = { answerTimeoutMs: 80, infoWindowMs: 400, listenMs: 60, probeAskAfterMs: 10, resetPulseMs: 1, scanTimeoutMs: 80 };

function at(name, ctx = {}) {
  const base = m.machine.initialSetupState({ signedIn: true });
  return { ...base, ctx: { ...base.ctx, hardwareUid: UID, path: "usb", ...ctx }, name };
}

// --- 1. Stale cloud results --------------------------------------------------------------

test("a late bind of the session from before a sign-out does not pass for the new one", () => {
  const { reduce } = m.machine;
  let state = at("binding", { claimToken: TOKEN, sessionId: S1 });
  state = reduce(state, { type: "SIGNED_OUT" }).state;
  assert.equal(state.name, "signing_in");
  state = reduce(state, { type: "SIGNED_IN" }).state;
  assert.equal(state.name, "checking_account");
  state = reduce(state, { setup: null, type: "UNFINISHED" }).state;
  assert.equal(state.name, "creating_session");
  const created = reduce(state, { claimToken: TOKEN, sessionId: S2, type: "SESSION_CREATED" });
  state = created.state;
  assert.equal(state.name, "binding");
  assert.deepEqual(created.effects, [{ hardwareUid: UID, sessionId: S2, type: "bind" }]);

  // S1's bind finishing now is dropped, so are its failures.
  assert.equal(reduce(state, { sessionId: S1, type: "BOUND" }).state.name, "binding");
  assert.equal(reduce(state, { sessionId: S1, step: "bind", type: "CLOUD_FAILED" }).state.name, "binding");
  assert.equal(reduce(state, { reason: "signed_out", sessionId: S1, step: "bind", type: "CLOUD_FAILED" }).state.name, "binding");
  // S2's own result moves on.
  assert.equal(reduce(state, { sessionId: S2, type: "BOUND" }).state.name, "choosing_wifi");
  // A stale bind failure cannot fail a session still being made either.
  assert.equal(reduce(at("creating_session"), { sessionId: S1, step: "bind", type: "CLOUD_FAILED" }).state.name, "creating_session");
});

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

function until(runner, predicate, ms = 4000) {
  if (predicate(runner.snapshot())) return Promise.resolve(runner.snapshot());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`timed out in ${runner.snapshot().state.name}`));
    }, ms);
    const stop = runner.subscribe((snapshot) => {
      if (predicate(snapshot)) {
        clearTimeout(timer);
        queueMicrotask(stop);
        resolve(snapshot);
      }
    });
  });
}

async function practiceFlow(scenario, { log, wrapCloud } = {}) {
  const practice = m.fakeCloud.createPracticeCloud({ hardwareUid: m.fake.FAKE_UID, latencyMs: 0, scenario });
  const board = await m.fake.createFakeBoard({ cloud: practice, scenario, speed: 0 });
  const device = m.usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: FAST,
  });
  const auth = m.supabase.createSupabaseLite({
    anonKey: m.fakeCloud.PRACTICE_ANON_KEY,
    fetch: practice.fetch,
    store: m.supabase.memoryStore(),
    url: m.fakeCloud.PRACTICE_URL,
  });
  const base = m.cloud.createSetupCloud({ backend: auth, log, pollMs: 15, sleep: async () => undefined, timezone: () => "Europe/Amsterdam" });
  const cloud = wrapCloud ? wrapCloud(base) : base;
  const runner = m.run.createSetupRunner({
    browserSupported: true,
    cloud,
    device,
    faultOf: m.usb.usbFaultOf,
    release: board.release,
    setTimer(fn, ms) {
      const handle = setTimeout(fn, Math.min(ms, 1500));
      handle.unref?.();
      return handle;
    },
  });
  auth.onAuthChange((change) => {
    if (change === "signed_in") runner.send({ type: "SIGNED_IN" });
    else runner.send({ expired: change === "expired", type: "SIGNED_OUT" });
  });
  return { auth, board, practice, runner };
}

async function toSignIn(flow) {
  flow.runner.start();
  await until(flow.runner, (s) => s.state.name === "plan_ready");
  flow.runner.accept({ erase: false });
  await until(flow.runner, (s) => s.state.name === "signing_in");
  await flow.auth.requestCode("you@example.com");
}

test("runner: a session made for the sign-in before a sign-out is never used after it", async () => {
  const gates = [];
  const flow = await practiceFlow("ready", {
    wrapCloud: (cloud) => ({
      ...cloud,
      createSession(flowKind, context) {
        const gate = deferred();
        gates.push(gate);
        return gate.promise.then(() => cloud.createSession(flowKind, context));
      },
    }),
  });
  await toSignIn(flow);
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  await until(flow.runner, (s) => s.state.name === "creating_session");
  await flow.auth.signOut();
  assert.equal(flow.runner.snapshot().state.name, "signing_in");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  await until(flow.runner, (s) => s.state.name === "creating_session");
  // The account check comes first, so the second request starts a moment later.
  for (let i = 0; i < 200 && gates.length < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal(gates.length, 2);
  // The first request answers late: dropped.
  gates[0].resolve();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(flow.runner.snapshot().state.name, "creating_session");
  gates[1].resolve();
  const wifi = await until(flow.runner, (s) => s.state.name === "choosing_wifi");
  const sessions = flow.practice.world.sessions;
  assert.equal(sessions.length, 2);
  assert.equal(wifi.state.ctx.sessionId, sessions[1].id, "the second request's session, bound");
  assert.equal(sessions[1].boundHardwareUid, m.fake.FAKE_UID);
  flow.runner.cancel();
  flow.runner.dispose();
});

test("a refused password keeps the session and token; the retry reuses them; final outcomes drop them", () => {
  const { reduce } = m.machine;
  const waiting = reduce(at("sending", { claimToken: TOKEN, provisionSent: true, sessionId: S1 }), {
    ack: { accepted: true, next_step: "connect_to_cloud" },
    type: "PROVISION_ACK",
  }).state;
  assert.equal(waiting.ctx.claimToken, TOKEN, "kept in memory while the board works");
  const started = reduce(waiting, { event: { event: "wifi_connecting" }, type: "BOARD_EVENT" }).state;
  assert.equal(started.ctx.attemptStarted, true);
  const refused = reduce(waiting, {
    event: { event: "wifi_failed", final: true, message: "The router refused the password.", reason: "wrong_password", wifi_reason: 15 },
    type: "BOARD_EVENT",
  });
  assert.equal(refused.state.name, "choosing_wifi");
  assert.equal(refused.effects.some((effect) => effect.type === "createSession"), false, "no new session");
  assert.equal(refused.state.ctx.claimToken, TOKEN);
  assert.equal(refused.state.ctx.sessionId, S1);
  // The reverted line after it changes nothing.
  const after = reduce(refused.state, { event: { event: "reverted", reason: "wrong_password", wifi_reason: 15 }, type: "BOARD_EVENT" }).state;
  assert.equal(after.name, "choosing_wifi");
  const sent = reduce(after, { password: PASSWORD, ssid: "Home", type: "WIFI_ENTERED" });
  assert.equal(sent.state.name, "sending");
  assert.equal(sent.effects[0].payload.onboarding_session_id, S1);
  assert.equal(sent.effects[0].payload.claim_token, TOKEN);

  // Final outcomes, cancel and sign-out drop it.
  for (const event of [
    { event: { event: "claimed" }, type: "BOARD_EVENT" },
    { event: { event: "claim_failed", final: true, message: "This board belongs to another account.", reason: "claim_refused" }, type: "BOARD_EVENT" },
    { event: { event: "wifi_failed", final: true, reason: "deadline", wifi_reason: 201 }, type: "BOARD_EVENT" },
    { event: { event: "reverted", reason: "cancelled" }, type: "BOARD_EVENT" },
    { status: { status: "claimed" }, type: "SESSION_STATUS" },
    { status: { status: "expired" }, type: "SESSION_STATUS" },
    { type: "CANCEL" },
    { type: "SIGNED_OUT" },
  ]) {
    assert.equal(reduce(started, event).state.ctx.claimToken, null, JSON.stringify(event));
  }
});

test("after a refused password and a sign-out the board can be set up without an account; a claimed board can't", async () => {
  const { reduce } = m.machine;
  // The sign-in screen offers it by this value (signInScreen in web/setup/src/main.ts).
  const waiting = reduce(at("sending", { claimToken: TOKEN, provisionSent: true, sessionId: S1 }), {
    ack: { accepted: true, next_step: "connect_to_cloud" },
    type: "PROVISION_ACK",
  }).state;
  const refused = reduce(waiting, { event: { event: "wifi_failed", final: true, reason: "wrong_password" }, type: "BOARD_EVENT" }).state;
  const refusedOut = reduce(refused, { type: "SIGNED_OUT" }).state;
  assert.equal(refusedOut.name, "signing_in");
  assert.equal(refusedOut.ctx.provisionSent, false);
  // Another try counts again.
  assert.equal(reduce(refused, { password: PASSWORD, ssid: "Home", type: "WIFI_ENTERED" }).state.ctx.provisionSent, true);

  const claimed = reduce(waiting, { event: { event: "claimed" }, type: "BOARD_EVENT" }).state;
  for (const expired of [false, true]) {
    const claimedOut = reduce(claimed, { expired, type: "SIGNED_OUT" }).state;
    assert.equal(claimedOut.name, "signing_in");
    assert.equal(claimedOut.ctx.provisionSent, true);
  }
  const page = await readFile(new URL("../web/setup/src/main.ts", import.meta.url), "utf8");
  assert.match(page, /const noAccount = !canGoBack && !provisionSent && info/);
});

// --- Provisioning needs a claim token ----------------------------------------------------

test("provisioning is refused without a claim token, in the machine and in the USB adapter", async () => {
  const { reduce } = m.machine;
  for (const ctx of [{ claimToken: null, sessionId: S1 }, { claimToken: TOKEN, sessionId: null }, {}]) {
    const result = reduce(at("choosing_wifi", ctx), { password: PASSWORD, ssid: "Home", type: "WIFI_ENTERED" });
    assert.equal(result.effects.some((effect) => effect.type === "provision"), false);
    assert.equal(result.state.name, "creating_session");
  }
  const board = await m.fake.createFakeBoard({ scenario: "ready", speed: 0 });
  const device = m.usb.createUsbSetup({ fetchPart: board.fetchPart, openLoader: board.openLoader, release: board.release, requestPort: board.requestPort, timing: FAST });
  for (const payload of [
    { claim_token: "", onboarding_session_id: S1, schema_version: 1, wifi_password: PASSWORD, wifi_ssid: "Home" },
    { claim_token: TOKEN, onboarding_session_id: "", schema_version: 1, wifi_password: PASSWORD, wifi_ssid: "Home" },
  ]) {
    const ack = await device.link.provision(payload);
    assert.deepEqual(ack, { accepted: false, message: "missing_claim", next_step: "retry" });
  }
  assert.equal(board.world.provisions ?? 0, 0, "nothing reached the board");
});

// --- The Supabase client --------------------------------------------------------------------

function json(status, body) {
  return new Response(body === undefined ? "" : JSON.stringify(body), { headers: { "Content-Type": "application/json" }, status });
}

function stubClient(handler, { now = () => 1_000_000_000_000, session, store, timeoutMs } = {}) {
  const calls = [];
  const backing = store ?? m.supabase.memoryStore();
  if (session) backing.save(session);
  const auth = m.supabase.createSupabaseLite({
    anonKey: "anon",
    fetch: (url, init) => {
      calls.push(url);
      return handler(url, init, calls.length);
    },
    now,
    store: backing,
    timeoutMs,
    url: "https://stub.invalid",
  });
  const changes = [];
  auth.onAuthChange((change) => changes.push(change));
  return { auth, calls, changes };
}

const FRESH = { accessToken: "acc-1", email: "you@example.com", expiresAt: 1_000_000_000 + 3600, refreshToken: "ref-1" };
const STALE = { ...FRESH, expiresAt: 1_000_000_000 + 10 };
const renewed = () => json(200, { access_token: "acc-2", expires_in: 3600, refresh_token: "ref-2" });

test("a request that hangs ends after the timeout as offline", async () => {
  const { auth } = stubClient(
    (url, init) =>
      new Promise((_, reject) => {
        init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      }),
    { session: FRESH, timeoutMs: 30 },
  );
  const started = Date.now();
  await assert.rejects(auth.rpc("create_device_onboarding_session", {}), (error) => {
    assert.equal(m.supabase.authErrorKind(error), "offline");
    assert.equal(error.status, 0);
    return true;
  });
  assert.ok(Date.now() - started < 1000);
  await assert.rejects(auth.requestCode("you@example.com"), (error) => m.supabase.authErrorKind(error) === "offline");
  assert.equal(auth.isSignedIn(), true, "a timeout keeps the sign-in");
  assert.equal(m.supabase.REQUEST_TIMEOUT_MS, 20_000);
});

test("a body that stalls after the headers also times out", async () => {
  const { auth } = stubClient(
    (url, init) =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () => new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))),
      }),
    { session: FRESH, timeoutMs: 30 },
  );
  await assert.rejects(auth.rpc("x", {}), (error) => error.status === 0);
});

test("a rate-limited refresh (429) keeps the sign-in; a refused one (400) ends it", async () => {
  const limited = stubClient((url) => (url.includes("grant_type=refresh_token") ? json(429, { msg: "Too many requests" }) : json(200, [])), { session: STALE });
  await assert.rejects(limited.auth.rpc("x", {}), (error) => error.status === 429);
  assert.equal(limited.auth.isSignedIn(), true);
  assert.deepEqual(limited.changes, []);

  const refused = stubClient((url) => (url.includes("grant_type=refresh_token") ? json(400, { error_code: "refresh_token_not_found" }) : json(200, [])), { session: STALE });
  await assert.rejects(refused.auth.rpc("x", {}));
  assert.equal(refused.auth.isSignedIn(), false);
  assert.deepEqual(refused.changes, ["expired"]);
});

test("the 401 retry is bounded: one refresh, one more try, then the error", async () => {
  const { auth, calls } = stubClient((url) => (url.includes("grant_type=refresh_token") ? renewed() : json(401, { message: "JWT expired" })), { session: FRESH });
  await assert.rejects(auth.rpc("x", {}), (error) => error.status === 401);
  assert.equal(calls.filter((url) => url.includes("/rpc/x")).length, 2);
  assert.equal(calls.filter((url) => url.includes("grant_type=refresh_token")).length, 1);
});

test("a request is never sent again with the next person's sign-in", async () => {
  const OTHER = { ...FRESH, accessToken: "acc-other", email: "other@example.com", refreshToken: "ref-other" };
  // The other tab's sign-in is noticed before the 401 arrives, or only while renewing.
  for (const noticed of ["before", "while renewing"]) {
    let stored = FRESH;
    let otherTab = () => undefined;
    const store = { exclusive: (task) => task(), load: () => stored, onOtherTabChange: (cb) => (otherTab = cb), save: (next) => (stored = next) };
    const tokens = [];
    const { auth } = stubClient(
      async (url, init) => {
        assert.ok(url.includes("/rpc/show"), "nothing is renewed");
        tokens.push(init.headers.Authorization);
        stored = OTHER;
        if (noticed === "before") otherTab();
        return json(401, { message: "JWT expired" });
      },
      { store },
    );
    await assert.rejects(auth.rpc("show", {}), (error) => error.status === 409);
    assert.deepEqual(tokens, ["Bearer acc-1"]);
    assert.equal(auth.email(), "other@example.com");
    assert.equal(auth.isSignedIn(), true, "the next person stays signed in");
  }
});

test("refresh is single-flight: calls that need it at once share one renewal", async () => {
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { auth, calls } = stubClient(
    async (url, init) => {
      if (url.includes("grant_type=refresh_token")) {
        await gate;
        return renewed();
      }
      assert.equal(init.headers.Authorization, "Bearer acc-2", "every call uses the renewed token");
      return json(200, []);
    },
    { session: STALE },
  );
  const pending = [auth.rpc("a", {}), auth.rpc("b", {}), auth.select("devices", { select: "id" }), auth.refreshAuth()];
  await new Promise((resolve) => setTimeout(resolve, 10));
  release();
  await Promise.all(pending);
  assert.equal(calls.filter((url) => url.includes("grant_type=refresh_token")).length, 1);
});

test("malformed sessionStorage content loads as signed out", () => {
  for (const raw of ["{not json", "null", "[]", '"text"', "42", '{"accessToken":1,"refreshToken":"r","expiresAt":1,"email":null}', '{"accessToken":"a","refreshToken":"r"}']) {
    const storage = { getItem: () => raw, removeItem() {}, setItem() {} };
    const { auth } = stubClient(() => json(200, {}), { store: m.supabase.storageStore(storage, "k") });
    assert.equal(auth.isSignedIn(), false, raw);
    assert.equal(auth.email(), null);
  }
  const throwing = { getItem: () => { throw new Error("SecurityError"); }, removeItem() {}, setItem() {} };
  assert.equal(m.supabase.storageStore(throwing, "k").load(), null);
});

// --- Secrets stay out of every log ---------------------------------------------------------

test("no token, code, Wi-Fi password or claim token reaches the run log or the console", async () => {
  const lines = [];
  const original = {};
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    original[level] = console[level];
    console[level] = (...args) => lines.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
  }
  try {
    for (const scenario of ["wrong_code", "wrong_password", "expired_sign_in"]) {
      const flow = await practiceFlow(scenario, { log: (event, details) => lines.push(`${event} ${JSON.stringify(details ?? {})}`) });
      const snapshots = [];
      flow.runner.subscribe((s) => snapshots.push(JSON.stringify(s)));
      await toSignIn(flow);
      if (scenario === "wrong_code") {
        await assert.rejects(flow.auth.verifyCode("you@example.com", "999999"));
      }
      await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
      if (scenario === "expired_sign_in") {
        await until(flow.runner, (s) => s.state.name === "signing_in" && s.state.ctx.authNotice === "expired");
        await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
      }
      await until(flow.runner, (s) => s.state.name === "choosing_wifi");
      flow.runner.send({ password: PASSWORD, ssid: "Home", type: "WIFI_ENTERED" });
      if (scenario === "wrong_password") {
        await until(flow.runner, (s) => s.state.name === "choosing_wifi" && Boolean(s.state.ctx.wifiError));
        flow.runner.send({ password: PASSWORD, ssid: "Home", type: "WIFI_ENTERED" });
      }
      // The habit step too: its text and calls must not carry a secret either.
      await until(flow.runner, (s) => s.state.name === "naming");
      flow.runner.send({ habit: { dailyMinimum: "one page", name: "Read", weeklyTarget: 3 }, type: "HABIT_ENTERED" });
      const done = await until(flow.runner, (s) => s.state.name === "done");
      assert.equal(done.state.ctx.claimToken, null);
      const secrets = [
        PASSWORD,
        m.fakeCloud.PRACTICE_CODE,
        ...flow.practice.world.sessions.map((s) => s.claimToken),
        ...[1, 2, 3, 4, 5].flatMap((n) => [`practice-access-${n}`, `practice-refresh-${n}`]),
      ];
      for (const secret of secrets) {
        for (const line of lines) assert.equal(line.includes(secret), false, `${scenario}: a secret reached the log`);
      }
      for (const snapshot of snapshots) {
        assert.equal(snapshot.includes(PASSWORD), false, "no password in a snapshot");
        assert.equal(snapshot.includes(m.fakeCloud.PRACTICE_CODE), false, "no code in a snapshot");
        assert.doesNotMatch(snapshot, /practice-(access|refresh)-/, "no sign-in token in a snapshot");
      }
      flow.runner.cancel();
      flow.runner.dispose();
    }
  } finally {
    Object.assign(console, original);
  }
  assert.ok(lines.some((line) => line.startsWith("session_created")), "the log sink was wired");
});

// --- Page rules ----------------------------------------------------------------------------

test("practice mode loads only on a local host, or on the marked practice copy", () => {
  const { assertPracticeHost, practiceRequested } = m.pageRules;
  for (const host of ["localhost", "127.0.0.1", "[::1]"]) assert.equal(practiceRequested("?fake=board", host), true);
  for (const host of ["setup.addone.app", "example.com", "localhost.example.com", "127.0.0.2", ""]) {
    assert.equal(practiceRequested("?fake=board", host), false, host);
    assert.throws(() => assertPracticeHost({ location: { hostname: host } }), /local development host/);
  }
  assert.equal(practiceRequested("?fake=other", "localhost"), false);
  assert.doesNotThrow(() => assertPracticeHost({ location: { hostname: "127.0.0.1" } }));
  assert.doesNotThrow(() => assertPracticeHost({}));

  // The build marks the practice copy; an unmarked page stays closed whatever its address says.
  const copy = { documentElement: { dataset: { practice: "yes" } } };
  const plain = { documentElement: { dataset: {} } };
  assert.equal(practiceRequested("", "example.com", copy), true);
  assert.equal(practiceRequested("?fake=board&practice=yes", "example.com", plain), false);
  assert.doesNotThrow(() => assertPracticeHost({ document: copy, location: { hostname: "example.com" } }));
  assert.throws(() => assertPracticeHost({ document: plain, location: { hostname: "example.com" } }), /local development host/);

  // The practice modules check by themselves too.
  const had = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { configurable: true, value: { hostname: "setup.addone.app" } });
  try {
    assert.throws(() => m.fakeCloud.createPracticeCloud({ hardwareUid: UID, scenario: "ready" }), /local development host/);
    return assert.rejects(m.fake.createFakeBoard({ scenario: "ready" }), /local development host/);
  } finally {
    if (had) Object.defineProperty(globalThis, "location", had);
    else delete globalThis.location;
  }
});

test("the Wi-Fi password field is emptied as it is read", () => {
  const field = { value: PASSWORD };
  assert.equal(m.pageRules.takeFieldValue(field), PASSWORD);
  assert.equal(field.value, "");
});

test("Wi-Fi form errors name their field; the page is held while the board works", () => {
  const { checkWifiForm, holdsPage } = m.pageRules;
  assert.deepEqual(checkWifiForm("  Home ", PASSWORD), { ok: true, ssid: "Home" });
  assert.deepEqual(checkWifiForm("   ", PASSWORD), { field: "ssid", message: "Enter the network name.", ok: false, ssid: "" });
  assert.equal(checkWifiForm("x".repeat(33), "").field, "ssid");
  assert.equal(checkWifiForm("Home", "p".repeat(64)).field, "password");
  assert.equal(checkWifiForm("Ho\u0007me", "fine").field, "ssid");
  assert.equal(checkWifiForm("Home", "bad\u0000pw").field, "password");
  for (const check of [checkWifiForm("", PASSWORD), checkWifiForm("Home", `${PASSWORD}\u0000`)]) {
    assert.equal(check.message.includes(PASSWORD), false, "an error never echoes the password");
  }
  for (const name of ["flashing", "sending", "waiting_for_board"]) assert.equal(holdsPage(name), true);
  for (const name of ["choose_path", "choosing_wifi", "done", "failed", "signing_in"]) assert.equal(holdsPage(name), false);
});

test("copy: no Try again where the answer stays the same; the waiting copy names the limit", () => {
  const { failureMessage } = m.copy;
  const limit = failureMessage("claim_refused", null, "Too many new boards are being added right now. Try again tomorrow.");
  assert.equal(limit.noRetry, true);
  assert.equal(failureMessage("claim_failed", null, "This board belongs to another account.").noRetry, true);
  assert.equal(failureMessage("owned_by_other_account", null, null).noRetry, true);
  assert.notEqual(failureMessage("session_expired", null, null).noRetry, true);
  const late = failureMessage("no_result", null, null);
  assert.match(late.body, /20 minutes/);
  assert.match(m.copy.waitingLine({ event: "wifi_failed" }, "Home"), /every minute\.$/);
});

// --- The firmware's final setup_provision wire behaviour ---------------------------------

test("event lines: wifi_reason is kept, a reason on claim_retry is optional, final only where sent", () => {
  const parse = (fields) => m.protocol.parseBoardLine(JSON.stringify({ type: "setup_event", ...fields }));
  assert.deepEqual(parse({ event: "wifi_failed", final: false, message: "Network not found.", wifi_reason: 201 }).event, {
    event: "wifi_failed",
    final: false,
    message: "Network not found.",
    wifi_reason: 201,
  });
  assert.deepEqual(parse({ event: "claim_retry", reason: "session_not_bound" }).event, { event: "claim_retry", reason: "session_not_bound" });
  assert.deepEqual(parse({ event: "claim_retry" }).event, { event: "claim_retry" });
  assert.deepEqual(parse({ event: "reverted", reason: "deadline", wifi_reason: 201 }).event, { event: "reverted", reason: "deadline", wifi_reason: 201 });
  for (const bad of [0, -1, 1.5, "15", 256]) {
    assert.equal("wifi_reason" in parse({ event: "wifi_failed", final: false, wifi_reason: bad }).event, false, String(bad));
  }
  // The firmware writes a newline before each event line.
  assert.equal(m.protocol.parseBoardLine(`\n${JSON.stringify({ event: "claimed", type: "setup_event" })}`.trim()).kind, "setup_event");
});

test("a pairing refusal is told apart from not_available; other codes pass as sent", () => {
  const { refusalCode } = m.usb;
  assert.equal(refusalCode("not_available", "This board needs pairing first."), "pairing_required");
  assert.equal(refusalCode("not_available", "This firmware cannot set up Wi-Fi over USB yet. Use the AddOne app."), "not_available");
  for (const code of ["busy", "storage_failed", "invalid_payload", "check_mismatch"]) assert.equal(refusalCode(code, "x"), code);
  assert.equal(refusalCode(null, null), null);
});

test("an ending line from the attempt before (flushed after the new answer) does not end the new one", () => {
  const { reduce } = m.machine;
  let state = at("choosing_wifi", { claimToken: TOKEN, sessionId: S1 });
  state = reduce(state, { password: PASSWORD, ssid: "Home", type: "WIFI_ENTERED" }).state;
  assert.equal(state.ctx.attemptStarted, false);
  // In sending, and after the ack: the old attempt's reverted is dropped.
  state = reduce(state, { event: { event: "reverted", reason: "wrong_password", wifi_reason: 15 }, type: "BOARD_EVENT" }).state;
  assert.equal(state.ctx.boardEvent, null);
  state = reduce(state, { ack: { accepted: true, next_step: "connect_to_cloud" }, type: "PROVISION_ACK" }).state;
  state = reduce(state, { event: { event: "hotspot_reopened", reason: "no_network", wifi_reason: 15 }, type: "BOARD_EVENT" }).state;
  assert.equal(state.name, "waiting_for_board");
  // This attempt's own lines count.
  state = reduce(state, { event: { event: "wifi_connecting" }, type: "BOARD_EVENT" }).state;
  const stopped = reduce(state, { event: { event: "reverted", reason: "cancelled" }, type: "BOARD_EVENT" }).state;
  assert.deepEqual([stopped.name, stopped.failure.code, stopped.failure.message], ["failed", "board_stopped", "cancelled"]);
  // A non-final wifi_failed keeps waiting.
  const trying = reduce(state, { event: { event: "wifi_failed", final: false, message: "Network not found.", wifi_reason: 201 }, type: "BOARD_EVENT" }).state;
  assert.equal(trying.name, "waiting_for_board");
});

test("the board's refusal stays; the session fills in only what the board could not name", () => {
  const { reduce } = m.machine;
  const named = { ...at("failed"), failure: { code: "claim_refused", message: "This board belongs to another account.", retryTo: "creating_session" } };
  const kept = reduce(named, { status: { lastError: "Too many new boards are being added right now. Try again tomorrow.", status: "failed" }, type: "SESSION_STATUS" }).state;
  assert.equal(kept.failure.message, "This board belongs to another account.");
  const generic = { ...named, failure: { ...named.failure, message: "AddOne did not accept this board." } };
  const filled = reduce(generic, { status: { lastError: "Too many new boards are being added right now. Try again tomorrow.", status: "failed" }, type: "SESSION_STATUS" }).state;
  assert.match(filled.failure.message, /Too many new boards/);
});

test("copy: each board answer and refusal class has its own words; unknown board text is never shown", () => {
  const { failureMessage, waitingHint } = m.copy;
  const titles = new Set();
  for (const code of ["not_available", "pairing_required", "busy", "storage_failed", "invalid_payload", "missing_claim"]) {
    const message = failureMessage("provision_refused", null, code);
    titles.add(message.title);
  }
  assert.equal(titles.size, 6);
  assert.notEqual(failureMessage("provision_refused", null, "busy").primary, "start_over");
  assert.match(failureMessage("provision_refused", null, "busy").body, /Wait a minute/);
  assert.match(failureMessage("provision_refused", null, "pairing_required").body, /AddOne app/);
  for (const [text, title] of [
    ["Too many new boards are being added right now.", "New boards have to wait"],
    ["This account has added the maximum number of new boards for now.", "Board limit reached"],
    ["New boards cannot be added right now.", "New boards are paused"],
    ["This board needs current firmware.", "Firmware update needed"],
    ["This board belongs to another account.", "This board belongs to another account"],
  ]) {
    assert.equal(failureMessage("claim_refused", null, text).title, title, text);
  }
  const strange = failureMessage("claim_refused", null, "<b>Something new</b> from a board");
  assert.equal(strange.title, "AddOne did not accept this board");
  assert.doesNotMatch(strange.body, /Something new/);
  assert.equal(failureMessage("wifi_failed", null, "storage_failed").title, "The board could not save the setup");
  assert.match(failureMessage("wifi_failed", null, "deadline").body, /20 minutes/);
  assert.equal(waitingHint({ event: "wifi_failed", final: false, wifi_reason: 201 }).startsWith("Network not found yet."), true);
  assert.match(waitingHint({ event: "wifi_failed", final: false, message: "The router refused the password.", wifi_reason: 15 }), /refused the password/);
  assert.match(waitingHint({ event: "wifi_failed", final: false, message: "The board could not join the network yet.", wifi_reason: 2 }), /could not join/);
  assert.equal(waitingHint({ event: "wifi_failed", final: true, reason: "deadline" }), null);
  assert.equal(waitingHint({ event: "claim_retry" }), null);
});

test("lines: the happy path is wifi_connecting, wifi_connected, any claim_retry, claimed", async () => {
  const flow = await practiceFlow("ready");
  const events = [];
  // The adapter's events, through the runner's board events.
  flow.runner.subscribe((s) => {
    const event = s.state.ctx.boardEvent;
    if (event && JSON.stringify(events.at(-1)) !== JSON.stringify(event)) events.push(event);
  });
  await toSignIn(flow);
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  await until(flow.runner, (s) => s.state.name === "choosing_wifi");
  flow.runner.send({ password: PASSWORD, ssid: "Home", type: "WIFI_ENTERED" });
  await until(flow.runner, (s) => s.state.name === "naming");
  const names = events.map((e) => e.event).filter((name) => name !== "claim_retry");
  assert.deepEqual(names, ["wifi_connecting", "wifi_connected", "claimed"]);
  flow.runner.dispose();
});
