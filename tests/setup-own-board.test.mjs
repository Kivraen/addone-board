import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// A board that is already in the signed-in account: asked before an erase, and
// free to stop after an update with its Wi-Fi as it is. Also what the page says
// when new boards are switched off. The practice board and cloud only.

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
const UID = "AK_0123456789ABCDEF01234567";
const SET_UP = { firmware_version: "2.0.0", hardware_uid: UID, has_operating_token: true, ready_for_tracking: true };
const PLAN = { addOneSeen: true, erasePreTicked: false, eraseRequired: false, kind: "update", releaseVersion: "2.1.0" };

function at(name, ctx = {}, signedIn = true) {
  const base = m.machine.initialSetupState({ signedIn });
  return { ...base, ctx: { ...base.ctx, hardwareUid: UID, ownerUid: UID, ownerUidSaid: true, path: "usb", plan: PLAN, ...ctx }, name };
}

function until(runner, predicate, ms = 4000) {
  return new Promise((resolve, reject) => {
    let stop = () => undefined;
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`timed out in ${runner.snapshot().state.name}`));
    }, ms);
    stop = runner.subscribe((snapshot) => {
      if (!predicate(snapshot)) return;
      clearTimeout(timer);
      queueMicrotask(() => stop());
      resolve(snapshot);
    });
  });
}

async function practice(scenario, { signIn = true } = {}) {
  const world = m.fakeCloud.createPracticeCloud({ hardwareUid: m.fake.FAKE_UID, latencyMs: 0, scenario });
  const board = await m.fake.createFakeBoard({ cloud: world, scenario, speed: 0 });
  const device = m.usb.createUsbSetup({ fetchPart: board.fetchPart, openLoader: board.openLoader, release: board.release, requestPort: board.requestPort, timing: FAST });
  const auth = m.supabase.createSupabaseLite({ anonKey: m.fakeCloud.PRACTICE_ANON_KEY, fetch: world.fetch, store: m.supabase.memoryStore(), url: m.fakeCloud.PRACTICE_URL });
  const cloud = m.cloud.createSetupCloud({ backend: auth, pollMs: 15, sleep: async () => undefined, timezone: () => "Europe/Amsterdam" });
  const runner = m.run.createSetupRunner({ browserSupported: true, cloud, device, faultOf: m.usb.usbFaultOf, release: board.release });
  auth.onAuthChange((change) => runner.send(change === "signed_in" ? { type: "SIGNED_IN" } : { type: "SIGNED_OUT" }));
  if (signIn) {
    await auth.requestCode("you@example.com");
    await auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  }
  runner.start();
  return { board, runner, world };
}

