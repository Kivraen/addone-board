import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The Wi-Fi pick list on the setup page: the list rules (page-rules.ts), the
// scan states in the machine, the USB adapter's setup_scan against the
// practice board, and the whole flow with a board that can, cannot, or finds
// nothing to scan. Firmware side: firmware/test/host/serial_setup_host_tests.cpp.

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

// --- List rules ----------------------------------------------------------------------

test("rows: one per name at its strongest, strongest first, ties by name", () => {
  const rows = m.pageRules.networkRows([
    { rssi: -80, secure: true, ssid: "Home" },
    { rssi: -45, secure: true, ssid: "Home" },
    { rssi: -60, secure: false, ssid: "Cafe" },
    { rssi: -60, secure: true, ssid: "Bakery" },
    { rssi: -90, secure: true, ssid: "Far" },
  ]);
  assert.deepEqual(
    rows.map((row) => [row.ssid, row.rssi, row.level, row.secure]),
    [
      ["Home", -45, 4, true],
      ["Bakery", -60, 3, true],
      ["Cafe", -60, 3, false],
      ["Far", -90, 1, true],
    ],
  );
});

test("rows: the strongest sighting decides the lock; names the board cannot take are left out", () => {
  const rows = m.pageRules.networkRows([
    { rssi: -70, secure: true, ssid: "Mixed" },
    { rssi: -50, secure: false, ssid: "Mixed" },
    { rssi: -40, secure: true, ssid: "" },
    { rssi: -40, secure: true, ssid: "x".repeat(33) },
    { rssi: -40, secure: true, ssid: "bad\u0001name" },
    { rssi: Number.NaN, secure: true, ssid: "NoSignal" },
    { rssi: -40, secure: true, ssid: "Ünïcode café ☕" },
  ]);
  assert.deepEqual(rows.map((row) => row.ssid), ["Ünïcode café ☕", "Mixed"]);
  assert.equal(rows[1].secure, false);
});

test("rows: names keep every character exactly, markup included (shown as text, never parsed)", () => {
  const name = ' <img src=x onerror=alert(1)> & ';  // 32 bytes
  const rows = m.pageRules.networkRows([{ rssi: -50, secure: true, ssid: name }]);
  assert.equal(rows[0].ssid, name);
});

test("signal levels and their words", () => {
  const { signalLevel, signalWords } = m.pageRules;
  assert.deepEqual([-30, -55, -56, -67, -68, -78, -79, -100].map(signalLevel), [4, 4, 3, 3, 2, 2, 1, 1]);
  assert.deepEqual([4, 3, 2, 1].map(signalWords), ["Strong signal", "Good signal", "Fair signal", "Weak signal"]);
});

test("Scan again waits out the board's 10 s cooldown, counted from the list", () => {
  const { rescanWaitMs, SCAN_COOLDOWN_MS } = m.pageRules;
  assert.equal(SCAN_COOLDOWN_MS, 10_000);
  assert.equal(rescanWaitMs(null, 5), 0);
  assert.equal(rescanWaitMs(1000, 1000), 10_000);
  assert.equal(rescanWaitMs(1000, 7000), 4000);
  assert.equal(rescanWaitMs(1000, 11_000), 0);
  assert.equal(rescanWaitMs(1000, 99_000), 0);
});

test("a picked name is sent exactly as the board saw it; a typed one is trimmed", () => {
  assert.deepEqual(m.pageRules.checkWifiForm(" Home ", "pw", { picked: true }), { ok: true, ssid: " Home " });
  assert.deepEqual(m.pageRules.checkWifiForm(" Home ", "pw"), { ok: true, ssid: "Home" });
  assert.equal(m.pageRules.checkWifiForm("", "pw", { picked: true }).field, "ssid");
});

test("the page waits longer for a scan than the board's own backstop", async () => {
  const header = await readFile(path.join(m.repoRoot, "firmware/src/serial_setup.h"), "utf8");
  const board = Number(/kScanTimeoutMs = (\d+);/.exec(header)?.[1]);
  const cooldown = Number(/kScanCooldownMs = (\d+);/.exec(header)?.[1]);
  assert.ok(board > 7000, "longer than a bench scan");
  assert.ok(m.usb.DEFAULT_USB_TIMING.scanTimeoutMs > board, "the board answers before the page gives up");
  assert.equal(cooldown, m.pageRules.SCAN_COOLDOWN_MS);
});

// --- Machine ---------------------------------------------------------------------------

function atBinding() {
  const initial = m.machine.initialSetupState({ signedIn: true });
  return { ...initial, ctx: { ...initial.ctx, claimToken: "token", hardwareUid: "AK_X", sessionId: "s-1" }, name: "binding" };
}

