import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import test, { after, before } from "node:test";

import { createFakeSerialPort } from "./setup-fake-serial-port.mjs";
import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The real-board loader (web/setup/src/flasher-tool.ts) against a fake esptool
// module: chip checks, exact reads, writes kept out of storage, every failure
// mapped to a UsbFaultCode, the port released on every path. Design r5 4.2-4.4.
// tests/setup-esptool-vendor.test.mjs runs the same loader on the real bundle.

let copy;
let flasher;
let md5;
let usb;
let fake;
let plan;
let release;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadWebSetupModules();
  ({ copy, flasher, md5, usb, fake, plan, release, cleanup } = modules);
});

after(async () => {
  await cleanup();
});

const SETTINGS = { flashFreq: "40m", flashMode: "dio", flashSize: "4MB" };
const RAW_ESPTOOL_TEXT = "Failed to write compressed data to flash after seq 3";
const nodeMd5 = (bytes) => createHash("md5").update(bytes).digest("hex");

function fakeEsptool(config = {}) {
  const flash = new Uint8Array(0x400000).fill(0xff);
  const record = { erases: 0, loaders: [], reads: [], transports: [], writes: [] };
  class UnexpectedChipIdError extends Error {}
  class UnexpectedChipMagicError extends Error {}
  class Transport {
    constructor(device) {
      this.device = device;
      this.signals = [];
      this.lostCallback = null;
      record.transports.push(this);
    }
    trace() {
      console.log("TRACE from the fake transport");
    }
    // Like the real stub: every read ends with a 16-byte MD5 frame that
    // esptool-js 0.7.1 leaves on the line (seen on a real board).
    async read() {
      const frame = record.pendingDigest;
      record.pendingDigest = null;
      if (!frame) throw new Error("Timeout");
      return frame;
    }
    setDeviceLostCallback(callback) {
      this.lostCallback = callback;
    }
    updateDevice(device) {
      this.device = device;
    }
    async setDTR(state) {
      this.signals.push(`DTR ${state}`);
      await this.device.setSignals({ dataTerminalReady: state });
    }
    async setRTS(state) {
      this.signals.push(`RTS ${state}`);
      await this.device.setSignals({ requestToSend: state });
    }
    async disconnect() {
      if (config.hangOnDisconnect) return new Promise(() => undefined);
      if (config.disconnectThrows) throw new Error("Failed to execute 'close' on 'SerialPort'");
      if (config.lateDisconnect) {
        // Like esptool-js: waits for the locks, then closes whatever device it holds now.
        await new Promise((resolve) => setTimeout(resolve, 60));
        await this.device.close();
        throw new Error("late failure");
      }
      await this.device.close();
    }
  }
  class ESPLoader {
    constructor(options) {
      if (config.constructorError) throw new Error("device.getInfo is not a function");
      this.options = options;
      this.baudrate = options.baudrate;
      this.IS_STUB = false;
      this.FLASH_READ_TIMEOUT = 100000;
      this.transport = options.transport;
      // esptool-js writes to its terminal from the constructor on.
      options.terminal.clean();
      options.terminal.writeLine("esptool.js");
      record.loaders.push(this);
    }
    async main(mode) {
      this.mode = mode;
      await this.transport.device.open({ baudRate: this.options.romBaudrate });
      this.transport.trace("readLoop exited"); // esptool-js traces to console.log regardless of `tracing`
      if (config.mainError) throw config.mainError(UnexpectedChipIdError);
      this.chip = { CHIP_NAME: config.chip ?? "ESP32", readMac: async () => config.mac ?? "02:00:00:AD:D0:02" };
      this.IS_STUB = !config.noStub;
      if (config.fellBack) this.baudrate = this.options.romBaudrate;
      return "ESP32-D0WD-V3 (revision v3.1)";
    }
    async detectFlashSize() {
      return "flashSize" in config ? config.flashSize : "4MB";
    }
    async eraseFlash() {
      record.erases += 1;
      flash.fill(0xff);
    }
    async readFlash(addr, size) {
      record.reads.push([addr, size]);
      if (config.hangRead) return new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), this.FLASH_READ_TIMEOUT));
      if (config.readError) throw new Error("Failed to read memory: Serial data stream stopped");
      const data = flash.slice(addr, addr + size);
      record.pendingDigest = config.noDigest ? null : Uint8Array.from(Buffer.from(nodeMd5(data), "hex"));
      if (config.shortRead) return data.slice(0, size - 1);
      if (config.longRead) return new Uint8Array([...data, 0xff, 0xff, 0xff, 0xff]);
      if (config.corruptRead) data[7] ^= 0x01;
      return data;
    }
    async flashMd5sum(addr, size) {
      if (record.pendingDigest) throw new Error("Serial data stream stopped: Possible serial noise or corruption.");
      return nodeMd5(flash.subarray(addr, addr + size));
    }
    async writeFlash(options) {
      record.writes.push(options);
      for (const [index, file] of options.fileArray.entries()) {
        const compressed = Math.ceil(file.data.length / 3);
        options.reportProgress(index, 0, compressed);
        if (index === 1 && config.writeError) throw new Error(RAW_ESPTOOL_TEXT);
        if (index === 1 && config.unplugDuringWrite) {
          this.transport.device.unplug();
          throw new Error("Serial data stream stopped: Possible serial noise or corruption.");
        }
        options.reportProgress(index, Math.floor(compressed / 2), compressed);
        flash.set(file.data, file.address);
        if (options.calculateMD5Hash(file.data) !== nodeMd5(flash.subarray(file.address, file.address + file.data.length))) {
          throw new Error("MD5 of file does not match data in flash!");
        }
        options.reportProgress(index, compressed, compressed);
      }
    }
  }
  return { flash, module: { ESPLoader, Transport, UnexpectedChipIdError, UnexpectedChipMagicError }, record };
}

