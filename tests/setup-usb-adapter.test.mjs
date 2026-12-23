import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The USB adapter (lib/setup/adapters/usb.ts) against the fake serial board
// (web/setup/src/fake-board.ts): boot noise, damaged lines, resets on open,
// a cable pulled mid-flash. Design r5 2.3, 4.3, 5.4; stage S5.

let usb;
let fake;
let plan;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadWebSetupModules();
  usb = modules.usb;
  fake = modules.fake;
  plan = modules.plan;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const FAST = { answerTimeoutMs: 60, infoWindowMs: 400, listenMs: 80, probeAskAfterMs: 15, resetPulseMs: 1, scanTimeoutMs: 60 };

function seeded(seed = 7) {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) >>> 0;
    return x / 2 ** 32;
  };
}

async function setupFor(scenario) {
  const board = await fake.createFakeBoard({ random: seeded(), scenario, speed: 0 });
  const device = usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: FAST,
  });
  return { board, device };
}

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "UsbError");
    assert.equal(error.code, code);
    return true;
  });
}

test("a bare chip: the probe reads blank storage and the plan pre-ticks erase", async () => {
  const { board, device } = await setupFor("fresh");
  await device.connect();
  const probe = await device.flasher.probe();
  assert.equal(probe.info, null);
  assert.equal(probe.storage.length, 0x5000);
  assert.equal(probe.partitionTable.length, 0xc00);
  assert.ok(probe.bootLines.some((line) => line.startsWith("ets ")), "ROM banner kept for the probe");
  const result = plan.planFirmware(probe, board.release);
  assert.equal(result.kind, "install");
  assert.equal(result.erasePreTicked, true);
  await device.link.close();
});

test("boot noise and log lines before the first answer do not hide the board's version", async () => {
  const { board, device } = await setupFor("update");
  await device.connect();
  const probe = await device.flasher.probe();
  assert.equal(probe.info.firmware_version, "1.0.2");
  assert.ok(probe.bootLines.some((line) => line.startsWith("rst:0x1")));
  assert.ok(probe.bootLines.includes("AddOne firmware 1.0.2"));
  const result = plan.planFirmware(probe, board.release);
  assert.equal(result.kind, "update");
  assert.equal(result.erasePreTicked, false);
  assert.equal(result.eraseRequired, false);
});

test("the probe waits for a 2.x board that answers only after its start pattern", async () => {
  const probeOf = async (version) => {
    const board = await fake.createFakeBoard({ random: seeded(), scenario: "update", speed: 0, startMs: 200, version });
    const device = usb.createUsbSetup({
      fetchPart: board.fetchPart,
      openLoader: board.openLoader,
      release: board.release,
      requestPort: board.requestPort,
      timing: { ...FAST, slowListenMs: 600 },
    });
    await device.connect();
    return device.flasher.probe();
  };
  const slow = await probeOf("2.1.0");
  assert.match(slow.bootLines.join("\n"), /AddOne firmware 2\./);
  assert.equal(slow.info?.firmware_version, "2.1.0");
  // 1.x has no start pattern: no longer wait.
  assert.equal((await probeOf("1.0.2")).info, null);
});

test("a damaged line is sent again with the same id and answered once", async () => {
  const { board, device } = await setupFor("noisy");
  await device.connect();
  const info = await device.link.open();
  assert.equal(info.hardware_uid, "AK_FAKE0123456789ABCDEF01");
  assert.equal(board.world.commandsReceived.filter((cmd) => cmd === "setup_info").length, 2);
});

test("three damaged exchanges in a row end as an unreliable link", async () => {
  const { board, device } = await setupFor("unreliable");
  await device.connect();
  await rejectsWith(device.link.open(), "unreliable_link");
  assert.equal(board.world.commandsReceived.filter((cmd) => cmd === "setup_info").length, 3);
});

test("a board that resets when the port opens still answers setup_info", async () => {
  const { board, device } = await setupFor("reset_on_open");
  await device.connect();
  const info = await device.link.open();
  assert.equal(info.firmware_version, "1.0.2");
  assert.ok(board.world.resets >= 1);
});

