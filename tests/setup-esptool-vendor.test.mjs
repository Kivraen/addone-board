import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

import { buildPage, ESPTOOL_VENDOR_DIR, ESPTOOL_VERSION } from "../web/setup/build.mjs";
import { createFakeSerialPort } from "./setup-fake-serial-port.mjs";
import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The vendored esptool-js (web/setup/vendor/esptool-js): its checksum, the
// build output, and the loader in flasher-tool.ts running on the real bundle
// (real ESPLoader read/write code and real Transport over a fake port; only
// the chip's replies are simulated). Design r5 4.4, stage S6.

const BUNDLE = path.join(ESPTOOL_VENDOR_DIR, "bundle.js");
const NOTES = readFileSync(path.join(ESPTOOL_VENDOR_DIR, "VENDORED.md"), "utf8");
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

let esptool;
let flasher;
let cleanup = async () => undefined;
let tempDir;

before(async () => {
  tempDir = mkdtempSync(path.join(os.tmpdir(), "addone-esptool-"));
  // Imported as .mjs so node does not guess the module type.
  const copy = path.join(tempDir, "bundle.mjs");
  copyFileSync(BUNDLE, copy);
  esptool = await import(pathToFileURL(copy).href);
  const modules = await loadWebSetupModules();
  flasher = modules.flasher;
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
  rmSync(tempDir, { force: true, recursive: true });
});

test("bundle.js matches the sha256 recorded in VENDORED.md, and the licence ships with it", () => {
  const recorded = /bundle\.js sha256: `([0-9a-f]{64})`/.exec(NOTES)?.[1];
  assert.ok(recorded, "VENDORED.md records a sha256");
  assert.equal(sha256(readFileSync(BUNDLE)), recorded, "bundle.js was changed: re-vendor it (VENDORED.md, Updating)");
  assert.match(NOTES, new RegExp(`^- Version: ${ESPTOOL_VERSION.replace(/\./g, "\\.")}$`, "m"));
  assert.match(readFileSync(path.join(ESPTOOL_VENDOR_DIR, "LICENSE"), "utf8"), /Apache License\s+Version 2\.0/);
});

test("the bundle loads nothing at run time: no eval, no fetch, no dynamic import", () => {
  const source = readFileSync(BUNDLE, "utf8");
  assert.doesNotMatch(source, /\beval\(|new Function\(|\bfetch\(|\bimport\(|XMLHttpRequest|WebSocket/);
});

test("the bundle still has every export and method flasher-tool.ts relies on", () => {
  for (const name of ["ESPLoader", "Transport", "UnexpectedChipIdError", "UnexpectedChipMagicError"]) {
    assert.equal(typeof esptool[name], "function", name);
  }
  for (const method of ["main", "detectFlashSize", "eraseFlash", "flashMd5sum", "readFlash", "writeFlash"]) {
    assert.equal(typeof esptool.ESPLoader.prototype[method], "function", `ESPLoader.${method}`);
  }
  for (const method of ["connect", "disconnect", "setDeviceLostCallback", "setDTR", "setRTS", "trace", "updateDevice"]) {
    assert.equal(typeof esptool.Transport.prototype[method], "function", `Transport.${method}`);
  }
  // Fields flasher-tool.ts reads or sets on a loader.
  const silent = { clean() {}, write() {}, writeLine() {} };
  const transport = new esptool.Transport(createFakeSerialPort(), false);
  const loader = new esptool.ESPLoader({ baudrate: 460800, romBaudrate: 115200, terminal: silent, transport });
  assert.equal(loader.IS_STUB, false, "IS_STUB starts false");
  assert.equal(loader.baudrate, 460800);
  assert.equal(loader.romBaudrate, 115200);
  assert.equal(loader.FLASH_READ_TIMEOUT, 100000, "the 100 s default flasher-tool.ts shortens");
  assert.equal(loader.transport, transport);
  assert.ok(new esptool.UnexpectedChipIdError(5) instanceof Error);
});

test("the build ships the bundle at the path the page loads, behind hashed module paths and an unchanged CSP", () => {
  const outDir = path.join(tempDir, "dist");
  const first = buildPage(outDir);
  const second = buildPage(outDir);
  assert.match(first.appDir, /^app-[0-9a-f]{12}$/);
  assert.equal(second.appDir, first.appDir, "same sources, same path");

  const browserSource = readFileSync(path.join(path.dirname(ESPTOOL_VENDOR_DIR), "../src/flasher-browser.ts"), "utf8");
  const bundlePath = /ESPTOOL_BUNDLE_PATH = "([^"]+)"/.exec(browserSource)?.[1];
  assert.equal(bundlePath, `vendor/esptool-js-${ESPTOOL_VERSION}/bundle.js`);
  assert.equal(sha256(readFileSync(path.join(outDir, bundlePath))), sha256(readFileSync(BUNDLE)));
  assert.ok(existsSync(path.join(outDir, `vendor/esptool-js-${ESPTOOL_VERSION}/LICENSE`)));

  const html = readFileSync(path.join(outDir, "index.html"), "utf8");
  const script = /<script type="module" src="\.\/([^"]+)"><\/script>/.exec(html)?.[1];
  assert.equal(script, `${first.appDir}/web/setup/src/main.js`);
  assert.ok(existsSync(path.join(outDir, script)));
  assert.ok(!existsSync(path.join(outDir, "app")), "no unhashed copy left behind");
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  assert.match(csp, /script-src 'self';/);
  assert.doesNotMatch(csp, /unsafe|wasm|blob:|data:/);
});