function openWith(config = {}, options = {}) {
  const esp = fakeEsptool(config);
  const port = createFakeSerialPort(config.openError ? { openError: config.openError } : {});
  const open = flasher.createEsptoolLoader(esp.module, { releaseTimeoutMs: 50, sleep: async () => undefined, ...options });
  return { esp, open, port };
}

// An ESP32 image whose header already says dio, 40m, 4MB (bytes 2-3).
function bootloaderImage(length = 0x5000, mode = 2, sizeFreq = 0x20) {
  const data = new Uint8Array(randomBytes(length));
  data[0] = 0xe9;
  data[2] = mode;
  data[3] = sizeFreq;
  return data;
}

const PARTS = () => [
  { data: bootloaderImage(), offset: 0x1000 },
  { data: new Uint8Array(randomBytes(0xc00)), offset: 0x8000 },
  { data: new Uint8Array(randomBytes(0x2000)), offset: 0xe000 },
  { data: new Uint8Array(randomBytes(0x30001)), offset: 0x10000 },
];

async function rejectsWith(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.name, "UsbError");
    assert.equal(error.code, code);
    assert.ok(!error.message.includes("seq") && !error.message.includes("Serial data"), "no esptool text in the message");
    return true;
  });
}

function silenceCheck() {
  const calls = [];
  const saved = {};
  for (const name of ["debug", "error", "info", "log", "warn"]) {
    saved[name] = console[name];
    console[name] = (...args) => calls.push([name, ...args]);
  }
  return () => {
    Object.assign(console, saved);
    return calls;
  };
}

test("md5Hex matches node's MD5 at every padding edge", () => {
  for (const length of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 1000, 0x5000]) {
    const bytes = new Uint8Array(randomBytes(length));
    assert.equal(md5.md5Hex(bytes), nodeMd5(bytes), `length ${length}`);
  }
});