test("machine: the Wi-Fi step starts a scan and shows it as scanning", () => {
  const entered = m.machine.reduce(atBinding(), { sessionId: "s-1", type: "BOUND" });
  assert.equal(entered.state.name, "choosing_wifi");
  assert.equal(entered.state.ctx.scan, "scanning");
  assert.deepEqual(entered.effects, [{ type: "scan" }]);
  const listed = m.machine.reduce(entered.state, { networks: [{ rssi: -50, secure: true, ssid: "Home" }], type: "NETWORKS" });
  assert.equal(listed.state.ctx.scan, "ready");
  assert.equal(listed.state.ctx.networks.length, 1);
});

test("machine: a failed first scan means the name is typed, with no error", () => {
  const entered = m.machine.reduce(atBinding(), { sessionId: "s-1", type: "BOUND" });
  const failed = m.machine.reduce(entered.state, { reason: "not_available", type: "SCAN_FAILED" });
  assert.equal(failed.state.name, "choosing_wifi");
  assert.equal(failed.state.ctx.scan, "unavailable");
  assert.equal(failed.state.ctx.wifiError, null);
  assert.equal(failed.state.failure, null);
});

test("machine: Scan again rescans once; a failed rescan keeps the list it had", () => {
  const entered = m.machine.reduce(atBinding(), { sessionId: "s-1", type: "BOUND" });
  const listed = m.machine.reduce(entered.state, { networks: [{ rssi: -50, secure: true, ssid: "Home" }], type: "NETWORKS" });
  const again = m.machine.reduce(listed.state, { type: "RESCAN" });
  assert.deepEqual(again.effects, [{ type: "scan" }]);
  assert.equal(again.state.ctx.scan, "scanning");
  assert.equal(again.state.ctx.networks.length, 1);
  assert.deepEqual(m.machine.reduce(again.state, { type: "RESCAN" }).effects, [], "one scan at a time");
  const failed = m.machine.reduce(again.state, { reason: "pairing_active", type: "SCAN_FAILED" });
  assert.equal(failed.state.ctx.scan, "ready");
  assert.equal(failed.state.ctx.networks[0].ssid, "Home");
});

test("machine: after a refused password the list comes back without a new scan", () => {
  const entered = m.machine.reduce(atBinding(), { sessionId: "s-1", type: "BOUND" });
  const listed = m.machine.reduce(entered.state, { networks: [{ rssi: -50, secure: true, ssid: "Home" }], type: "NETWORKS" });
  const sent = m.machine.reduce(listed.state, { password: "pw", ssid: "Home", type: "WIFI_ENTERED" });
  const acked = m.machine.reduce(sent.state, { ack: { accepted: true, next_step: "connect_to_cloud" }, type: "PROVISION_ACK" });
  const started = m.machine.reduce(acked.state, { event: { event: "wifi_connecting" }, type: "BOARD_EVENT" });
  const refused = m.machine.reduce(started.state, { event: { event: "wifi_failed", final: true, reason: m.types.BOARD_REASONS.wrongPassword }, type: "BOARD_EVENT" });
  assert.equal(refused.state.name, "choosing_wifi");
  assert.ok(refused.state.ctx.wifiError);
  assert.equal(refused.effects.some((effect) => effect.type === "scan"), false);
  assert.equal(refused.state.ctx.scan, "ready");
  assert.equal(refused.state.ctx.networks.length, 1);
});

test("machine: scan results outside the Wi-Fi step change nothing", () => {
  const state = atBinding();
  assert.deepEqual(m.machine.reduce(state, { networks: [{ rssi: -1, secure: true, ssid: "x" }], type: "NETWORKS" }).state, state);
  assert.deepEqual(m.machine.reduce(state, { type: "RESCAN" }).effects, []);
});

// --- USB adapter against the practice board ---------------------------------------------

async function adapterFor(scenario) {
  const practice = m.fakeCloud.createPracticeCloud({ hardwareUid: m.fake.FAKE_UID, latencyMs: 0, scenario });
  const board = await m.fake.createFakeBoard({ cloud: practice, scenario, speed: 0 });
  const device = m.usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: FAST,
  });
  await device.connect();
  return { board, device };
}

test("adapter: setup_scan returns the board's networks with signal and security", async () => {
  const { board, device } = await adapterFor("ready");
  const networks = await device.link.scanNetworks();
  assert.ok(networks.length >= 3);
  for (const network of networks) {
    assert.equal(typeof network.ssid, "string");
    assert.equal(typeof network.rssi, "number");
    assert.equal(typeof network.secure, "boolean");
  }
  assert.ok(networks.some((network) => network.secure === false), "an open network is reported as such");
  assert.ok(board.world.commandsReceived.includes("setup_scan"));
  await device.link.close();
});

