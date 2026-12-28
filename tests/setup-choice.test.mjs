import assert from "node:assert/strict";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The first question of setup, before the cable: with the app or without an account.

let m;
before(async () => {
  m = await loadWebSetupModules();
});
after(() => m.cleanup());

const UID = "AK_0123456789ABCDEF01234567";
const NEW_BOARD = { firmware_version: "2.2.1", hardware_uid: UID, ready_for_tracking: false, standalone: false, state: "WifiProvisioning" };
const send = (state, ...events) => events.reduce((now, event) => m.machine.reduce(now, event).state, state);
const start = (signedIn = false) => m.machine.initialSetupState({ signedIn });
const reading = (way, signedIn, info) => {
  const base = start(signedIn);
  return m.machine.reduce({ ...base, ctx: { ...base.ctx, accountChecked: true, accounts: true, path: "usb", way }, name: "reading_board" }, { info, type: "INFO" });
};

test("with the app: sign in first, then back to connect; Back asks again", () => {
  const signingIn = send(start(), { type: "USE_ACCOUNT" });
  assert.equal(signingIn.name, "signing_in");
  assert.equal(signingIn.ctx.way, "account");
  const again = send(signingIn, { type: "CHOOSE_AGAIN" });
  assert.equal(again.name, "choose_path");
  assert.equal(again.ctx.way, null);
  const ready = send(signingIn, { type: "SIGNED_IN" }, { setup: null, type: "UNFINISHED" });
  assert.equal(ready.name, "choose_path");
  assert.equal(ready.ctx.way, "account");
  assert.equal(ready.ctx.signedIn, true);
});

test("signed in already: no second sign-in; signing out asks again", () => {
  const ready = send(start(true), { type: "USE_ACCOUNT" });
  assert.equal(ready.name, "choose_path");
  assert.equal(ready.ctx.way, "account");
  assert.equal(send(ready, { expired: false, type: "SIGNED_OUT" }).ctx.way, null);
});

test("without an account holds for a new board, also for somebody who is signed in", () => {
  assert.equal(send(start(), { type: "USE_NO_ACCOUNT" }).ctx.way, "local");
  for (const signedIn of [false, true]) {
    // A new board tests its button and clock first.
    const { effects, state } = m.machine.reduce(reading("local", signedIn, NEW_BOARD).state, { type: "TEST_ENDED" });
    assert.equal(state.name, "local_setup");
    assert.deepEqual(effects, []);
  }
});

test("with the app holds for a board that runs without an account", () => {
  const { state } = reading("account", true, { ...NEW_BOARD, ready_for_tracking: true, standalone: true, state: "Tracking" });
  assert.equal(state.name, "creating_session");
});

test("without an account, but the board is in one: it stops and leaves the board alone", () => {
  const { effects, state } = reading("local", true, { ...NEW_BOARD, ready_for_tracking: true, state: "Tracking" });
  assert.equal(state.name, "failed");
  assert.equal(state.failure.code, "board_in_account");
  assert.equal(state.failure.retryTo, null);
  assert.ok(effects.every((effect) => effect.type === "close"));
  assert.ok(m.copy.failureMessage("board_in_account", null, null).title);
});

test("the step list opens with the question, and only where there is a sign-in", () => {
  const { accountStep, stepBar, withoutAccount } = m.pageRules;
  const labels = (name, way, more = {}) => {
    const facts = { connected: false, hasSignIn: true, localDone: false, signedIn: false, usbUnavailable: false, way, ...more };
    const base = { account: accountStep(name, facts), flow: "onboarding", habit: null, signInStep: false, usbUnavailable: facts.usbUnavailable, withoutAccount: withoutAccount(name, facts) };
    return stepBar(name, base, { labels: null, step: "Connect" }).items.map((item) => item.label);
  };
  assert.deepEqual(labels("choose_path", null), ["Account", "Connect", "Check", "Install", "Wi-Fi", "Habit", "Done"]);
  assert.deepEqual(labels("signing_in", "account"), ["Account", "Connect", "Check", "Install", "Wi-Fi", "Habit", "Done"]);
  assert.deepEqual(labels("choose_path", "local"), ["Account", "Connect", "Check", "Install", "Habit", "Wi-Fi", "Done"]);
  assert.ok(!labels("choose_path", null, { hasSignIn: false }).includes("Account"));
});

test("every waiting state shows that something runs", () => {
  for (const name of ["probing", "reading_board", "creating_session", "waiting_for_board"]) assert.equal(m.pageRules.isWorking(name), true, name);
  for (const name of ["choose_path", "signing_in", "plan_ready", "local_setup", "failed", "done"]) assert.equal(m.pageRules.isWorking(name), false, name);
});