test("a classic ESP32: exact reads, the given parts written with the given settings, reset and the port closed", async () => {
  const { esp, open, port } = openWith();
  esp.flash.set(new Uint8Array(0xc00).fill(0x11), 0x8000);
  const storage = new Uint8Array(randomBytes(0x5000));
  esp.flash.set(storage, 0x9000);
  const restore = silenceCheck();
  const loader = await open(port);

  const [created] = esp.record.loaders;
  assert.equal(created.mode, "default_reset");
  assert.equal(created.options.baudrate, 460800);
  assert.equal(created.options.romBaudrate, 115200);
  assert.equal(created.options.debugLogging, false);
  assert.equal(created.options.enableTracing, false);
  assert.deepEqual(port.log, ["open 115200"], "esptool-js opens the closed port at the ROM speed");

  assert.deepEqual(await loader.readFlash(0x8000, 0xc00), new Uint8Array(0xc00).fill(0x11));
  assert.deepEqual(await loader.readFlash(0x9000, 0x5000), storage);

  const parts = PARTS();
  const progress = [];
  await loader.writeFlash(parts, SETTINGS, (written) => progress.push(written));
  const [write] = esp.record.writes;
  assert.equal(write.flashMode, "dio");
  assert.equal(write.flashFreq, "40m");
  assert.equal(write.flashSize, "4MB");
  assert.equal(write.compress, true);
  assert.equal(write.eraseAll, false);
  assert.equal(typeof write.calculateMD5Hash, "function");
  assert.deepEqual(write.fileArray.map((file) => file.address), [0x1000, 0x8000, 0xe000, 0x10000]);
  write.fileArray.forEach((file, index) => assert.equal(file.data, parts[index].data, "the bytes given, not a merged image"));
  assert.deepEqual(esp.flash.subarray(0x9000, 0xe000), storage, "storage untouched");
  const total = parts.reduce((sum, part) => sum + part.data.length, 0);
  assert.equal(progress.at(-1), total);
  assert.ok(progress.every((value, index) => index === 0 || value > progress[index - 1]), "progress only grows");
  assert.equal(esp.record.erases, 0, "no erase unless asked");

  await loader.resetAndClose();
  await loader.resetAndClose();
  assert.deepEqual(esp.record.transports[0].signals, ["DTR false", "RTS true", "RTS false"], "EN pulsed with IO0 high: the app starts");
  assert.equal(port.isOpen, false);
  assert.equal(port.log.at(-1), "close");
  assert.deepEqual(restore(), [], "nothing logged");
});

test("the chip's own address tells boards apart; one that reads as nothing is a failed read", async () => {
  const good = openWith();
  const loader = await good.open(good.port);
  assert.equal(await loader.chipId(), "02:00:00:ad:d0:02");
  await loader.resetAndClose();
  for (const mac of ["00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff", ""]) {
    const bad = openWith({ mac: mac || "?" });
    const session = await bad.open(bad.port);
    await rejectsWith(session.chipId(), "read_failed");
    await session.resetAndClose();
  }
});

test("erase only when the adapter asks", async () => {
  const { esp, open, port } = openWith();
  const loader = await open(port);
  await loader.writeFlash(PARTS(), SETTINGS, () => undefined);
  assert.equal(esp.record.erases, 0);
  await loader.eraseFlash();
  assert.equal(esp.record.erases, 1);
  await loader.resetAndClose();
});

test("anything but a classic ESP32 with 4 MB is refused, and the port is closed", async () => {
  for (const config of [
    { chip: "ESP32-S3" },
    { chip: "ESP32-C3" },
    { chip: "ESP8266" },
    { flashSize: "2MB" },
    { mainError: (ChipId) => new ChipId("Unexpected chip ID value 99.") },
  ]) {
    const { open, port } = openWith(config);
    await rejectsWith(open(port), "wrong_chip");
    assert.equal(port.isOpen, false, JSON.stringify(config));
  }
  const { open, port } = openWith({ flashSize: "16MB" });
  await (await open(port)).resetAndClose();
});

