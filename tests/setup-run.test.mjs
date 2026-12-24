import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { buildManifest } from "../tools/firmware-release/make-web-release.mjs";
import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The runner (lib/setup/run.ts) wiring the machine to the USB adapter and the
// fake board: the S5 page flow from Connect to "firmware installed", every
// failure in design 5.4 that S5 covers, plus the page's pure helpers.

let usb;
let run;
let fake;
let browser;
let release;
let copy;
let cleanup = async () => undefined;

before(async () => {
  const modules = await loadWebSetupModules();
  ({ usb, run, fake, browser, release, copy } = modules);
  cleanup = modules.cleanup;
});

after(async () => {
  await cleanup();
});

const FAST = { answerTimeoutMs: 60, infoWindowMs: 400, listenMs: 80, probeAskAfterMs: 15, resetPulseMs: 1, scanTimeoutMs: 60 };

async function runnerFor(scenario) {
  const board = await fake.createFakeBoard({ scenario, speed: 0 });
  const device = usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: FAST,
  });
  const handles = [];
  const runner = run.createSetupRunner({
    browserSupported: true,
    device,
    faultOf: usb.usbFaultOf,
    release: board.release,
    setTimer(fn, ms) {
      const handle = setTimeout(fn, ms);
      handle.unref?.();
      handles.push(handle);
      return handle;
    },
  });
  const seen = [];
  runner.subscribe((snapshot) => {
    if (seen.at(-1) !== snapshot.state.name) seen.push(snapshot.state.name);
  });
  return { board, runner, seen };
}