test("without an account, and the board said it is in one: not even an update; an erase still can be picked", () => {
  const base = start();
  const plan = { eraseRequired: false, kind: "update", parts: [], releaseVersion: "2.2.1" };
  const at = { ...base, ctx: { ...base.ctx, inAccount: true, path: "usb", plan, way: "local" }, name: "plan_ready" };
  const { effects, state } = m.machine.reduce(at, { erase: false, type: "PLAN_ACCEPTED" });
  assert.equal(state.failure?.code, "board_in_account");
  assert.ok(effects.every((effect) => effect.type === "close"));
  assert.equal(m.machine.reduce(at, { erase: true, type: "PLAN_ACCEPTED" }).state.name, "flashing");
});

test("software that can't run without an account is not called a board in an account", () => {
  const { state } = reading("local", true, { firmware_version: "1.0.0", hardware_uid: UID, ready_for_tracking: false });
  assert.equal(state.failure?.code, "needs_account");
  assert.match(m.copy.failureMessage("board_in_account", null, "updated").body, /new software/);
  assert.match(m.copy.failureMessage("board_in_account", null, null).body, /Nothing was changed/);
});

const OTHER_UID = "AK_FEDCBA9876543210FEDCBA98";
const RUNS_ALONE = { habit: { mode: "goal", name: "Read", weeklyTarget: 4 }, dayReset: "03:00", timezone: "Europe/Paris" };

test("another board plugged in after the first one was set up: nothing of the first one stays", () => {
  const base = start(false);
  const adding = { ...base, ctx: { ...base.ctx, accounts: true, hardwareUid: UID, home: { network: "Home" }, info: NEW_BOARD, local: RUNS_ALONE, localAck: {}, networks: [{ ssid: "Home" }], path: "usb", way: "account" }, name: "reading_board" };
  const other = send(adding, { info: { ...NEW_BOARD, hardware_uid: OTHER_UID }, type: "INFO" });
  assert.equal(other.ctx.hardwareUid, OTHER_UID);
  for (const key of ["home", "local", "localAck"]) assert.equal(other.ctx[key], null, key);
  assert.deepEqual(other.ctx.networks, []);
  assert.notEqual(send(other, { type: "CHOOSE_AGAIN" }).name, "done");
  // The same board again: Back still finds its last screen.
  const same = send(adding, { info: NEW_BOARD, type: "INFO" });
  assert.equal(send(same, { type: "CHOOSE_AGAIN" }).name, "done");
});

test("an unfinished board found after the choice doesn't take over", () => {
  const setup = { deviceId: "d", hardwareUid: OTHER_UID, sessionId: "s" };
  for (const type of ["USE_NO_ACCOUNT", "USE_ACCOUNT"]) {
    const base = start(false);
    const opened = m.machine.reduce(base, { type: "SIGNED_IN" }).state;
    assert.equal(opened.ctx.nameOnOpen, true);
    const chosen = send(opened, { type });
    const after = send(chosen, { checkId: chosen.ctx.accountCheckId, setup, type: "UNFINISHED" });
    assert.equal(after.name, "choose_path", type);
    assert.deepEqual(after.ctx.unfinished, setup);
  }
});

test("without an account from the sign-in screen: the form shows what the board runs", () => {
  const base = start(false);
  const signingIn = { ...base, ctx: { ...base.ctx, hardwareUid: UID, info: { ...NEW_BOARD, local: RUNS_ALONE, standalone: true } }, name: "signing_in" };
  const form = send(signingIn, { type: "USE_NO_ACCOUNT" });
  assert.equal(form.name, "local_setup");
  assert.deepEqual(form.ctx.local, RUNS_ALONE);
});

test("the start of the day is the board's own, and never goes to another board", () => {
  const base = start(true);
  const naming = (more) => ({ ...base, ctx: { ...base.ctx, hardwareUid: UID, info: { ...NEW_BOARD, local: RUNS_ALONE }, local: { ...RUNS_ALONE, dayReset: "05:00" }, sessionId: "s", ...more }, name: "naming" });
  const sent = (state) => m.machine.reduce(state, { type: "KEEP_DEFAULTS" }).effects[0].dayReset;
  assert.equal(sent(naming({})), "03:00");
  assert.equal(sent(naming({ namingBoardUid: UID, namingResumed: true })), "03:00");
  assert.equal(sent(naming({ namingBoardUid: OTHER_UID, namingResumed: true })), undefined);
  assert.equal(sent(naming({ info: null })), undefined);
});

test("signing in elsewhere after the choice doesn't open an unfinished board", () => {
  const chosen = send(start(false), { type: "USE_NO_ACCOUNT" }, { type: "SIGNED_IN" });
  assert.equal(chosen.ctx.nameOnOpen, false);
});