test("no answer from the ROM is no_bootloader; a port held elsewhere is port_busy", async () => {
  const quiet = openWith({ mainError: () => new Error("Failed to connect with the device") });
  await rejectsWith(quiet.open(quiet.port), "no_bootloader");
  assert.equal(quiet.port.isOpen, false);

  const busy = openWith({ openError: new DOMException("Failed to open serial port.", "NetworkError") });
  await rejectsWith(busy.open(busy.port), "port_busy");
  assert.equal(busy.port.isOpen, false);
});

test("a short, long or damaged read fails instead of returning padded bytes", async () => {
  for (const config of [{ shortRead: true }, { longRead: true }, { corruptRead: true }, { readError: true }, { noDigest: true }]) {
    const { open, port } = openWith(config);
    const loader = await open(port);
    await rejectsWith(loader.readFlash(0x9000, 0x5000), "read_failed");
    await loader.resetAndClose();
    assert.equal(port.isOpen, false);
  }
});

test("a failed write is write_failed in plain words, and later sessions use 115200", async () => {
  const esp = fakeEsptool({ writeError: true });
  const port = createFakeSerialPort();
  const open = flasher.createEsptoolLoader(esp.module, { releaseTimeoutMs: 50, sleep: async () => undefined });
  const loader = await open(port);
  await rejectsWith(loader.writeFlash(PARTS(), SETTINGS, () => undefined), "write_failed");
  await loader.resetAndClose();
  assert.equal(port.isOpen, false);
  const again = await open(port);
  assert.equal(esp.record.loaders[1].options.baudrate, 115200);
  await again.resetAndClose();
});

test("unplugged during the write: disconnected, no reset attempted, nothing hangs", async () => {
  const { esp, open, port } = openWith({ unplugDuringWrite: true });
  const loader = await open(port);
  await rejectsWith(loader.writeFlash(PARTS(), SETTINGS, () => undefined), "disconnected");
  await loader.resetAndClose();
  assert.deepEqual(esp.record.transports[0].signals, []);
  assert.equal(port.isOpen, false);
});

test("a release that never comes free still ends: the port is closed directly", async () => {
  const { open, port } = openWith({ hangOnDisconnect: true });
  const loader = await open(port);
  await loader.resetAndClose();
  assert.equal(port.isOpen, false);
});

test("nothing is ever written inside storage (0x9000-0xE000), not even by sector rounding", async () => {
  assert.equal(flasher.touchesStorage(0x8000, 0xc00), false);
  assert.equal(flasher.touchesStorage(0x8000, 0x1000), false);
  assert.equal(flasher.touchesStorage(0x8000, 0x1001), true);
  assert.equal(flasher.touchesStorage(0x8ffc, 1), false);
  assert.equal(flasher.touchesStorage(0x8ffd, 1), true, "esptool pads to 4 bytes");
  assert.equal(flasher.touchesStorage(0xdfff, 1), true);
  assert.equal(flasher.touchesStorage(0xe000, 0x2000), false);
  assert.equal(flasher.touchesStorage(0x0, 0x400000), true);
  for (const bad of [
    [{ data: new Uint8Array(16), offset: 0x9000 }],
    [{ data: new Uint8Array(0x1001), offset: 0x8000 }],
    [{ data: new Uint8Array(16), offset: 0xd000 }],
    [{ data: new Uint8Array(0x10000), offset: 0x0 }],
    [{ data: new Uint8Array(0), offset: 0x10000 }],
    [],
  ]) {
    const { esp, open, port } = openWith();
    const loader = await open(port);
    await assert.rejects(loader.writeFlash(bad, SETTINGS, () => undefined), (error) => error.code === "firmware_corrupt");
    assert.equal(esp.record.writes.length, 0, "refused before esptool is called");
    await loader.resetAndClose();
  }
});