test("adapter: firmware without the USB scan is refused as not_available", async () => {
  const { device } = await adapterFor("old_firmware");
  await assert.rejects(device.link.scanNetworks(), (error) => {
    assert.equal(error.code, "setup_refused");
    assert.equal(error.boardError, "not_available");
    return true;
  });
  await device.link.close();
});

test("adapter: an empty scan is an empty list, not an error", async () => {
  const { board, device } = await adapterFor("no_networks");
  assert.deepEqual(await device.link.scanNetworks(), []);
  assert.equal(board.world.scans, 1);
  await device.link.close();
});

test("practice board: a second scan inside the cooldown runs no radio scan", async () => {
  // speed 1 keeps the 10 s cooldown; the first scan's 2.5 s wait is the cost.
  const practice = m.fakeCloud.createPracticeCloud({ hardwareUid: m.fake.FAKE_UID, latencyMs: 0, scenario: "ready" });
  const board = await m.fake.createFakeBoard({ cloud: practice, random: () => 0.5, scenario: "ready", speed: 1 });
  const device = m.usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: { ...FAST, answerTimeoutMs: 400, scanTimeoutMs: 6000 },
  });
  await device.connect();
  const first = await device.link.scanNetworks();
  const second = await device.link.scanNetworks();
  assert.deepEqual(second, first);
  assert.equal(board.world.scans, 1);
  await device.link.close();
});

// --- Whole flow -------------------------------------------------------------------------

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
  const runner = m.run.createSetupRunner({ browserSupported: true, cloud, device, faultOf: m.usb.usbFaultOf, release: board.release, setTimer: (fn, ms) => setTimeout(fn, ms === m.run.SCAN_REPEAT_MS || ms === m.run.SCAN_EMPTY_REPEAT_MS ? 20 : ms) });
  auth.onAuthChange((change) => {
    if (change === "signed_in") runner.send({ type: "SIGNED_IN" });
    else runner.send({ expired: change === "expired", type: "SIGNED_OUT" });
  });
  return { auth, board, runner };
}

