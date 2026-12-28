import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath } from "node:url";

import { buildPage } from "../web/setup/build.mjs";
import { readSetupConfig } from "../web/setup/config.mjs";
import { loadSetupModules } from "./setup-test-loader.mjs";
import { loadWebSetupModules } from "./setup-web-loader.mjs";

// Setup without an account: the entry rules (lib/setup/local.ts), the machine,
// and the whole way over the USB adapter to the practice board.

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NOW_MS = 1_797_897_600_000;
const FAST = { answerTimeoutMs: 60, infoWindowMs: 400, listenMs: 80, probeAskAfterMs: 15, resetPulseMs: 1, scanTimeoutMs: 60 };
const ENTRY = { dayReset: "03:00", habit: { mode: "goal", name: "  Read   a page ", weeklyTarget: 4 }, timezone: "Europe/Paris", type: "LOCAL_ENTERED" };

let local;
let web;
const cleanups = [];

before(async () => {
  const modules = await loadSetupModules();
  local = modules.local;
  web = await loadWebSetupModules();
  cleanups.push(modules.cleanup, web.cleanup);
});

after(async () => {
  for (const cleanup of cleanups) await cleanup();
});

// setup_provision and setup_scan need a cloud on the fake board; without an
// account nobody may ask it anything.
const NO_CLOUD = { redeem: () => assert.fail("a board without an account asked the server") };

async function runnerFor(scenario, saveMs, accounts = false) {
  const board = await web.fake.createFakeBoard({ cloud: NO_CLOUD, saveMs, scenario, speed: 0 });
  const device = web.usb.createUsbSetup({
    fetchPart: board.fetchPart,
    openLoader: board.openLoader,
    release: board.release,
    requestPort: board.requestPort,
    timing: FAST,
  });
  const runner = web.run.createSetupRunner({
    accounts,
    browserSupported: true,
    device,
    faultOf: web.usb.usbFaultOf,
    now: () => NOW_MS,
    release: board.release,
    setTimer: (fn, ms) => setTimeout(fn, ms).unref(),
  });
  return { board, runner };
}

function until(runner, name) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`stuck in ${runner.snapshot().state.name}, wanted ${name}`)), 4000);
    let stop = () => undefined;
    stop = runner.subscribe((snapshot) => {
      if (snapshot.state.name !== name) return;
      clearTimeout(timer);
      queueMicrotask(() => stop());
      resolve(snapshot.state);
    });
  });
}

// Save the habit, then leave the Wi-Fi out.
async function saveAndSkip(runner) {
  runner.send(ENTRY);
  await until(runner, "home_wifi");
  runner.send({ type: "SKIP_HOME_WIFI" });
  return until(runner, "done");
}

async function toWifi(scenario) {
  const made = await toForm(scenario);
  made.runner.send(ENTRY);
  await until(made.runner, "home_wifi");
  return made;
}

const WIFI = { password: "practice-only", ssid: "Home Wi-Fi", type: "WIFI_ENTERED" };

async function toForm(scenario, saveMs) {
  const made = await runnerFor(scenario, saveMs);
  made.runner.start();
  await until(made.runner, "plan_ready");
  made.runner.accept({ erase: false });
  await until(made.runner, "local_setup");
  return made;
}

test("the page sends exactly the fields the firmware reads", async () => {
  const source = await readFile(path.join(REPO_ROOT, "firmware/src/local_setup.cpp"), "utf8");
  const names = [...source.match(/kFieldNames\[kFieldCount\] = \{([^}]+)\}/)[1].matchAll(/"([a-z_]+)"/g)].map((match) => match[1]);
  const goal = local.localCommand({ dayReset: "03:00", habit: { name: "Read", weeklyTarget: 4 }, timezone: "UTC" }, 1, true);
  assert.deepEqual(Object.keys(goal).sort(), [...names].sort());
  const simple = local.localCommand({ dayReset: "03:00", habit: { name: "Read", weeklyTarget: null }, timezone: "UTC" }, 1);
  assert.equal("weekly_target" in simple, false);
  assert.equal("confirm_date" in simple, false);
});