// --- Through the adapter ------------------------------------------------------------------

const FAST = { answerTimeoutMs: 30, infoWindowMs: 200, listenMs: 40, probeAskAfterMs: 5, resetPulseMs: 1, scanTimeoutMs: 30 };

test("through the adapter: text mode and loader take turns on one port, all at 115200", async () => {
  const board = await fake.createFakeBoard({ scenario: "fresh", speed: 0 });
  const esp = fakeEsptool();
  const port = createFakeSerialPort();
  const device = usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: flasher.createEsptoolLoader(esp.module, { releaseTimeoutMs: 50, sleep: async () => undefined }),
    release: board.release,
    requestPort: async () => port,
    timing: FAST,
  });
  await device.connect();
  const probe = await device.flasher.probe();
  assert.equal(probe.storage.length, 0x5000);
  assert.ok(probe.storage.every((byte) => byte === 0xff));
  const result = plan.planFirmware(probe, board.release);
  assert.equal(result.kind, "install");

  const fractions = [];
  await device.flasher.flash(result, { erase: true }, (fraction) => fractions.push(fraction));
  assert.equal(esp.record.erases, 1);
  const [write] = esp.record.writes;
  assert.deepEqual(write.fileArray.map((file) => file.address), board.release.parts.map((part) => part.offset));
  assert.ok(write.fileArray.every((file) => !flasher.touchesStorage(file.address, file.data.length)));
  assert.equal(write.flashMode, board.release.flashMode);
  assert.equal(write.flashSize, board.release.flashSize);
  assert.equal(write.flashFreq, board.release.flashFreq);
  assert.equal(fractions.at(-1), 1);

  // Text session, probe loader, flash loader: each opens the closed port and closes it again.
  const opens = port.log.filter((line) => line.startsWith("open"));
  assert.deepEqual(opens, ["open 115200", "open 115200", "open 115200"]);
  const sequence = port.log.filter((line) => line === "close" || line.startsWith("open"));
  assert.deepEqual(sequence, ["open 115200", "close", "open 115200", "close", "open 115200", "close"]);
  assert.equal(port.isOpen, false);
});

test("through the adapter: a wrong chip during the probe reaches the page as its own message", async () => {
  const board = await fake.createFakeBoard({ scenario: "fresh", speed: 0 });
  const esp = fakeEsptool({ chip: "ESP32-S3" });
  const port = createFakeSerialPort();
  const device = usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: flasher.createEsptoolLoader(esp.module, { releaseTimeoutMs: 50, sleep: async () => undefined }),
    release: board.release,
    requestPort: async () => port,
    timing: FAST,
  });
  await device.connect();
  await rejectsWith(device.flasher.probe(), "wrong_chip");
  assert.equal(port.isOpen, false);
  const message = copy.failureMessage("probe_incomplete", "wrong_chip", null);
  assert.equal(message.title, "This board is not supported");
  assert.equal(message.primary, "start_over");
});

// --- Review fixes (S6 review) -------------------------------------------------------------

test("S1: reads wait at most 5 s per packet, and a pulled cable fails the read at once", async () => {
  const { esp, open, port } = openWith({ hangRead: true });
  const loader = await open(port);
  assert.equal(esp.record.loaders[0].FLASH_READ_TIMEOUT, 5000, "not esptool's 100 s");
  const started = Date.now();
  setTimeout(() => port.unplug(), 20);
  await rejectsWith(loader.readFlash(0x9000, 0x5000), "disconnected");
  assert.ok(Date.now() - started < 1000, "failed promptly");
  await loader.resetAndClose();
  assert.equal(port.listenerCount(), 0);
});

test("S2: without the flasher stub nothing goes on (its 16 KB erase blocks would reach storage)", async () => {
  const { esp, open, port } = openWith({ noStub: true });
  await rejectsWith(open(port), "no_bootloader");
  assert.equal(port.isOpen, false);
  assert.equal(esp.record.writes.length + esp.record.reads.length, 0);
});

