import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The whole page flow after the firmware (design 1.1 steps 5-11, 5.4), with
// the real runner, USB adapter, cloud adapter and Supabase client, against
// the practice board and the practice cloud. Every scenario the practice
// mode offers for this part is walked here. No network.

let m;
let cleanup = async () => undefined;

before(async () => {
  m = await loadWebSetupModules();
  cleanup = m.cleanup;
});

after(async () => {
  await cleanup();
});

const FAST = { answerTimeoutMs: 80, infoWindowMs: 400, listenMs: 60, probeAskAfterMs: 10, resetPulseMs: 1, scanTimeoutMs: 80 };
const PASSWORD = "correct horse battery";

async function flowFor(scenario) {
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
  const cloud = m.cloud.createSetupCloud({ backend: auth, pollMs: 15, sleep: async () => undefined, timezone: () => "Europe/Amsterdam" });
  const handles = [];
  const runner = m.run.createSetupRunner({
    browserSupported: true,
    cloud,
    device,
    faultOf: m.usb.usbFaultOf,
    release: board.release,
    setTimer(fn, ms) {
      const handle = setTimeout(fn, Math.min(ms, 1500));
      handle.unref?.();
      handles.push(handle);
      return handle;
    },
  });
  // As main.ts wires it.
  auth.onAuthChange((change) => {
    if (change === "signed_in") runner.send({ type: "SIGNED_IN" });
    else runner.send({ expired: change === "expired", type: "SIGNED_OUT" });
  });
  const seen = [];
  runner.subscribe((snapshot) => {
    if (seen.at(-1) !== snapshot.state.name) seen.push(snapshot.state.name);
  });
  // Every setup_event line as the adapter parsed it.
  const events = [];
  device.link.onEvent((event) => events.push(event));
  return { auth, board, events, practice, runner, seen };
}

function until(runner, predicate, ms = 5000) {
  if (predicate(runner.snapshot())) return Promise.resolve(runner.snapshot());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      const { state } = runner.snapshot();
      reject(new Error(`timed out in ${state.name} (${state.failure?.code ?? ""})`));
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

const inState = (name) => (snapshot) => snapshot.state.name === name;
// The board claimed its session: a new board goes on to its habit
// (tests/setup-habit.test.mjs), a Wi-Fi change is done.
const claimed = (snapshot) => snapshot.state.name === "naming" || snapshot.state.name === "done";

// Connect, check, "up to date: Continue", then sign in.
async function toSignIn(flow) {
  flow.runner.start();
  await until(flow.runner, inState("plan_ready"));
  flow.runner.accept({ erase: false });
  return until(flow.runner, inState("signing_in"));
}

async function signIn(flow) {
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
}

async function toWifi(flow) {
  await toSignIn(flow);
  await signIn(flow);
  return until(flow.runner, inState("choosing_wifi"));
}

function enterWifi(flow, ssid = "Home") {
  flow.runner.send({ password: PASSWORD, ssid, type: "WIFI_ENTERED" });
}

function dispose(flow) {
  flow.runner.cancel();
  flow.runner.dispose();
}

test("happy path: sign in, Wi-Fi, the board claims, done; calls in the design's order", async () => {
  const flow = await flowFor("ready");
  await toWifi(flow);
  const wifi = flow.runner.snapshot().state;
  assert.equal(wifi.ctx.flow, "onboarding");
  assert.equal(flow.practice.world.sessions.length, 1);
  assert.equal(flow.practice.world.sessions[0].boundHardwareUid, m.fake.FAKE_UID, "bound before anything goes to the board");
  assert.equal(flow.board.world.provisions, 0);
  enterWifi(flow);
  const done = await until(flow.runner, claimed);
  assert.equal(done.state.ctx.claimToken, null);
  assert.equal(flow.board.world.claimed, true);
  assert.equal(flow.practice.world.sessions[0].status, "claimed");
  assert.deepEqual(flow.seen.slice(-9), ["signing_in", "checking_account", "creating_session", "binding", "choosing_wifi", "sending", "waiting_for_board", "checking_days", "naming"]);
  // The password never sits in the machine state, and the practice board keeps only commands' names.
  assert.doesNotMatch(JSON.stringify(flow.runner.snapshot()), new RegExp(PASSWORD));
  assert.doesNotMatch(JSON.stringify(flow.board.world), new RegExp(PASSWORD));
  dispose(flow);
});

test("a bare board: install, then the same sign-in and Wi-Fi to done", async () => {
  const flow = await flowFor("fresh");
  flow.runner.start();
  await until(flow.runner, inState("plan_ready"));
  flow.runner.accept({ erase: true });
  await until(flow.runner, inState("signing_in"), 8000);
  assert.equal(flow.runner.snapshot().state.ctx.flashed, true);
  await signIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  enterWifi(flow);
  await until(flow.runner, claimed);
  dispose(flow);
});

test("signed in already: reading the board goes straight to the session", async () => {
  const flow = await flowFor("ready");
  await signIn(flow);
  flow.runner.start();
  await until(flow.runner, inState("plan_ready"));
  flow.runner.accept({ erase: false });
  await until(flow.runner, inState("choosing_wifi"));
  assert.equal(flow.seen.includes("signing_in"), false);
  dispose(flow);
});

test("wrong one-time code: refused once, then the right code signs in", async () => {
  const flow = await flowFor("wrong_code");
  await toSignIn(flow);
  await flow.auth.requestCode("you@example.com");
  await assert.rejects(flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE), (error) => m.supabase.authErrorKind(error) === "wrong_code");
  assert.equal(flow.runner.snapshot().state.name, "signing_in");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  await until(flow.runner, inState("choosing_wifi"));
  dispose(flow);
});