// --- The loader on the real bundle --------------------------------------------------------

function slip(packet) {
  const out = [0xc0];
  for (const byte of packet) {
    if (byte === 0xc0) out.push(0xdb, 0xdc);
    else if (byte === 0xdb) out.push(0xdb, 0xdd);
    else out.push(byte);
  }
  out.push(0xc0);
  return new Uint8Array(out);
}

// The real ESPLoader with the chip's side simulated at the command level:
// main() opens the port through the real Transport and skips the sync; flash
// commands act on a 4 MB array. Reads travel as SLIP packets over the port.
function simulatedChip(port, { corruptWrite = false, readExtra = 0, readMissing = 0, silentRead = false } = {}) {
  const flash = new Uint8Array(0x400000).fill(0xff);
  let pending = null;
  class SimulatedLoader extends esptool.ESPLoader {
    async main() {
      await this.transport.connect(this.romBaudrate);
      this.transport.readLoop();
      this.chip = { BOOTLOADER_FLASH_OFFSET: 0x1000, CHIP_NAME: "ESP32" };
      this.IS_STUB = true;
      return "ESP32";
    }
    async detectFlashSize() {
      return "4MB";
    }
    async command(op, data = new Uint8Array(0)) {
      const u32 = (at) => new DataView(data.buffer, data.byteOffset, data.byteLength).getUint32(at, true);
      let body = new Uint8Array([0, 0]);
      if (op === 0x10) pending = { chunks: [], offset: u32(12) };
      if (op === 0x11) pending.chunks.push(data.slice(16));
      if (op === 0x12) {
        const image = inflateSync(Buffer.concat(pending.chunks));
        if (corruptWrite) image[0] ^= 0x01;
        flash.set(image, pending.offset);
      }
      if (op === 0x13) {
        const digest = createHash("md5").update(flash.subarray(u32(0), u32(0) + u32(4))).digest();
        body = new Uint8Array([...digest, 0, 0]);
      }
      if (op === 0xd0) flash.fill(0xff);
      if (op === 0xd2 && !silentRead) {
        const data = flash.slice(u32(0), u32(0) + u32(4) - readMissing);
        setTimeout(() => {
          for (let at = 0; at < data.length; at += 0x1000) {
            const last = at + 0x1000 >= data.length;
            port.push(slip(last ? new Uint8Array([...data.subarray(at, at + 0x1000), ...new Uint8Array(readExtra)]) : data.subarray(at, at + 0x1000)));
          }
          // The real stub ends a read with a 16-byte MD5 frame (seen on a board).
          port.push(slip(new Uint8Array(createHash("md5").update(data).digest())));
        }, 5);
      }
      return [0, body];
    }
  }
  return { flash, module: { ...esptool, ESPLoader: SimulatedLoader } };
}

function quietConsole() {
  const calls = [];
  const saved = {};
  for (const name of ["debug", "error", "info", "log", "warn"]) {
    saved[name] = console[name];
    console[name] = () => calls.push(name);
  }
  return () => {
    Object.assign(console, saved);
    return calls;
  };
}

const SETTINGS = { flashFreq: "40m", flashMode: "dio", flashSize: "4MB" };

