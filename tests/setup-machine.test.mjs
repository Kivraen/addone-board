import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";

import { loadSetupModules } from "./setup-test-loader.mjs";

let machine;
let demo;
let types;
let repoRoot;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadSetupModules();
  machine = modules.machine;
  demo = modules.demo;
  types = modules.types;
  repoRoot = modules.repoRoot;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const SHA = "b".repeat(64);
const TABLE = Uint8Array.from([0xaa, 0x50, 0x01, 0x02]);
const RELEASE = {
  flashFreq: "40m",
  flashMode: "dio",
  flashSize: "4MB",
  partitionTable: TABLE,
  parts: [
    { name: "bootloader", offset: 0x1000, sha256: SHA, size: 0x4000 },
    { name: "partitions", offset: 0x8000, sha256: SHA, size: 0xc00 },
    { name: "boot_app0", offset: 0xe000, sha256: SHA, size: 0x2000 },
    { name: "firmware", offset: 0x10000, sha256: SHA, size: 0x100000 },
  ],
  version: "2.1.0",
};
const UID = "AK_0123456789ABCDEF01234567";
const SESSION = "11111111-2222-4333-8444-555555555555";

const flush = () => new Promise((resolve) => setImmediate(resolve));

// A tiny runner: performs effects against the demo adapters, feeds the
// results back. Timers are recorded, not run.
function createHarness(demoOptions = {}, { signedIn = true, password = "demo-password", ssid = "Demo Home" } = {}) {
  const setup = demo.createDemoSetup({ release: RELEASE, ...demoOptions });
  let state = machine.initialSetupState({ signedIn });
  const seenStates = [state.name];
  const effectsLog = [];
  const timers = [];
  const queue = [];
  let wifiEntries = 0;
  let steps = 0;

  const dispatch = (event) => queue.push(event);
  setup.link.onEvent((event) => dispatch({ event, type: "BOARD_EVENT" }));

  async function perform(effect) {
    effectsLog.push(effect);
    try {
      switch (effect.type) {
        case "openLink":
          return dispatch({ type: "CONNECTED" });
        case "probe":
          return dispatch({ probe: await setup.flasher.probe(), type: "PROBED" });
        case "flash":
          await setup.flasher.flash(effect.plan, { erase: effect.erase }, (fraction) => dispatch({ fraction, type: "FLASH_PROGRESS" }));
          return dispatch({ type: "FLASH_DONE" });
        case "readInfo":
          return dispatch({ info: await setup.link.open(), type: "INFO" });
        case "createSession": {
          const created = await setup.cloud.createSession(effect.flow);
          return dispatch({ ...created, type: "SESSION_CREATED" });
        }
        case "bind":
          await setup.cloud.bind(effect.sessionId, effect.hardwareUid);
          return dispatch({ type: "BOUND" });
        case "scan":
          dispatch({ networks: await setup.link.scanNetworks(), type: "NETWORKS" });
          // The user types once; a later return to this step waits for them.
          if (wifiEntries++ > 0) return undefined;
          return dispatch({ password, ssid, type: "WIFI_ENTERED" });
        case "provision":
          return dispatch({ ack: await setup.link.provision(effect.payload), type: "PROVISION_ACK" });
        case "markWaiting":
          return setup.cloud.markWaiting(effect.sessionId);
        case "watchSession":
          setup.cloud.watchSession(effect.sessionId, (status) => dispatch({ status, type: "SESSION_STATUS" }));
          return undefined;
        case "startTimer":
          timers.push(effect);
          return undefined;
        case "findUnfinished":
          return dispatch({ setup: null, type: "UNFINISHED" });
        case "restoreDays":
          return dispatch({ restored: false, sessionId: effect.sessionId, type: "DAYS_CHECKED" });
        case "cancelBoard":
          return setup.link.cancel();
        case "close":
          return setup.link.close();
      }
    } catch (error) {
      if (effect.type === "bind" || effect.type === "createSession") {
        return dispatch({ message: error.message, step: effect.type === "bind" ? "bind" : "create", type: "CLOUD_FAILED" });
      }
      throw error;
    }
  }

  async function send(event) {
    dispatch(event);
    await settle();
  }

  async function settle() {
    for (let rounds = 0; rounds < 200; rounds += 1) {
      await flush();
      if (queue.length === 0) {
        await flush();
        if (queue.length === 0) return;
      }
      while (queue.length > 0) {
        if (++steps > 1000) throw new Error("harness looped");
        const event = queue.shift();
        const result = machine.reduce(state, event);
        state = result.state;
        if (seenStates[seenStates.length - 1] !== state.name) seenStates.push(state.name);
        for (const effect of result.effects) await perform(effect);
      }
    }
    throw new Error("harness did not settle");
  }

  return {
    effectsLog,
    get state() {
      return state;
    },
    seenStates,
    send,
    setup,
    timers,
  };
}