test("expired sign-in during setup: back to sign-in with a notice, then on to done", async () => {
  const flow = await flowFor("expired_sign_in");
  await toSignIn(flow);
  await signIn(flow);
  const again = await until(flow.runner, (s) => s.state.name === "signing_in" && s.state.ctx.authNotice === "expired");
  assert.equal(again.state.ctx.claimToken, null);
  assert.equal(flow.board.world.provisions, 0, "nothing reached the board");
  await signIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  enterWifi(flow);
  await until(flow.runner, claimed);
  dispose(flow);
});

test("wrong Wi-Fi password: back to the Wi-Fi step with the reason, then it works", async () => {
  const flow = await flowFor("wrong_password");
  await toWifi(flow);
  enterWifi(flow);
  const back = await until(flow.runner, (s) => s.state.name === "choosing_wifi" && Boolean(s.state.ctx.wifiError));
  assert.match(back.state.ctx.wifiError, /password/);
  enterWifi(flow);
  await until(flow.runner, claimed);
  assert.equal(flow.practice.world.sessions.length, 1, "the same session and token, still unspent");
  assert.equal(flow.board.world.provisions, 2);
  dispose(flow);
});

test("network not found: keeps waiting while the board retries, fails at its deadline, retry succeeds", async () => {
  const flow = await flowFor("not_found");
  await toWifi(flow);
  enterWifi(flow, "Hoem");
  const trying = await until(flow.runner, (s) => s.state.name === "waiting_for_board" && s.state.ctx.boardEvent?.event === "wifi_failed");
  assert.equal(trying.state.ctx.boardEvent.final, false);
  const failed = await until(flow.runner, inState("failed"));
  assert.equal(failed.state.failure.code, "wifi_failed");
  assert.equal(failed.state.failure.retryTo, "creating_session");
  flow.runner.retry();
  await until(flow.runner, inState("choosing_wifi"));
  enterWifi(flow, "Home");
  await until(flow.runner, claimed);
  dispose(flow);
});