function until(runner, predicate, ms = 5000) {
  if (predicate(runner.snapshot())) return Promise.resolve(runner.snapshot());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      const { state } = runner.snapshot();
      reject(new Error(`timed out in ${state.name} (scan ${state.ctx.scan})`));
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

async function toWifiScan(flow) {
  flow.runner.start();
  await until(flow.runner, (s) => s.state.name === "plan_ready");
  flow.runner.accept({ erase: false });
  await until(flow.runner, (s) => s.state.name === "signing_in");
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  return until(flow.runner, (s) => s.state.name === "choosing_wifi" && s.state.ctx.scan !== "scanning");
}

test("flow: the Wi-Fi step lists the board's networks; a picked one goes to the board", async () => {
  const flow = await flowFor("ready");
  const wifi = await toWifiScan(flow);
  assert.equal(wifi.state.ctx.scan, "ready");
  const rows = m.pageRules.networkRows(wifi.state.ctx.networks);
  assert.equal(rows[0].ssid, "Home Wi-Fi");
  assert.equal(rows.filter((row) => row.ssid === "Home Wi-Fi").length, 1, "the duplicate is merged");
  flow.runner.send({ type: "RESCAN" });
  await until(flow.runner, (s) => s.state.ctx.scan === "ready");
  assert.equal(flow.board.world.scans, 2);
  flow.runner.send({ password: "correct horse battery", ssid: rows[0].ssid, type: "WIFI_ENTERED" });
  await until(flow.runner, (s) => s.state.name === "naming");
  assert.equal(flow.board.world.claimed, true);
  flow.runner.cancel();
  flow.runner.dispose();
});

test("flow: firmware that cannot scan falls back to the typed name, with no fault or error", async () => {
  const flow = await flowFor("old_firmware");
  const wifi = await toWifiScan(flow);
  assert.equal(wifi.state.name, "choosing_wifi");
  assert.equal(wifi.state.ctx.scan, "unavailable");
  assert.equal(wifi.state.ctx.wifiError, null);
  assert.equal(wifi.fault, null);
  flow.runner.cancel();
  flow.runner.dispose();
});

test("flow: a scan that finds nothing leaves an empty list to type past", async () => {
  const flow = await flowFor("no_networks");
  const wifi = await toWifiScan(flow);
  assert.equal(wifi.state.ctx.scan, "ready");
  assert.deepEqual(wifi.state.ctx.networks, []);
  assert.equal(wifi.fault, null);
  assert.equal(flow.board.world.scans, 1 + Math.floor(m.run.SCAN_ASK_FOR_MS / m.run.SCAN_EMPTY_REPEAT_MS), "a board that is joining its Wi-Fi says the same: ask again");
  flow.runner.cancel();
  flow.runner.dispose();
});

test("flow: a board that joins its saved Wi-Fi first is asked for the list again, by itself", async () => {
  const flow = await flowFor("scan_late");
  const wifi = await toWifiScan(flow);
  assert.equal(wifi.state.ctx.scan, "ready");
  assert.ok(wifi.state.ctx.networks.length > 0);
  assert.equal(flow.board.world.commandsReceived.filter((cmd) => cmd === "setup_scan").length, 3);
  flow.runner.cancel();
  flow.runner.dispose();
});

test("flow: a board that never scans is asked for half a minute, then the name is typed and works", async () => {
  const flow = await flowFor("scan_never");
  const wifi = await toWifiScan(flow);
  assert.equal(wifi.state.ctx.scan, "failed");
  assert.equal(wifi.fault, null);
  assert.equal(flow.board.world.commandsReceived.filter((cmd) => cmd === "setup_scan").length, 1 + Math.floor(m.run.SCAN_ASK_FOR_MS / m.run.SCAN_REPEAT_MS));
  flow.runner.send({ password: "correct horse battery", ssid: "Home Wi-Fi", type: "WIFI_ENTERED" });
  await until(flow.runner, (s) => s.state.name === "naming");
  flow.runner.cancel();
  flow.runner.dispose();
});

test("flow: a network typed while the page waits to scan again ends the scans", async () => {
  const flow = await flowFor("scan_never");
  flow.runner.start();
  await until(flow.runner, (s) => s.state.name === "plan_ready");
  flow.runner.accept({ erase: false });
  await until(flow.runner, (s) => s.state.name === "signing_in");
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  await until(flow.runner, (s) => s.state.name === "choosing_wifi");
  flow.runner.send({ password: "correct horse battery", ssid: "Home Wi-Fi", type: "WIFI_ENTERED" });
  await until(flow.runner, (s) => s.state.name === "naming");
  const asked = flow.board.world.commandsReceived.filter((cmd) => cmd === "setup_scan").length;
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(flow.board.world.commandsReceived.filter((cmd) => cmd === "setup_scan").length, asked);
  assert.ok(asked <= 1);
  flow.runner.cancel();
  flow.runner.dispose();
});

test("flow: closing the runner ends a scan that waits to be asked again", async () => {
  const flow = await flowFor("scan_never");
  const asked = () => flow.board.world.commandsReceived.filter((cmd) => cmd === "setup_scan").length;
  flow.runner.start();
  await until(flow.runner, (s) => s.state.name === "plan_ready");
  flow.runner.accept({ erase: false });
  await until(flow.runner, (s) => s.state.name === "signing_in");
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  await until(flow.runner, (s) => s.state.name === "choosing_wifi");
  while (asked() === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  flow.runner.dispose();
  const before = asked();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(asked(), before);
  assert.ok(before < 1 + Math.floor(m.run.SCAN_ASK_FOR_MS / m.run.SCAN_REPEAT_MS));
});

test("the practice board offers the empty-scan scenario", () => {
  assert.ok(m.fake.FAKE_SCENARIOS.includes("no_networks"));
});

test("machine: a scan the board refused for now can be tried again; only an old board has no scan", () => {
  const entered = m.machine.reduce(atBinding(), { sessionId: "s-1", type: "BOUND" });
  for (const reason of ["scan_busy", "pairing_active", "provisioning_busy", "scan_failed", undefined]) {
    const failed = m.machine.reduce(entered.state, { ...(reason ? { reason } : {}), type: "SCAN_FAILED" });
    assert.equal(failed.state.ctx.scan, "failed", String(reason));
    assert.equal(failed.state.failure, null);
    const again = m.machine.reduce(failed.state, { type: "RESCAN" });
    assert.equal(again.state.ctx.scan, "scanning");
    assert.deepEqual(again.effects, [{ type: "scan" }]);
  }
  const old = m.machine.reduce(entered.state, { reason: "not_available", type: "SCAN_FAILED" });
  assert.equal(old.state.ctx.scan, "unavailable");
});

test("list rules: a name that was not valid UTF-8 is left out (it would be sent back as other bytes)", () => {
  const rows = m.pageRules.networkRows([
    { rssi: -40, secure: true, ssid: "Caf�" },
    { rssi: -60, secure: true, ssid: "Café" },
  ]);
  assert.deepEqual(rows.map((row) => row.ssid), ["Café"]);
});