test("a bare board over USB: probe, install with erase, set up, claimed", async () => {
  const h = createHarness({ firmwareVersion: null });
  await h.send({ browserSupported: true, path: "demo", release: RELEASE, type: "START" });
  assert.equal(h.state.name, "plan_ready");
  assert.equal(h.state.ctx.plan.kind, "install");
  assert.equal(h.state.ctx.plan.erasePreTicked, true);
  await h.send({ erase: true, type: "PLAN_ACCEPTED" });
  assert.equal(h.state.name, "naming");
  assert.deepEqual(h.seenStates, [
    "choose_path",
    "connecting",
    "probing",
    "plan_ready",
    "flashing",
    "reading_board",
    "checking_account",
    "creating_session",
    "binding",
    "choosing_wifi",
    "sending",
    "waiting_for_board",
    "checking_days",
    "naming",
  ]);
  assert.equal(h.setup.world.savedSsid, "Demo Home");
  // Over USB the bind happens before anything is sent to the board.
  const order = h.effectsLog.map((effect) => effect.type);
  assert.ok(order.indexOf("bind") < order.indexOf("provision"));
  const bind = h.effectsLog.find((effect) => effect.type === "bind");
  assert.equal(bind.hardwareUid, UID);
});

test("the Wi-Fi password never lands in the machine state", async () => {
  const h = createHarness({ firmwareVersion: null }, { password: "demo-password" });
  await h.send({ browserSupported: true, path: "demo", release: RELEASE, type: "START" });
  await h.send({ erase: true, type: "PLAN_ACCEPTED" });
  assert.equal(h.state.name, "naming");
  assert.ok(!JSON.stringify(h.state).includes("demo-password"));
});

test("an AddOne board on the same version skips flashing", async () => {
  const h = createHarness({ firmwareVersion: "2.1.0" });
  await h.send({ browserSupported: true, path: "demo", release: RELEASE, type: "START" });
  assert.equal(h.state.ctx.plan.kind, "none");
  await h.send({ erase: false, type: "PLAN_ACCEPTED" });
  assert.equal(h.state.name, "naming");
  assert.ok(!h.seenStates.includes("flashing"));
});

test("a wrong password returns to the Wi-Fi step at once", async () => {
  const h = createHarness({ firmwareVersion: "2.1.0" }, { password: "not-the-password" });
  await h.send({ browserSupported: true, path: "demo", release: RELEASE, type: "START" });
  await h.send({ erase: false, type: "PLAN_ACCEPTED" });
  assert.equal(h.state.name, "choosing_wifi");
  assert.match(h.state.ctx.wifiError, /password was refused/);
  assert.equal(h.setup.world.savedSsid, null);
});

test("a board owned by another account fails with that reason and a new-session retry", async () => {
  const h = createHarness({ claimAnswer: "owned_by_other_account", firmwareVersion: "2.1.0" });
  await h.send({ browserSupported: true, path: "demo", release: RELEASE, type: "START" });
  await h.send({ erase: false, type: "PLAN_ACCEPTED" });
  assert.equal(h.state.name, "failed");
  assert.equal(h.state.failure.code, "owned_by_other_account");
  assert.equal(h.state.failure.retryTo, "creating_session");
});

test("signing in is waited for after the board is read", async () => {
  const h = createHarness({ firmwareVersion: "2.1.0" }, { signedIn: false });
  await h.send({ browserSupported: true, path: "demo", release: RELEASE, type: "START" });
  await h.send({ erase: false, type: "PLAN_ACCEPTED" });
  assert.equal(h.state.name, "signing_in");
  await h.send({ type: "SIGNED_IN" });
  assert.equal(h.state.name, "naming");
});

test("unsupported browsers stop before any effect", () => {
  const { effects, state } = machine.reduce(machine.initialSetupState(), {
    browserSupported: false,
    path: "usb",
    release: RELEASE,
    type: "START",
  });
  assert.equal(state.name, "unsupported_browser");
  assert.deepEqual(effects, []);
});

// --- Single transitions -------------------------------------------------------------------

function at(name, ctx = {}) {
  const base = machine.initialSetupState({ signedIn: true });
  return { ...base, ctx: { ...base.ctx, path: "usb", release: RELEASE, ...ctx }, name };
}

test("erase that the plan requires cannot be unticked", () => {
  const plan = { eraseRequired: true, kind: "install", parts: [], releaseVersion: "2.1.0" };
  const { effects, state } = machine.reduce(at("plan_ready", { plan }), { erase: false, type: "PLAN_ACCEPTED" });
  assert.equal(state.name, "plan_ready");
  assert.equal(state.ctx.choiceError, "erase_required");
  assert.deepEqual(effects, []);
});