test("an entry the board would refuse is caught on the form", () => {
  const good = { dayReset: "00:00", habit: { mode: "simple", name: "Run" }, timezone: "UTC" };
  assert.equal(local.checkLocalEntry(good).ok, true);
  const cases = [
    [{ dayReset: "" }, "day_reset", "day_reset"],
    [{ dayReset: "24:00" }, "day_reset", "day_reset"],
    [{ timezone: null }, "timezone_missing", null],
    [{ habit: { mode: "simple", name: " " } }, "name_missing", "name"],
    // 40 characters pass the habit rule, but take 120 bytes on the board.
    [{ habit: { mode: "simple", name: "読".repeat(40) } }, "name_too_long_for_board", "name"],
    [{ habit: { mode: "goal", name: "Run", weeklyTarget: 8 } }, "weekly_target", "weekly_target"],
  ];
  for (const [change, error, field] of cases) {
    assert.deepEqual(local.checkLocalEntry({ ...good, ...change }), { error, field, ok: false });
    assert.ok(local.localEntryMessage(error).length > 0);
  }
});

test("a new board: habit, save, no Wi-Fi, done, with no sign-in", async () => {
  const { board, runner } = await toForm("no_account");
  assert.equal(runner.snapshot().state.ctx.local, null);
  runner.send({ ...ENTRY, dayReset: "" });
  assert.equal(runner.snapshot().state.name, "local_setup");
  assert.equal(runner.snapshot().state.ctx.localError.field, "day_reset");
  const done = await saveAndSkip(runner);
  assert.deepEqual(done.ctx.localAck, { keepsTime: true });
  assert.equal(done.ctx.local.habit.name, "Read a page");
  assert.deepEqual(board.world.local, { day_reset: "03:00", habit_name: "Read a page", recipe: "weekly_goal", timezone: "Europe/Paris", weekly_target: 4 });
  assert.equal(board.world.localUtc, NOW_MS / 1000);
  assert.equal(board.world.provisions, 0);
});

test("a board already running offers what it runs, and can change it", async () => {
  const { board, runner } = await toForm("no_account_again");
  assert.deepEqual(runner.snapshot().state.ctx.local, { dayReset: "03:00", habit: { name: "Read", weeklyTarget: 4 }, timezone: "Europe/Paris" });
  runner.send({ ...ENTRY, habit: { mode: "simple", name: "Walk" } });
  await until(runner, "home_wifi");
  assert.equal(board.world.local.recipe, "simple");
  assert.equal(board.world.local.weekly_target, null);
});

test("a board that is slow to save is not asked twice", async () => {
  const { board, runner } = await toForm("no_account", FAST.answerTimeoutMs * 3);
  await saveAndSkip(runner);
  assert.equal(board.world.commandsReceived.filter((cmd) => cmd === "setup_local").length, 1);
});

test("a refusal returns to the form with what was typed; saving again works", async () => {
  const { runner } = await toForm("no_account_storage_failed");
  runner.send(ENTRY);
  await until(runner, "sending_local");
  const back = await until(runner, "local_setup");
  assert.equal(back.ctx.localError.code, "storage_failed");
  assert.equal(back.ctx.local.habit.name, "Read a page");
  assert.match(web.copy.localErrorMessage("storage_failed"), /Save again/);
  const done = await saveAndSkip(runner);
  assert.equal(done.ctx.localError, null);
});

test("a date that would lose days is asked about; saving again says it is right", async () => {
  const { board, runner } = await toForm("no_account_date_check");
  runner.send(ENTRY);
  await until(runner, "sending_local");
  const back = await until(runner, "local_setup");
  assert.equal(back.ctx.localError.code, "date_check");
  assert.match(web.copy.localErrorMessage("date_check"), /save again/);
  await saveAndSkip(runner);
  assert.equal(board.world.local.habit_name, "Read a page");
});