test("claim refused: the session's reason is shown", async () => {
  const flow = await flowFor("claim_refused");
  await toWifi(flow);
  enterWifi(flow);
  const failed = await until(flow.runner, (s) => s.state.name === "failed" && /Too many new boards/.test(s.state.failure.message ?? ""));
  const copy = m.copy.failureMessage(failed.state.failure.code, failed.fault, failed.state.failure.message);
  assert.equal(copy.title, "New boards have to wait");
  dispose(flow);
});

test("board still owned by another account: the claim fails and Start fresh is offered", async () => {
  const flow = await flowFor("owned_elsewhere");
  await toWifi(flow);
  enterWifi(flow);
  const failed = await until(flow.runner, inState("failed"));
  const copy = m.copy.failureMessage(failed.state.failure.code, failed.fault, failed.state.failure.message);
  assert.equal(copy.title, "This board belongs to another account");
  assert.equal(copy.primary, "other_account");
  dispose(flow);
});

test("a set-up board outside this account is refused before anything is sent", async () => {
  const flow = await flowFor("other_account");
  await toSignIn(flow);
  await signIn(flow);
  const failed = await until(flow.runner, inState("failed"));
  assert.equal(failed.state.failure.code, "owned_by_other_account");
  assert.equal(failed.state.ctx.flow, "recovery");
  assert.equal(flow.practice.world.sessions.length, 0);
  assert.equal(flow.board.world.provisions, 0);
  dispose(flow);
});

test("a set-up board in this account: Change Wi-Fi through a recovery session", async () => {
  const flow = await flowFor("same");
  await toWifi(flow);
  assert.equal(flow.runner.snapshot().state.ctx.flow, "recovery");
  assert.equal(flow.practice.world.sessions[0].flowKind, "recovery");
  assert.equal(flow.practice.world.sessions[0].expectedDeviceId, flow.practice.world.devices[0].id);
  enterWifi(flow, "New Home");
  await until(flow.runner, claimed);
  dispose(flow);
});

test("board unplugged while it joins: the page keeps waiting and the cloud says when it is done", async () => {
  const flow = await flowFor("unplug_provision");
  await toWifi(flow);
  enterWifi(flow);
  await until(flow.runner, (s) => s.state.name === "waiting_for_board" && s.state.ctx.linkLost);
  const done = await until(flow.runner, claimed);
  assert.equal(done.state.ctx.linkLost, true);
  dispose(flow);
});