test("Wi-Fi entry follows the board's codec limits", () => {
  const s = at("choosing_wifi", { claimToken: "tok", hardwareUid: UID, sessionId: SESSION });
  for (const [ssid, password] of [
    ["", ""],
    ["x".repeat(33), ""],
    ["Net", "p".repeat(64)],
    ["Net", "é".repeat(32)], // 64 bytes
    ["Net", "tab\there!"],
  ]) {
    const { effects, state } = machine.reduce(s, { password, ssid, type: "WIFI_ENTERED" });
    assert.equal(state.name, "choosing_wifi", `${ssid}/${password.length}`);
    assert.ok(state.ctx.wifiError);
    assert.deepEqual(effects, []);
  }
  // No minimum: the contract only caps the length (a router refusing a short
  // one is reported by the board as a wrong password).
  for (const password of ["p", "short", "p".repeat(63)]) {
    assert.equal(machine.reduce(s, { password, ssid: "Net", type: "WIFI_ENTERED" }).state.name, "sending");
  }
  const ok = machine.reduce(s, { password: "", ssid: "é".repeat(16), type: "WIFI_ENTERED" });
  assert.equal(ok.state.name, "sending");
  assert.deepEqual(ok.effects[0].payload, {
    claim_token: "tok",
    onboarding_session_id: SESSION,
    schema_version: 1,
    wifi_password: "",
    wifi_ssid: "é".repeat(16),
  });
});

test("a bind failure creates one new session automatically, then fails", () => {
  let s = at("binding", { hardwareUid: UID, sessionAttempts: 1, sessionId: SESSION });
  let result = machine.reduce(s, { step: "bind", type: "CLOUD_FAILED" });
  assert.equal(result.state.name, "creating_session");
  assert.equal(result.effects[0].type, "createSession");
  s = { ...result.state, name: "binding" };
  result = machine.reduce(s, { step: "bind", type: "CLOUD_FAILED" });
  assert.equal(result.state.name, "failed");
  assert.equal(result.state.failure.code, "bind_failed");
  const retried = machine.reduce(result.state, { type: "RETRY" });
  assert.equal(retried.state.name, "creating_session");
  assert.equal(retried.state.ctx.sessionAttempts, 1);
});

test("waiting: a non-final wifi_failed keeps waiting; the timer after the board's own 20 minutes fails; old timers are ignored", () => {
  const sent = machine.reduce(at("sending", { claimToken: "tok", sessionId: SESSION }), {
    ack: { accepted: true, next_step: "connect_to_cloud" },
    type: "PROVISION_ACK",
  });
  assert.equal(sent.state.name, "waiting_for_board");
  const timer = sent.effects.find((effect) => effect.type === "startTimer");
  assert.equal(timer.ms, 1_230_000);
  let s = machine.reduce(sent.state, { event: { event: "wifi_failed", final: false, reason: "no_ap_found" }, type: "BOARD_EVENT" }).state;
  assert.equal(s.name, "waiting_for_board");
  assert.equal(s.ctx.boardEvent.reason, "no_ap_found");
  assert.equal(machine.reduce(s, { timerId: timer.id - 1, type: "TIMEOUT" }).state.name, "waiting_for_board");
  s = machine.reduce(s, { type: "DISCONNECTED" }).state;
  assert.equal(s.name, "waiting_for_board");
  assert.equal(s.ctx.linkLost, true);
  const timedOut = machine.reduce(s, { timerId: timer.id, type: "TIMEOUT" }).state;
  assert.equal(timedOut.name, "failed");
  assert.equal(timedOut.failure.code, "no_result");
  assert.equal(timedOut.ctx.boardEvent.reason, "no_ap_found"); // the last event is still shown
});

test("a disconnect mid-flow fails with a reconnect retry; cancel closes the link", () => {
  const failed = machine.reduce(at("choosing_wifi"), { type: "DISCONNECTED" }).state;
  assert.equal(failed.name, "failed");
  assert.equal(failed.failure.retryTo, "connecting");
  const retried = machine.reduce(failed, { type: "RETRY" });
  assert.deepEqual(retried.effects, [{ type: "openLink" }]);
  const cancelled = machine.reduce(at("choosing_wifi"), { type: "CANCEL" });
  assert.equal(cancelled.state.name, "choose_path");
  assert.equal(cancelled.state.ctx.signedIn, true);
  // Signed in, the first screen looks for a setup to finish.
  assert.deepEqual(cancelled.effects, [{ type: "close" }, { checkId: cancelled.state.ctx.accountCheckId, type: "findUnfinished" }]);
});