function until(runner, predicate, ms = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      reject(new Error(`timed out in ${runner.snapshot().state.name} (${runner.snapshot().state.failure?.code ?? ""})`));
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

test("a bare board: connect, check, install with erase, firmware installed", async () => {
  const { board, runner, seen } = await runnerFor("fresh");
  runner.start();
  const planned = await until(runner, inState("plan_ready"));
  assert.equal(planned.state.ctx.plan.erasePreTicked, true);
  runner.accept({ erase: true });
  const done = await until(runner, inState("signing_in"));
  assert.deepEqual(seen, ["choose_path", "connecting", "probing", "plan_ready", "flashing", "reading_board", "signing_in"]);
  assert.equal(done.state.ctx.flashed, true);
  assert.equal(done.state.ctx.flashProgress, 1);
  assert.equal(done.state.ctx.info.firmware_version, "2.2.1");
  assert.equal(done.state.ctx.hardwareUid, "AK_FAKE0123456789ABCDEF01");
  assert.equal(board.world.erased, 1);
  runner.dispose();
});

test("a board already on this version writes nothing", async () => {
  const { board, runner, seen } = await runnerFor("same");
  runner.start();
  const planned = await until(runner, inState("plan_ready"));
  assert.equal(planned.state.ctx.plan.kind, "none");
  runner.accept({ erase: false });
  const done = await until(runner, inState("signing_in"));
  assert.equal(done.state.ctx.flashed, false);
  assert.ok(!seen.includes("flashing"));
  assert.equal(board.world.writes, 0);
  runner.dispose();
});

test("a newer board goes on without a write; the older release needs Start fresh", async () => {
  const { board, runner, seen } = await runnerFor("newer");
  runner.start();
  await until(runner, inState("plan_ready"));
  runner.accept({ erase: false });
  const on = await until(runner, inState("signing_in"));
  assert.equal(on.state.ctx.flashed, false);
  assert.ok(!seen.includes("flashing"));
  assert.equal(board.world.writes, 0);
  assert.equal(board.world.erased, 0);
  runner.dispose();

  const again = await runnerFor("newer");
  again.runner.start();
  await until(again.runner, inState("plan_ready"));
  again.runner.accept({ erase: true });
  await until(again.runner, inState("signing_in"));
  assert.equal(again.board.world.erased, 1);
  again.runner.dispose();
});

test("unidentified data is never erased unless the user chooses to", async () => {
  for (const scenario of ["unknown_data", "other_layout"]) {
    const { board, runner } = await runnerFor(scenario);
    runner.start();
    const planned = await until(runner, inState("plan_ready"));
    const { plan } = planned.state.ctx;
    assert.equal(plan.erasePreTicked, false, scenario);
    assert.equal(plan.askKeepOrErase, true, scenario);
    assert.equal(plan.eraseRequired, scenario === "other_layout");
    if (scenario === "other_layout") {
      runner.accept({ erase: false });
      assert.equal(runner.snapshot().state.ctx.choiceError, "erase_required");
      assert.equal(board.world.writes, 0);
    } else {
      runner.accept({ erase: false });
      await until(runner, inState("signing_in"));
      assert.equal(board.world.erased, 0);
    }
    runner.dispose();
  }
});

test("each S5 failure ends with a named reason and a working way out", async () => {
  const cases = [
    { code: "no_port", scenario: "no_port", retryTo: "connecting" },
    { code: "serial_blocked", scenario: "blocked", retryTo: "connecting" },
    { code: "port_busy", scenario: "port_busy", retryTo: "connecting" },
    { code: "probe_incomplete", fault: "no_bootloader", scenario: "no_bootloader", retryTo: "probing" },
    { code: "probe_incomplete", fault: "read_failed", scenario: "read_fails", retryTo: "probing" },
    { code: "disconnected", scenario: "unplug_probe", retryTo: "connecting" },
    { accept: true, code: "flash_failed", fault: "write_failed", scenario: "write_fails", retryTo: "probing" },
    { accept: true, code: "disconnected", scenario: "unplug_flash", retryTo: "connecting" },
  ];
  for (const item of cases) {
    const { runner } = await runnerFor(item.scenario);
    runner.start();
    if (item.accept) {
      await until(runner, inState("plan_ready"));
      runner.accept({ erase: true });
    }
    const failed = await until(runner, inState("failed"));
    assert.equal(failed.state.failure.code, item.code, item.scenario);
    assert.equal(failed.state.failure.retryTo, item.retryTo, item.scenario);
    if (item.fault) assert.equal(failed.fault, item.fault, item.scenario);
    const message = copy.failureMessage(failed.state.failure.code, failed.fault, failed.state.failure.message);
    assert.notEqual(message.title, "Something went wrong", item.scenario);
    // A cable pulled while reading the board says nothing about writing.
    if (item.code === "disconnected") assert.equal(/writing/.test(message.body), item.accept === true, item.scenario);
    // The fault happens once: Try again gets through (the user fixed it).
    const seen = [];
    const stop = runner.subscribe((snapshot) => seen.push(snapshot.state.name));
    runner.retry();
    if (item.accept) {
      // A failed or cut-off write: Try again writes again with the same
      // choice, without asking for it a second time.
      await until(runner, inState("signing_in"));
      stop?.();
      assert.equal(seen.includes("plan_ready"), false, item.scenario);
      assert.ok(seen.includes("flashing"), item.scenario);
    } else {
      await until(runner, inState("plan_ready"));
    }
    stop?.();
    runner.dispose();
  }
});

test("a board that never answers after installing fails without waiting for the full timer", async () => {
  const { runner } = await runnerFor("no_info");
  runner.start();
  await until(runner, inState("plan_ready"));
  runner.accept({ erase: true });
  const failed = await until(runner, inState("failed"));
  assert.equal(failed.state.failure.code, "no_info");
  assert.equal(failed.state.failure.retryTo, "reading_board");
  assert.match(copy.failureMessage("no_info", failed.fault, null).body, /Unplug the USB cable/);
  runner.dispose();
});

test("an unreliable link and damaged identity storage get their own messages", async () => {
  {
    const { runner } = await runnerFor("unreliable");
    runner.start();
    await until(runner, inState("plan_ready"));
    runner.accept({ erase: false });
    const failed = await until(runner, inState("failed"));
    assert.equal(failed.state.failure.code, "no_info");
    assert.equal(failed.fault, "unreliable_link");
    assert.equal(copy.failureMessage("no_info", failed.fault, null).title, "The connection is unreliable");
    runner.dispose();
  }
  {
    const { runner } = await runnerFor("damaged_identity");
    runner.start();
    await until(runner, inState("plan_ready"));
    runner.accept({ erase: false });
    const failed = await until(runner, inState("failed"));
    assert.equal(failed.state.failure.code, "identity_damaged");
    runner.dispose();
  }
});

test("Start over during the check drops that check's late result", async () => {
  const { runner } = await runnerFor("update");
  runner.start();
  await until(runner, inState("probing"));
  runner.cancel();
  assert.equal(runner.snapshot().state.name, "choose_path");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(runner.snapshot().state.name, "choose_path");
  runner.dispose();
});

test("an unsupported browser goes straight to its message", async () => {
  const board = await fake.createFakeBoard({ scenario: "fresh", speed: 0 });
  const device = usb.createUsbSetup({ fetchPart: board.fetchPart, openLoader: board.openLoader, release: board.release, requestPort: board.requestPort });
  const runner = run.createSetupRunner({ browserSupported: false, device, release: board.release });
  runner.start();
  assert.equal(runner.snapshot().state.name, "unsupported_browser");
  runner.dispose();
});

test("browser check: computers with Web Serial pass; iPhone, Safari and old Firefox get a message", () => {
  const chrome = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
  assert.equal(browser.checkBrowser({ hasSerial: true, isSecureContext: true, userAgent: chrome }), "ok");
  assert.equal(browser.checkBrowser({ hasSerial: true, isSecureContext: false, userAgent: chrome }), "insecure");
  assert.equal(
    browser.checkBrowser({ hasSerial: false, isSecureContext: true, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1" }),
    "ios",
  );
  assert.equal(
    browser.checkBrowser({ hasSerial: false, isSecureContext: true, maxTouchPoints: 5, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15" }),
    "ios",
  );
  assert.equal(
    browser.checkBrowser({ hasSerial: false, isSecureContext: true, maxTouchPoints: 0, userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15" }),
    "no_serial",
  );
  assert.equal(browser.checkBrowser({ hasSerial: false, isSecureContext: true, userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0" }), "firefox_old");
  assert.equal(browser.checkBrowser({ hasSerial: true, isSecureContext: true, userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0" }), "ok");
  assert.equal(browser.checkBrowser({ hasSerial: true, isSecureContext: true, userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/131.0 Mobile Safari/537.36" }), "ok_android");
  for (const verdict of ["ios", "no_serial", "firefox_old", "insecure"]) {
    assert.ok(copy.UNSUPPORTED[verdict].body.length > 0);
  }
  assert.match(copy.UNSUPPORTED.ios.body, /on a computer/);
  assert.match(copy.UNSUPPORTED.no_serial.body, /Chrome or Edge/);
});

test("the release loader reads the manifest make-web-release writes and checks partitions.bin", async () => {
  const table = new Uint8Array(0xc00).fill(0xff);
  table.set([0xaa, 0x50, 1, 2]);
  const sha = async (bytes) => {
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Buffer.from(digest).toString("hex");
  };
  const manifest = buildManifest({
    parts: [
      { file: "bootloader.bin", name: "bootloader", offset: 0x1000, sha256: "a".repeat(64), size: 100 },
      { file: "partitions.bin", name: "partitions", offset: 0x8000, sha256: await sha(table), size: table.length },
      { file: "boot_app0.bin", name: "boot_app0", offset: 0xe000, sha256: "b".repeat(64), size: 0x2000 },
      { file: "firmware.bin", name: "firmware", offset: 0x10000, sha256: "c".repeat(64), size: 1000 },
    ],
    version: "1.1.0",
  });
  const files = {
    "/firmware/1.1.0/manifest.json": manifest,
    "/firmware/1.1.0/partitions.bin": table,
    "/firmware/latest.json": { firmware_version: "1.1.0" },
  };
  const source = {
    base: "/firmware/",
    async fetchBytes(url) {
      return files[url];
    },
    async fetchJson(url) {
      return JSON.parse(JSON.stringify(files[url]));
    },
    sha256Hex: sha,
  };
  const loaded = await release.loadRelease(source);
  assert.equal(loaded.release.version, "1.1.0");
  assert.equal(loaded.release.flashMode, "dio");
  assert.equal(loaded.release.parts.find((part) => part.name === "firmware").offset, 0x10000);
  assert.deepEqual(loaded.release.partitionTable, table);

  files["/firmware/1.1.0/partitions.bin"] = table.slice(0, 100);
  await assert.rejects(release.loadRelease(source), /partitions.bin does not match/);
  assert.throws(() => release.parseManifest({ schema_version: 2 }), /Unknown manifest format/);
});

// --- Review fixes (S5 review) ---------------------------------------------------------------

const REAL_TIMING = { answerTimeoutMs: 200, infoWindowMs: 1500, listenMs: 300, probeAskAfterMs: 50, resetPulseMs: 1, scanTimeoutMs: 60 };

async function realtimeRunner(scenario, speed = 1) {
  const board = await fake.createFakeBoard({ scenario, speed });
  const device = usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: REAL_TIMING,
  });
  const runner = run.createSetupRunner({ browserSupported: true, device, faultOf: usb.usbFaultOf, release: board.release });
  return { board, runner };
}

const settled = (snapshot) => snapshot.state.name === "plan_ready" || snapshot.state.name === "failed";

for (const [label, delay] of [
  ["while the bootloader holds the port", 450],
  ["while listening for the board", 100],
]) {
  test(`Start over ${label}, then Connect at once: the new check succeeds`, async () => {
    const { runner } = await realtimeRunner("update");
    runner.start();
    await until(runner, inState("probing"));
    await new Promise((resolve) => setTimeout(resolve, delay));
    runner.cancel();
    runner.start();
    const end = await until(runner, settled, 8000);
    assert.equal(end.state.name, "plan_ready", `${end.state.failure?.code} ${end.fault}`);
    assert.equal(end.state.ctx.plan.kind, "update");
    // The old work drained and left the port to the new check.
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(runner.snapshot().state.name, "plan_ready");
    runner.dispose();
  });
}

test("a stray Try again or Connect while writing does not freeze the progress", async () => {
  for (const stray of ["retry", "start"]) {
    const { board, runner } = await realtimeRunner("fresh", 0.3);
    runner.start();
    await until(runner, inState("plan_ready"));
    runner.accept({ erase: true });
    await new Promise((resolve) => setTimeout(resolve, 300));
    runner[stray]();
    const end = await until(runner, inState("signing_in"), 8000);
    assert.equal(end.state.ctx.flashProgress, 1, stray);
    assert.equal(board.world.firmwareVersion, "2.2.1", stray);
    runner.dispose();
  }
});

test("after a failed write on an AddOne board, the retry still knows it is an AddOne board", async () => {
  const { runner } = await runnerFor("write_fails_update");
  runner.start();
  const first = await until(runner, inState("plan_ready"));
  assert.equal(first.state.ctx.plan.kind, "update");
  runner.accept({ erase: false });
  await until(runner, inState("failed"));
  runner.retry();
  // Still an update (no erase asked): Try again writes again straight away.
  const again = await until(runner, inState("flashing"));
  assert.equal(again.state.ctx.plan.askKeepOrErase, false);
  assert.equal(again.state.ctx.plan.erasePreTicked, false);
  assert.equal(again.state.ctx.plan.kind, "update");
  await until(runner, inState("signing_in"), 8000);
  runner.dispose();
});

test("Try again never erases or writes another board than the one the choice was made for", async () => {
  for (const scenario of ["write_fails", "write_fails_update", "unplug_flash"]) {
    const { board, runner } = await runnerFor(scenario);
    runner.start();
    await until(runner, inState("plan_ready"));
    runner.accept({ erase: true });
    await until(runner, inState("failed"));
    const erased = board.world.erased;
    board.world.chipId = "02:00:00:ad:d0:02";
    runner.retry();
    const asked = await until(runner, inState("plan_ready"), 8000);
    assert.equal(asked.state.ctx.writeChoice, null, scenario);
    assert.equal(board.world.erased, erased, scenario);
    runner.dispose();
  }
});

test("another board on the port since the choice: nothing is written, the page asks to connect again", async () => {
  const { board, runner } = await runnerFor("fresh");
  runner.start();
  await until(runner, inState("plan_ready"));
  board.world.chipId = "02:00:00:ad:d0:02";
  const erased = board.world.erased;
  runner.accept({ erase: true });
  const failed = await until(runner, inState("failed"));
  assert.equal(failed.state.failure.code, "disconnected");
  assert.equal(board.world.erased, erased);
  assert.equal(board.world.firmwareVersion, null);
  runner.dispose();
});

test("dispose removes the runner's board-event listener", async () => {
  const listeners = new Set();
  const device = {
    connect: async () => undefined,
    flasher: { flash: async () => undefined, probe: async () => ({ bootLines: [], partitionTable: null, storage: null }) },
    link: {
      cancel: async () => undefined,
      close: async () => undefined,
      kind: "demo",
      onEvent(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      open: async () => ({}),
      provision: async () => ({ accepted: false, next_step: "retry" }),
      scanNetworks: async () => [],
    },
  };
  const runner = run.createSetupRunner({ browserSupported: true, device, release: null });
  assert.equal(listeners.size, 1);
  runner.dispose();
  assert.equal(listeners.size, 0);
});