test("cancel while the board joins: the board drops the attempt and the session ends", async () => {
  const flow = await flowFor("cancel");
  await toWifi(flow);
  enterWifi(flow);
  await until(flow.runner, (s) => s.state.name === "waiting_for_board" && s.state.ctx.boardEvent?.event === "wifi_connecting");
  assert.equal(flow.board.world.pendingClaim, true);
  flow.runner.cancel();
  await until(flow.runner, inState("choose_path"));
  for (let i = 0; i < 50 && (flow.board.world.cancels === 0 || flow.practice.world.cancelled === 0); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(flow.board.world.cancels, 1);
  assert.equal(flow.board.world.pendingClaim, false);
  assert.equal(flow.practice.world.cancelled, 1);
  assert.equal(flow.practice.world.sessions[0].status, "cancelled");
  flow.runner.dispose();
});

test("old firmware that answers not_available: a clear refusal pointing to the app", async () => {
  const flow = await flowFor("old_firmware");
  await toWifi(flow);
  enterWifi(flow);
  const failed = await until(flow.runner, inState("failed"));
  assert.equal(failed.state.failure.code, "provision_refused");
  assert.equal(failed.state.failure.message, "not_available");
  const copy = m.copy.failureMessage(failed.state.failure.code, failed.fault, failed.state.failure.message);
  assert.equal(copy.title, "This board cannot be set up here yet");
  dispose(flow);
});

test("signing out on the Wi-Fi step returns to sign-in without a notice", async () => {
  const flow = await flowFor("ready");
  await toWifi(flow);
  await flow.auth.signOut();
  const back = await until(flow.runner, inState("signing_in"));
  assert.equal(back.state.ctx.authNotice, null);
  dispose(flow);
});

// --- The practice board sends what a real board sends -------------------------------------
// Expected lines from `ADDONE_PRINT_EVENTS=1 bash firmware/test/host/run.sh`
// (firmware/test/host/provisioning_service_host_tests.cpp). The practice board
// repeats fewer not-found and claim_retry lines; repeats are folded here.

function fold(events) {
  const out = [];
  for (const event of events) {
    if (out.length && JSON.stringify(out.at(-1)) === JSON.stringify(event)) continue;
    out.push(event);
  }
  return out;
}

const WRONG_PASSWORD = { event: "wifi_failed", final: true, message: "The router refused the password.", reason: "wrong_password", wifi_reason: 15 };

async function attemptEvents(scenario, { password } = {}) {
  const flow = await flowFor(scenario);
  await toWifi(flow);
  const from = flow.events.length;
  flow.runner.send({ password: password ?? PASSWORD, ssid: "Home", type: "WIFI_ENTERED" });
  return { flow, from };
}

async function settle(flow, predicate) {
  await until(flow.runner, predicate);
  await new Promise((resolve) => setTimeout(resolve, 40)); // the lines after the decisive one
}

test("lines: wrong password on a new board ends with hotspot_reopened, with one final line and none before it", async () => {
  const { flow, from } = await attemptEvents("wrong_password");
  await settle(flow, (s) => s.state.name === "choosing_wifi" && Boolean(s.state.ctx.wifiError));
  assert.deepEqual(flow.events.slice(from), [
    { event: "wifi_connecting" },
    WRONG_PASSWORD,
    { event: "hotspot_reopened", reason: "no_network", wifi_reason: 15 },
  ]);
  dispose(flow);
});

test("lines: wrong password on a set-up board ends with reverted; the retry reuses the session", async () => {
  const { flow, from } = await attemptEvents("wrong_password_saved");
  const back = await until(flow.runner, (s) => s.state.name === "choosing_wifi" && Boolean(s.state.ctx.wifiError));
  assert.equal(back.state.ctx.flow, "recovery");
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(flow.events.slice(from), [{ event: "wifi_connecting" }, WRONG_PASSWORD, { event: "reverted", reason: "wrong_password", wifi_reason: 15 }]);
  enterWifi(flow);
  await until(flow.runner, claimed);
  assert.equal(flow.practice.world.sessions.length, 1);
  dispose(flow);
});

test("lines: network not found repeats a non-final line with no reason, then the deadline", async () => {
  const { flow, from } = await attemptEvents("not_found");
  const trying = await until(flow.runner, (s) => s.state.name === "waiting_for_board" && s.state.ctx.boardEvent?.event === "wifi_failed");
  assert.equal(m.copy.waitingHint(trying.state.ctx.boardEvent).startsWith("Network not found yet."), true);
  await settle(flow, inState("failed"));
  assert.deepEqual(fold(flow.events.slice(from)), [
    { event: "wifi_connecting" },
    { event: "wifi_failed", final: false, message: "Network not found.", wifi_reason: 201 },
    { event: "wifi_failed", final: true, message: "The board could not join the network in 20 minutes.", reason: "deadline", wifi_reason: 201 },
    { event: "hotspot_reopened", reason: "no_network", wifi_reason: 201 },
  ]);
  const failure = flow.runner.snapshot().state.failure;
  assert.deepEqual([failure.code, failure.message], ["wifi_failed", "deadline"], "the reason, not the board's text");
  dispose(flow);
});

test("lines: a refused claim carries the board's own text, shown before the session poll", async () => {
  for (const [scenario, message, title] of [
    ["claim_refused", "Too many new boards are being added right now.", "New boards have to wait"],
    ["owned_elsewhere", "This board belongs to another account.", "This board belongs to another account"],
  ]) {
    const { flow, from } = await attemptEvents(scenario);
    const failed = await until(flow.runner, inState("failed"));
    assert.equal(failed.state.failure.message, message, "from the board line");
    assert.equal(m.copy.failureMessage(failed.state.failure.code, null, failed.state.failure.message).title, title);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(flow.events.slice(from), [
      { event: "wifi_connecting" },
      { event: "wifi_connected" },
      { event: "claim_failed", final: true, message, reason: "claim_refused" },
      { event: "hotspot_reopened", reason: "no_network" },
    ]);
    // The session's text (the second source) does not replace the board's.
    assert.equal(flow.runner.snapshot().state.failure.message, message);
    dispose(flow);
  }
});

test("lines: on the Wi-Fi but never confirmed: claim_retry lines, then claim_failed claim_failed", async () => {
  const { flow, from } = await attemptEvents("claim_deadline");
  await settle(flow, inState("failed"));
  assert.deepEqual(fold(flow.events.slice(from)), [
    { event: "wifi_connecting" },
    { event: "wifi_connected" },
    { event: "claim_retry" },
    { event: "claim_failed", final: true, message: "AddOne did not confirm the board within 20 minutes.", reason: "claim_failed" },
    { event: "hotspot_reopened", reason: "no_network" },
  ]);
  const failure = flow.runner.snapshot().state.failure;
  assert.equal(m.copy.failureMessage(failure.code, null, failure.message).title, "AddOne did not confirm your board");
  dispose(flow);
});

test("lines: an attempt that ends with no failure line ends the wait at once, with its reason", async () => {
  const { flow, from } = await attemptEvents("board_stopped");
  const failed = await until(flow.runner, inState("failed"), 1000);
  assert.deepEqual([failed.state.failure.code, failed.state.failure.message], ["board_stopped", "no_network"]);
  assert.deepEqual(flow.events.slice(from), [{ event: "wifi_connecting" }, { event: "wifi_connected" }, { event: "hotspot_reopened", reason: "no_network" }]);
  assert.equal(m.copy.failureMessage("board_stopped", null, "no_network").title, "Setup stopped on the board");
  dispose(flow);
});

test("lines: cancel on a new board answers cancelled:true and reopens the hotspot", async () => {
  const flow = await flowFor("cancel");
  await toWifi(flow);
  enterWifi(flow);
  await until(flow.runner, (s) => s.state.name === "waiting_for_board" && s.state.ctx.boardEvent?.event === "wifi_connecting");
  const from = flow.events.length;
  flow.runner.cancel();
  for (let left = 100; left > 0 && flow.events.length === from; left -= 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.deepEqual(flow.events.slice(from), [{ event: "hotspot_reopened", reason: "no_network" }]);
  assert.equal(flow.board.world.cancels, 1);
  flow.runner.dispose();
});

test("busy and storage_failed answers: their own advice, and trying again works", async () => {
  for (const [scenario, title] of [
    ["busy", "Your board is busy right now"],
    ["storage_failed", "The board could not save the setup"],
  ]) {
    const flow = await flowFor(scenario);
    await toWifi(flow);
    enterWifi(flow);
    const failed = await until(flow.runner, inState("failed"));
    assert.deepEqual([failed.state.failure.code, failed.state.failure.message], ["provision_refused", scenario]);
    const message = m.copy.failureMessage("provision_refused", null, scenario);
    assert.equal(message.title, title);
    assert.notEqual(message.primary, "start_over", "Try again comes first");
    assert.doesNotMatch(message.body, /AddOne app/);
    flow.runner.retry();
    await until(flow.runner, inState("choosing_wifi"));
    enterWifi(flow);
    await until(flow.runner, claimed);
    dispose(flow);
  }
});

test("without an account first, then into one from the last screen: the habit stays", async () => {
  const flow = await flowFor("no_account");
  flow.runner.send({ type: "USE_NO_ACCOUNT" });
  flow.runner.start();
  await until(flow.runner, inState("plan_ready"));
  flow.runner.accept({ erase: false });
  await until(flow.runner, inState("local_setup"));
  flow.runner.send({ dayReset: "03:00", habit: { mode: "goal", name: "Read a page", weeklyTarget: 4 }, timezone: "Europe/Paris", type: "LOCAL_ENTERED" });
  await until(flow.runner, inState("home_wifi"));
  flow.runner.send({ type: "SKIP_HOME_WIFI" });
  await until(flow.runner, inState("done"));
  assert.equal(flow.practice.world.sessions.length, 0, "nothing went to the cloud");

  // A look at the sign-in, and back to the same last screen.
  flow.runner.send({ type: "USE_ACCOUNT" });
  assert.equal(flow.runner.snapshot().state.name, "signing_in");
  flow.runner.send({ type: "CHOOSE_AGAIN" });
  assert.equal(flow.runner.snapshot().state.name, "done");
  assert.ok(flow.runner.snapshot().state.ctx.localAck);

  flow.runner.send({ type: "USE_ACCOUNT" });
  await signIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  enterWifi(flow);
  const naming = await until(flow.runner, inState("naming"));
  assert.equal(naming.state.ctx.local.habitName ?? naming.state.ctx.local.habit?.name, "Read a page");
  assert.equal(naming.state.ctx.info.standalone, true);
  assert.equal(flow.practice.world.sessions.length, 1);
  flow.runner.send({ type: "KEEP_DEFAULTS" });
  await until(flow.runner, inState("done"));
  assert.ok(flow.practice.world.commands.some(({ keys }) => keys.includes("day_reset_time")), "the start of its day goes along");
  dispose(flow);
});

test("another account's board: signing out and in with another email goes on without the cable being touched", async () => {
  const flow = await flowFor("other_account");
  await toSignIn(flow);
  await signIn(flow);
  await until(flow.runner, inState("failed"));
  // Only after the sign-out.
  flow.runner.send({ type: "OTHER_ACCOUNT" });
  assert.equal(flow.runner.snapshot().state.name, "failed");
  await flow.auth.signOut();
  flow.runner.send({ type: "OTHER_ACCOUNT" });
  assert.equal(flow.runner.snapshot().state.name, "signing_in");
  assert.ok(flow.runner.snapshot().state.ctx.hardwareUid);
  dispose(flow);
});

test("a board that ran on its own, back into its account: wrong email first, then the right one; its days stay", async () => {
  const flow = await flowFor("no_account_back");
  flow.runner.send({ type: "USE_ACCOUNT" });
  await flow.auth.requestCode("other@example.com");
  await flow.auth.verifyCode("other@example.com", m.fakeCloud.PRACTICE_CODE);
  await until(flow.runner, (s) => s.state.name === "choose_path" && s.state.ctx.signedIn);
  flow.runner.start();
  const plan = await until(flow.runner, inState("plan_ready"));
  assert.equal(plan.state.ctx.plan.kind === "erase", false);
  flow.runner.accept({ erase: false });
  await until(flow.runner, inState("choosing_wifi"));
  enterWifi(flow);
  const failed = await until(flow.runner, inState("failed"));
  assert.equal(m.copy.failureMessage(failed.state.failure.code, failed.fault, failed.state.failure.message).title, "This board belongs to another account");

  await flow.auth.signOut();
  flow.runner.send({ type: "OTHER_ACCOUNT" });
  await signIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  enterWifi(flow);
  await until(flow.runner, (s) => s.state.name === "checking_days" && s.state.ctx.daysChoice === "ask");
  assert.equal(flow.practice.world.daysKept, false);
  flow.runner.send({ type: "KEEP_BOARD_DAYS" });
  await until(flow.runner, inState("naming"));
  assert.equal(flow.practice.world.daysKept, true);
  assert.equal(flow.board.world.erased, 0);
  assert.equal(flow.board.world.writes, 0);
  dispose(flow);
});