// Image magic and a dio / 40m / 4MB header, as the release must carry. The rest of the
// header is fixed: with random bytes esptool-js warned about odd segments in 1 of 100 runs.
function bootloaderImage(length) {
  const data = new Uint8Array(randomBytes(length));
  data.fill(0, 0, 32);
  data[1] = 1;
  // One segment in RAM (0x3fff0030) that says it is longer than the file: not a valid image, so esptool leaves it alone.
  new DataView(data.buffer).setUint32(24, 0x3fff0030, true);
  new DataView(data.buffer).setUint32(28, 0x8000, true);
  data[0] = 0xe9;
  data[2] = 2;
  data[3] = 0x20;
  return data;
}

test("real bundle: the port opens at 115200, reads are exact, writes land byte for byte outside storage, and the port is released", async () => {
  const port = createFakeSerialPort();
  const chip = simulatedChip(port);
  const storage = new Uint8Array(randomBytes(0x5000));
  chip.flash.set(storage, 0x9000);
  const restore = quietConsole();
  const loader = await flasher.createEsptoolLoader(chip.module, { releaseTimeoutMs: 2000 })(port);
  assert.deepEqual(port.log, ["open 115200"]);

  assert.deepEqual(await loader.readFlash(0x9000, 0x5000), storage);

  const parts = [
    { data: bootloaderImage(0x4ff1), offset: 0x1000 },
    { data: new Uint8Array(randomBytes(0xc00)), offset: 0x8000 },
    { data: new Uint8Array(0x2000).fill(0x55), offset: 0xe000 },
    { data: new Uint8Array(randomBytes(0x23457)), offset: 0x10000 },
  ];
  const progress = [];
  await loader.writeFlash(parts, SETTINGS, (written) => progress.push(written));
  for (const part of parts) {
    assert.deepEqual(chip.flash.subarray(part.offset, part.offset + part.data.length), part.data);
  }
  // esptool pads each part to 4 bytes with 0xFF; nothing else changes.
  assert.ok(chip.flash.subarray(0x1000 + 0x4ff1, 0x8000).every((byte) => byte === 0xff));
  assert.deepEqual(chip.flash.subarray(0x9000, 0xe000), storage, "storage untouched");
  assert.equal(progress.at(-1), parts.reduce((sum, part) => sum + part.data.length, 0));

  await loader.resetAndClose();
  assert.equal(port.isOpen, false);
  // IO0 high (DTR false), EN low (RTS true), EN released; esptool-js repeats DTR after each RTS change.
  assert.deepEqual(port.log.filter((line) => line.startsWith("signals")).slice(-5), [
    'signals {"dataTerminalReady":false}',
    'signals {"requestToSend":true}',
    'signals {"dataTerminalReady":false}',
    'signals {"requestToSend":false}',
    'signals {"dataTerminalReady":false}',
  ]);
  assert.equal(port.log.at(-1), "close");
  assert.deepEqual(restore(), [], "nothing logged");
});

test("real bundle: a short read and an over-long read both fail", async () => {
  for (const options of [{ readMissing: 0x1000 }, { readExtra: 4 }]) {
    const port = createFakeSerialPort();
    const chip = simulatedChip(port, options);
    const loader = await flasher.createEsptoolLoader(chip.module, { readTimeoutMs: 300, releaseTimeoutMs: 2000 })(port);
    await assert.rejects(loader.readFlash(0x9000, 0x5000), (error) => error.code === "read_failed" && !/serial|memory/i.test(error.message));
    await loader.resetAndClose();
    assert.equal(port.isOpen, false, JSON.stringify(options));
  }
});

test("real bundle: a write the chip stores wrongly fails its MD5 check", async () => {
  const port = createFakeSerialPort();
  const chip = simulatedChip(port, { corruptWrite: true });
  const loader = await flasher.createEsptoolLoader(chip.module, { releaseTimeoutMs: 2000 })(port);
  await assert.rejects(
    loader.writeFlash([{ data: new Uint8Array(randomBytes(0x3000)), offset: 0x10000 }], SETTINGS, () => undefined),
    (error) => error.code === "write_failed" && !/md5/i.test(error.message),
  );
  await loader.resetAndClose();
  assert.equal(port.isOpen, false);
});

test("real bundle: a pulled cable fails a read at once, not after esptool's packet timeout", async () => {
  const port = createFakeSerialPort();
  const chip = simulatedChip(port, { silentRead: true });
  const loader = await flasher.createEsptoolLoader(chip.module, { releaseTimeoutMs: 2000 })(port);
  const started = Date.now();
  setTimeout(() => port.unplug(), 30);
  await assert.rejects(loader.readFlash(0x9000, 0x5000), (error) => error.code === "disconnected");
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  await loader.resetAndClose();
  assert.equal(port.isOpen, false);
});