test("a board with no clock chip says so", async () => {
  const { runner } = await toForm("no_account_no_clock");
  assert.deepEqual((await saveAndSkip(runner)).ctx.localAck, { keepsTime: false });
});

test("the home Wi-Fi: join, then the board's address and key", async () => {
  const { board, runner } = await toWifi("no_account");
  runner.send(WIFI);
  const { ctx } = await until(runner, "done");
  assert.deepEqual(ctx.home, { address: "192.168.1.23", key: "5d0a97c1e4b86f23a1d47be09c35f682", name: "addone-4f2a.local", network: "Home Wi-Fi" });
  assert.equal(board.world.provisions, 1);
  assert.equal(JSON.stringify(runner.snapshot()).includes(WIFI.password), false);
  // Another one from the last screen; leaving it keeps the first.
  runner.send({ type: "CHANGE_HOME_WIFI" });
  await until(runner, "home_wifi");
  runner.send({ type: "SKIP_HOME_WIFI" });
  assert.equal(runner.snapshot().state.ctx.home.network, "Home Wi-Fi");
});

test("a refused home Wi-Fi password returns to the list with the reason, and the next try counts", async () => {
  const { runner } = await toWifi("no_account_wrong_password");
  await new Promise((resolve) => {
    const stop = runner.subscribe(({ state }) => state.ctx.scan === "ready" && resolve(queueMicrotask(() => stop())));
  });
  runner.send(WIFI);
  await until(runner, "joining_home");
  const back = await until(runner, "home_wifi");
  assert.equal(back.ctx.homeError, "password");
  assert.ok(back.ctx.networks.length > 0);
  // Before the board's last word on the first try has been read.
  runner.send(WIFI);
  assert.equal((await until(runner, "done")).ctx.home.network, "Home Wi-Fi");
});

test("the cable out on the Wi-Fi step still ends on a board that is ready", async () => {
  const { board, runner } = await toWifi("no_account");
  board.unplug();
  const done = await until(runner, "done");
  assert.equal(done.ctx.linkLost, true);
  runner.send({ type: "CHANGE_HOME_WIFI" });
  assert.equal(runner.snapshot().state.name, "done");
});

test("a board that already has a home Wi-Fi is not asked again", async () => {
  const { board, runner } = await toForm("no_account");
  board.world.homeNetwork = "Home Wi-Fi";
  runner.send(ENTRY);
  assert.equal((await until(runner, "done")).ctx.home.address, "192.168.1.23");
  assert.equal(board.world.scans, 0);
});

test("the page and the board use the same words for the home Wi-Fi", async () => {
  const header = await readFile(path.join(REPO_ROOT, "firmware/src/home_page.h"), "utf8");
  assert.ok(header.includes(`"${web.run.HOME_NETWORK_TOKEN}"`));
  for (const code of ["password", "not_found", "no_answer"]) assert.match(web.copy.homeErrorMessage(code, "Attic"), /Attic/);
});

test("the QR code for the phone", () => {
  const { qrSquares } = web.qr;
  // The longest link the board can give.
  assert.equal(qrSquares(`http://192.168.100.100/#k=${"0123456789abcdef".repeat(2)}`).length, 33);
  // Codes for texts of 1 to 106 bytes, all read back with zxing-cpp when
  // this sum was taken. After a change to qr.ts, read them back again.
  const sum = createHash("sha256");
  for (let length = 1; length <= 106; length += 1) {
    const text = "http://192.168.1.23/#k=".padEnd(130, "0123456789abcdef").slice(0, length);
    sum.update(qrSquares(text).map((row) => row.map(Number).join("")).join("\n"));
  }
  assert.equal(sum.digest("hex"), "03cd628cfdf2157e51fd96035a2df0042f9965053cacec78688f16f0d835088b");
  assert.equal(qrSquares("x".repeat(107)), null);
});