test("S3: a flash chip that does not identify itself is refused with its own message", async () => {
  for (const flashSize of [undefined, "256MB-ish"]) {
    const { open, port } = openWith({ flashSize });
    await rejectsWith(open(port), "unknown_flash");
    assert.equal(port.isOpen, false);
  }
  for (const code of ["probe_incomplete", "flash_failed"]) {
    const message = copy.failureMessage(code, "unknown_flash", null);
    assert.equal(message.title, "The board's memory could not be identified");
  }
});

test("N1: when esptool-js falls back to 115200 itself, later sessions start at 115200", async () => {
  const esp = fakeEsptool({ fellBack: true });
  const port = createFakeSerialPort();
  const open = flasher.createEsptoolLoader(esp.module, { releaseTimeoutMs: 50, sleep: async () => undefined });
  await (await open(port)).resetAndClose();
  await (await open(port)).resetAndClose();
  assert.deepEqual(esp.record.loaders.map((loader) => loader.options.baudrate), [460800, 115200]);
});

test("N3: a bootloader whose header differs from the plan is not written (esptool-js would leave its SHA-256 wrong)", async () => {
  for (const data of [bootloaderImage(0x5000, 0), bootloaderImage(0x5000, 2, 0x2f), new Uint8Array(0x5000)]) {
    const { esp, open, port } = openWith();
    const loader = await open(port);
    await rejectsWith(loader.writeFlash([{ data, offset: 0x1000 }], SETTINGS, () => undefined), "firmware_corrupt");
    assert.equal(esp.record.writes.length, 0);
    await loader.resetAndClose();
  }
  assert.equal(flasher.headerMatches(bootloaderImage(), SETTINGS), true);
  assert.equal(flasher.headerMatches(bootloaderImage(), { ...SETTINGS, flashFreq: "80m" }), false);
});

test("N6: a loader that fails to construct still closes up and drops its listener", async () => {
  const { open, port } = openWith({ constructorError: true });
  await rejectsWith(open(port), "no_bootloader");
  assert.equal(port.listenerCount(), 0);
  assert.equal(port.isOpen, false);
});

test("release falls back to closing the port when esptool's disconnect throws", async () => {
  const { open, port } = openWith({ disconnectThrows: true });
  const loader = await open(port);
  await loader.resetAndClose();
  assert.equal(port.isOpen, false);
  assert.equal(port.listenerCount(), 0);
});

test("N2: a disconnect that finishes after the timeout neither rejects unhandled nor closes the reopened port", async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { open, port } = openWith({ lateDisconnect: true }, { releaseTimeoutMs: 10 });
    const loader = await open(port);
    await loader.resetAndClose();
    assert.equal(port.isOpen, false, "closed directly after the timeout");
    await port.open({ baudRate: 115200 }); // the adapter's text session
    await new Promise((resolve) => setTimeout(resolve, 120));
    assert.equal(port.isOpen, true, "the late disconnect left the adapter's port alone");
    assert.deepEqual(unhandled, []);
    await port.close();
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("N3: the page accepts only releases built for dio, 40m and 4MB", () => {
  const manifest = (flash) => ({ firmware_version: "1.1.0", flash, parts: [], schema_version: 1 });
  assert.equal(release.parseManifest(manifest({ freq: "40m", mode: "dio", size: "4MB" })).release.flashMode, "dio");
  for (const flash of [
    { freq: "40m", mode: "qio", size: "4MB" },
    { freq: "80m", mode: "dio", size: "4MB" },
    { freq: "40m", mode: "dio", size: "8MB" },
  ]) {
    assert.throws(() => release.parseManifest(manifest(flash)), /must be dio, 40m and 4MB/, JSON.stringify(flash));
  }
});