test("cancel after a provision tells the board to drop the attempt, and keeps no claim token", () => {
  const s = at("choosing_wifi", { claimToken: "tok", hardwareUid: UID, sessionId: SESSION });
  const sending = machine.reduce(s, { password: "demo-password", ssid: "Net", type: "WIFI_ENTERED" }).state;
  for (const state of [sending, { ...sending, name: "waiting_for_board" }]) {
    const { effects, state: next } = machine.reduce(state, { type: "CANCEL" });
    assert.deepEqual(effects, [{ type: "cancelBoard" }, { type: "close" }, { checkId: next.ctx.accountCheckId, type: "findUnfinished" }]);
    assert.equal(next.ctx.claimToken, null);
  }
});

test("done and failed keep no claim token; failures retry from a new session", () => {
  const waiting = machine.reduce(at("sending", { claimToken: "tok", provisionSent: true, sessionId: SESSION }), {
    ack: { accepted: true, next_step: "connect_to_cloud" },
    type: "PROVISION_ACK",
  }).state;
  // Kept in memory until a final outcome: a refused password reuses it.
  assert.equal(waiting.ctx.claimToken, "tok");
  assert.equal(waiting.name, "waiting_for_board");
  // A new board goes on to its habit (tests/setup-habit.test.mjs).
  const done = machine.reduce(waiting, { event: { event: "claimed" }, type: "BOARD_EVENT" }).state;
  assert.equal(done.name, "checking_days");
  assert.equal(done.ctx.claimToken, null);
  for (const event of [
    { event: { event: "claim_failed", final: true, reason: "owned_by_other_account" }, type: "BOARD_EVENT" },
    { event: { event: "wifi_failed", final: true, reason: types.BOARD_REASONS.deadline }, type: "BOARD_EVENT" },
    { status: { status: "failed" }, type: "SESSION_STATUS" },
  ]) {
    const failed = machine.reduce(waiting, event).state;
    assert.equal(failed.name, "failed");
    assert.equal(failed.ctx.claimToken, null);
    assert.equal(failed.failure.retryTo, "creating_session");
  }
  const refused = machine.reduce(at("sending", { claimToken: "tok", sessionId: SESSION }), {
    reason: "busy",
    type: "PROVISION_REFUSED",
  }).state;
  assert.equal(refused.ctx.claimToken, null);
  assert.equal(refused.failure.retryTo, "creating_session");
});

test("the board's reason and event names match the firmware's table", async () => {
  const source = await readFile(path.join(repoRoot, "firmware/src/provisioning_core.cpp"), "utf8");
  const table = (name) => {
    const body = new RegExp(`${name}[^=]*=\\s*\\{([^}]*)\\}`).exec(source)[1];
    return [...body.matchAll(/"([^"]*)"/g)].map((match) => match[1]);
  };
  assert.deepEqual(table("kCauseWireNames"), Object.values(types.BOARD_REASONS));
  assert.deepEqual(table("kEventWireNames"), [...types.CORE_EVENT_NAMES]);
});

test("after flashing, a board reporting another version is not trusted", () => {
  const plan = { kind: "install", parts: [], releaseVersion: "2.1.0" };
  const { state } = machine.reduce(at("reading_board", { flashed: true, plan }), {
    info: { firmware_version: "2.0.0", hardware_uid: UID },
    type: "INFO",
  });
  assert.equal(state.name, "failed");
  assert.equal(state.failure.code, "version_mismatch");
});

test("a board without an identity cannot be set up; a set-up board takes the recovery flow", () => {
  const noId = machine.reduce(at("reading_board"), { info: { firmware_version: "2.1.0", hardware_uid: null }, type: "INFO" }).state;
  assert.equal(noId.failure.code, "no_identity");
  const damaged = machine.reduce(at("reading_board"), {
    info: { firmware_version: "2.1.0", hardware_uid: "", identity_state: "error" },
    type: "INFO",
  }).state;
  assert.equal(damaged.failure.code, "identity_damaged");
  const owned = machine.reduce(at("reading_board"), {
    info: { firmware_version: "2.1.0", hardware_uid: UID, has_operating_token: true, ready_for_tracking: true },
    type: "INFO",
  });
  // Signed in: the account is checked for a setup to finish first.
  assert.equal(owned.state.name, "checking_account");
  const next = machine.reduce(owned.state, { setup: null, type: "UNFINISHED" });
  assert.equal(next.state.name, "creating_session");
  assert.deepEqual(next.effects, [{ flow: "recovery", type: "createSession" }]);
});

test("a claim token outside the contract's shape is refused before reaching the board", () => {
  const s = at("creating_session", { hardwareUid: UID });
  for (const claimToken of ["", " tok", "tok ", "x".repeat(257), "tok\n"]) {
    assert.equal(machine.reduce(s, { claimToken, sessionId: SESSION, type: "SESSION_CREATED" }).state.failure?.code, "claim_token_invalid");
  }
  assert.equal(machine.reduce(s, { claimToken: "x".repeat(256), sessionId: SESSION, type: "SESSION_CREATED" }).state.name, "binding");
});