test("without an answer to the first question, sign-in is the way in and no account can still be chosen", async () => {
  const { runner } = await runnerFor("no_account", undefined, true);
  runner.start();
  await until(runner, "plan_ready");
  runner.accept({ erase: false });
  await until(runner, "signing_in");
  runner.send({ type: "USE_NO_ACCOUNT" });
  assert.equal(runner.snapshot().state.name, "local_setup");
  runner.send({ type: "USE_ACCOUNT" });
  assert.equal(runner.snapshot().state.name, "signing_in");
});

test("a board that runs without an account opens its form, also with accounts", async () => {
  const { runner } = await runnerFor("no_account_again", undefined, true);
  runner.start();
  await until(runner, "plan_ready");
  runner.accept({ erase: false });
  await until(runner, "local_setup");
});

test("older firmware and boards with an account go to sign-in", async () => {
  const { runner } = await runnerFor("old_firmware", undefined, true);
  runner.start();
  await until(runner, "plan_ready");
  runner.accept({ erase: false });
  await until(runner, "signing_in");
  runner.send({ type: "USE_NO_ACCOUNT" });
  assert.equal(runner.snapshot().state.name, "signing_in");
  assert.equal(local.canSetUpLocally({ firmware_version: "2.0.0", hardware_uid: "A", ready_for_tracking: true, standalone: false }), false);
});

test("a board in an account, without an account: left alone; started fresh, it runs on its own", async () => {
  const { board, runner } = await runnerFor("same", undefined, true);
  runner.send({ type: "USE_NO_ACCOUNT" });
  runner.start();
  await until(runner, "plan_ready");
  runner.accept({ erase: false });
  assert.equal((await until(runner, "failed")).failure.code, "board_in_account");
  assert.equal(board.world.writes, 0);
  runner.cancel();
  runner.send({ type: "USE_NO_ACCOUNT" });
  runner.start();
  await until(runner, "plan_ready");
  runner.accept({ confirmed: true, erase: true });
  await until(runner, "local_setup");
  assert.equal(board.world.erased, 1);
});

test("the cable out while saving is a disconnect, not a refusal", async () => {
  const { board, runner } = await toForm("no_account");
  board.unplug();
  assert.equal((await until(runner, "failed")).failure.retryTo, "connecting");
});

test("the step list names a sign-in unless the person or the page goes without", () => {
  const { stepBar, withoutAccount } = web.pageRules;
  const labels = (name, facts) => {
    const base = { flow: "onboarding", habit: null, usbUnavailable: false };
    return stepBar(name, { ...base, withoutAccount: withoutAccount(name, facts) }, { labels: null, step: "Connect" }).items.map((item) => item.label);
  };
  const short = ["Connect", "Check", "Install", "Habit", "Wi-Fi", "Done"];
  const signedOut = { hasSignIn: true, localDone: false, signedIn: false };
  assert.deepEqual(labels("choose_path", { ...signedOut, hasSignIn: false }), short);
  assert.ok(labels("choose_path", signedOut).includes("Sign in"));
  assert.deepEqual(labels("local_setup", signedOut), short);
  assert.deepEqual(labels("done", { ...signedOut, localDone: true }), short);
  assert.ok(labels("signing_in", signedOut).includes("Wi-Fi"));
  assert.ok(labels("connecting", { ...signedOut, signedIn: true }).includes("Sign in"));
});

test("a page built without sign-in may reach no other host", async () => {
  const outDir = await mkdtemp(path.join(os.tmpdir(), "addone-setup-none-"));
  try {
    assert.equal(buildPage(outDir, { config: readSetupConfig("none") }).origin, null);
    assert.doesNotMatch(await readFile(path.join(outDir, "index.html"), "utf8"), /data-practice/, "the real page is never marked as practice");
    assert.equal(await readFile(path.join(outDir, "config.json"), "utf8"), "{}\n");
    assert.match(await readFile(path.join(outDir, "index.html"), "utf8"), /connect-src 'self';/);
  } finally {
    await rm(outDir, { force: true, recursive: true });
  }
});