test("installing writes the four parts, resets the board and it answers on the new version", async () => {
  const { board, device } = await setupFor("fresh");
  await device.connect();
  const probe = await device.flasher.probe();
  const flashPlan = plan.planFirmware(probe, board.release);
  const progress = [];
  await device.flasher.flash(flashPlan, { erase: true }, (fraction) => progress.push(fraction));
  assert.equal(board.world.erased, 1);
  assert.equal(board.world.firmwareVersion, "1.1.0");
  assert.equal(progress.at(-1), 1);
  assert.ok(progress.every((value, index) => index === 0 || value >= progress[index - 1]), "progress never goes back");
  const info = await device.link.open();
  assert.equal(info.firmware_version, "1.1.0");
  assert.equal(info.identity_state, "ready");
});

test("an update without erase keeps the board's storage", async () => {
  const { board, device } = await setupFor("update");
  await device.connect();
  const before = await device.flasher.probe();
  await device.flasher.flash(plan.planFirmware(before, board.release), { erase: false }, () => undefined);
  assert.equal(board.world.erased, 0);
  const afterProbe = await device.flasher.probe();
  assert.deepEqual(afterProbe.storage, before.storage);
  assert.equal(afterProbe.info.firmware_version, "1.1.0");
});

test("the port closing mid-flash is reported as a disconnect, and the board recovers on reconnect", async () => {
  const { board, device } = await setupFor("unplug_flash");
  let disconnects = 0;
  device.onDisconnect(() => {
    disconnects += 1;
  });
  await device.connect();
  const flashPlan = plan.planFirmware(await device.flasher.probe(), board.release);
  await rejectsWith(device.flasher.flash(flashPlan, { erase: true }, () => undefined), "disconnected");
  assert.equal(disconnects, 1);
  await device.connect();
  const again = plan.planFirmware(await device.flasher.probe(), board.release);
  await device.flasher.flash(again, { erase: true }, () => undefined);
  assert.equal((await device.link.open()).firmware_version, "1.1.0");
});

test("firmware files are checked before the board is touched", async () => {
  const { board, device } = await setupFor("bad_firmware_file");
  await device.connect();
  const flashPlan = plan.planFirmware(await device.flasher.probe(), board.release);
  await rejectsWith(device.flasher.flash(flashPlan, { erase: true }, () => undefined), "firmware_corrupt");
  assert.equal(board.world.writes, 0);
  assert.equal(board.world.erased, 0);
});

test("port faults are named: none chosen, blocked, busy, no bootloader", async () => {
  await rejectsWith((await setupFor("no_port")).device.connect(), "no_port");
  await rejectsWith((await setupFor("blocked")).device.connect(), "serial_blocked");
  await rejectsWith((await setupFor("port_busy")).device.connect(), "port_busy");
  const { device } = await setupFor("no_bootloader");
  await device.connect();
  await rejectsWith(device.flasher.probe(), "no_bootloader");
});

test("a command the board refuses comes back as a refused ack, never a crash", async () => {
  const { device } = await setupFor("same");
  await device.connect();
  const ack = await device.link.provision({
    claim_token: "token",
    onboarding_session_id: "11111111-2222-4333-8444-555555555555",
    schema_version: 1,
    wifi_password: "secret-password",
    wifi_ssid: "Home",
  });
  assert.equal(ack.accepted, false);
  assert.equal(ack.message, "not_available");
});

test("abort ends a probe at its next checkpoint and the next connect gets the port", async () => {
  // A board running other firmware: the probe listens for the whole window.
  const board = await fake.createFakeBoard({ scenario: "unknown_data", speed: 0 });
  const device = usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: { ...FAST, listenMs: 2000 },
  });
  await device.connect();
  const probe = device.flasher.probe();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const started = Date.now();
  device.abort();
  await rejectsWith(probe, "cancelled");
  assert.ok(Date.now() - started < 500, "stopped without waiting out the listen");
  await device.connect();
  assert.equal(board.port.isOpen, true);
  await device.link.close();
  assert.equal(board.port.isOpen, false);
});