test("an erase of a board in this account is asked first; keeping its days updates it", async () => {
  const flow = await practice("update");
  await until(flow.runner, (s) => s.state.name === "plan_ready");
  flow.runner.accept({ erase: true });
  const asked = await until(flow.runner, (s) => s.state.ctx.eraseStep === "asking");
  assert.equal(asked.state.name, "plan_ready");
  assert.equal(asked.state.ctx.owner, "mine");
  flow.runner.accept({ erase: false });
  const after = await until(flow.runner, (s) => s.state.name === "choosing_wifi");
  assert.equal(after.state.ctx.flow, "recovery");
  assert.equal(after.state.ctx.hardwareUid, m.fake.FAKE_UID);

  // Updated: it can stop here, and the session made for a Wi-Fi change ends.
  flow.runner.send({ type: "KEEP_WIFI" });
  const done = await until(flow.runner, (s) => s.state.name === "done");
  assert.equal(done.state.ctx.keptWifi, true);
  assert.equal(done.state.ctx.claimToken, null);
  assert.equal(done.state.ctx.provisionSent, false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(flow.world.world.sessions.map((s) => s.status), ["cancelled"]);
  flow.runner.dispose();
});

test("erasing it all the same takes a second yes", async () => {
  const flow = await practice("same");
  await until(flow.runner, (s) => s.state.name === "plan_ready");
  flow.runner.accept({ erase: true });
  await until(flow.runner, (s) => s.state.ctx.eraseStep === "asking");
  flow.runner.send({ type: "ERASE_BACK" });
  assert.equal(flow.runner.snapshot().state.ctx.eraseStep, null);
  flow.runner.accept({ erase: true });
  assert.equal(flow.runner.snapshot().state.ctx.eraseStep, "asking");
  flow.runner.accept({ confirmed: true, erase: true });
  assert.equal(flow.runner.snapshot().state.name, "flashing");
  assert.equal(flow.runner.snapshot().state.ctx.writeChoice.erase, true);
  flow.runner.dispose();
});

test("the erase waits for the account's answer, and an unsure answer asks too", () => {
  const { reduce } = m.machine;
  const erase = { erase: true, type: "PLAN_ACCEPTED" };
  const waiting = reduce(at("plan_ready", { owner: "asking" }), erase);
  assert.equal(waiting.state.ctx.eraseStep, "waiting");
  assert.deepEqual(waiting.effects, []);
  const answer = (own, ctx = {}) => reduce({ ...waiting.state, ctx: { ...waiting.state.ctx, ...ctx } }, { hardwareUid: UID, own, type: "OWNER" }).state;
  assert.equal(answer(true).ctx.eraseStep, "asking");
  assert.equal(answer(null).ctx.eraseStep, "asking");
  assert.equal(answer(null).ctx.owner, "unknown");
  assert.equal(answer(false).name, "flashing");
  // AddOne firmware that did not say its ID: "not found" proves nothing.
  assert.equal(answer(false, { ownerUidSaid: false }).ctx.owner, "unknown");
  assert.equal(answer(false, { ownerUidSaid: false, plan: { ...PLAN, addOneSeen: false } }).name, "flashing");
  // An answer about another board, and one after a sign-out, are dropped.
  assert.equal(reduce(waiting.state, { hardwareUid: "AO_020000000001", own: true, type: "OWNER" }).state.ctx.owner, "asking");
  const out = reduce(waiting.state, { type: "SIGNED_OUT" }).state;
  assert.equal(out.ctx.eraseStep, null);
  assert.equal(reduce(out, { hardwareUid: UID, own: true, type: "OWNER" }).state.ctx.owner, "none");
  // Not signed in, or not this account's: as before, no question.
  for (const owner of ["none", "not_mine"]) assert.equal(reduce(at("plan_ready", { owner }), erase).state.name, "flashing");
});

test("the ID to look a board up by: its own, else the one from the chip's address", () => {
  const { probedHardwareUid } = m.machine;
  assert.equal(probedHardwareUid({ chipId: "02:00:00:ad:d0:01", info: { hardware_uid: UID } }), UID);
  assert.equal(probedHardwareUid({ chipId: "02:00:00:ad:d0:01", info: null }), "AO_020000ADD001");
  assert.equal(probedHardwareUid({ chipId: null, info: null }), null);
});

test("keep my Wi-Fi: only for a board that is set up, also without signing in", () => {
  const { reduce } = m.machine;
  for (const [name, signedIn] of [["signing_in", false], ["choosing_wifi", true]]) {
    const kept = reduce(at(name, { claimToken: "t", flow: "recovery", info: SET_UP }, signedIn), { type: "KEEP_WIFI" });
    assert.equal(kept.state.name, "done");
    assert.equal(kept.state.ctx.claimToken, null);
    assert.deepEqual(kept.effects, [{ type: "close" }]);
    assert.equal(reduce(at(name, { info: { ...SET_UP, ready_for_tracking: false } }, signedIn), { type: "KEEP_WIFI" }).state.name, name);
  }
  assert.equal(reduce(at("waiting_for_board", { info: SET_UP }), { type: "KEEP_WIFI" }).state.name, "waiting_for_board");
});

test("new boards switched off: no day is named; the daily limit still says tomorrow", () => {
  const closed = m.copy.failureMessage("claim_refused", null, "New boards cannot be added right now.");
  assert.equal(closed.title, "New boards are paused");
  assert.doesNotMatch(closed.body, /tomorrow/i);
  assert.match(closed.body, /without an account/);
  assert.match(m.copy.failureMessage("claim_refused", null, "Too many new boards are being added right now. Try again tomorrow.").body, /tomorrow/);
});

test("the start page keeps the 5 V line in view", () => {
  assert.match(m.copy.START.supply, /5 V supply/);
  assert.doesNotMatch(m.copy.START.supply, /GPIO/, "a finished board keeps its plugs on");
  assert.match(m.copy.BAND_HINT, /2\.4 GHz/);
});
