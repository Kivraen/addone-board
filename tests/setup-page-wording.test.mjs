import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// Wording and layout rules of the setup page, from the screenshot pass in
// Docs/walkthrough/setup/manifest.json (its notes). One test per rule.

let m;
let cleanup = async () => undefined;
let mainSource = "";

before(async () => {
  m = await loadWebSetupModules();
  cleanup = m.cleanup;
  mainSource = await readFile(path.join(m.repoRoot, "web/setup/src/main.ts"), "utf8");
});

after(async () => {
  await cleanup();
});

// --- Phones and browsers (92, 95, 102, 103) ------------------------------------------

test("a phone is sent to a computer: the board needs a USB cable", () => {
  for (const message of Object.values(m.copy.UNSUPPORTED)) assert.doesNotMatch(message.body, /On a phone/);
  assert.match(m.copy.UNSUPPORTED.no_serial.body, /Chrome or Edge/);
  assert.match(m.copy.START.narrowNote, /on a computer/);
});

test("every screen names the same browsers", () => {
  for (const key of ["ios", "no_serial", "firefox_old"]) {
    assert.ok(m.copy.UNSUPPORTED[key].body.includes(m.copy.USB_BROWSERS), key);
  }
  assert.equal(m.copy.USB_BROWSERS, "Chrome or Edge");
});

test("the start page's main line names no device", () => {
  assert.doesNotMatch(m.copy.START.plugIn, /computer/);
  assert.doesNotMatch(mainSource, /Plug the board into this computer/);
});

test("Android gets one note on the start page, not the narrow-screen note as well", () => {
  assert.deepEqual(m.pageRules.startNotes({ android: true, cancelled: false }), ["android"]);
  assert.deepEqual(m.pageRules.startNotes({ android: false, cancelled: false }), ["narrow"]);
});

// --- Cancel (63) -----------------------------------------------------------------------

test("the start page says so after Cancel while the board was joining", () => {
  assert.deepEqual(m.pageRules.startNotes({ android: false, cancelled: true }), ["cancelled", "narrow"]);
  assert.match(m.copy.CANCELLED_NOTE, /cancelled/);
});

// --- Sign-in (07) ------------------------------------------------------------------------

test("a refused email stays in the field", () => {
  // The email form is drawn from lastEmail; a failed request keeps what was typed there.
  const failing = mainSource.slice(mainSource.indexOf("auth\n        .requestCode(email)"), mainSource.indexOf("showEmail(AUTH_ERRORS"));
  assert.match(failing, /lastEmail = input\.value;/);
});

// --- Install (29, 35, 42, 44) ------------------------------------------------------------

test("the test-ID note uses plain words", () => {
  assert.doesNotMatch(m.copy.TEST_ID_NOTE, /community/);
  assert.match(m.copy.TEST_ID_NOTE, /new ID/);
});

test("up to date with erase ticked: the second Reinstall button goes away", () => {
  assert.match(mainSource, /if \(plan\.kind === "none" && secondary\) secondary\.hidden = box\.checked;/);
});

test("a cable pulled while reading the board says nothing about writing", () => {
  assert.doesNotMatch(m.copy.failureMessage("disconnected", null, "probing").body, /writ/);
  assert.doesNotMatch(m.copy.failureMessage("disconnected", null, null).body, /writ/);
  assert.match(m.copy.failureMessage("disconnected", null, "flashing").body, /writing is safe/);
});

test("a disconnect records the step it happened in", () => {
  const base = m.machine.initialSetupState();
  for (const name of ["probing", "flashing", "plan_ready"]) {
    const failed = m.machine.reduce({ ...base, name }, { type: "DISCONNECTED" }).state;
    assert.equal(failed.failure.code, "disconnected");
    assert.equal(failed.failure.message, name);
  }
});

test("Try again after a failed write writes again with the same choice", () => {
  const plan = {
    addOneSeen: true,
    askKeepOrErase: false,
    boardVersion: "1.0.2",
    eraseOffered: true,
    erasePreTicked: false,
    eraseRequired: false,
    flashFreq: "40m",
    flashMode: "dio",
    flashSize: "4MB",
    kind: "update",
    parts: [],
    releaseVersion: "1.1.0",
    retry: null,
    warnings: [],
  };
  const base = m.machine.initialSetupState();
  const ready = { ...base, ctx: { ...base.ctx, plan }, name: "plan_ready" };
  const flashing = m.machine.reduce(ready, { erase: false, type: "PLAN_ACCEPTED" }).state;
  assert.deepEqual(flashing.ctx.writeChoice, { erase: false, reinstall: false });
  const failed = m.machine.reduce(flashing, { reason: "write_failed", type: "FLASH_FAILED" }).state;
  const probing = m.machine.reduce(failed, { type: "RETRY" }).state;
  assert.equal(probing.name, "probing");
  // The board read again: the same plan writes again; a changed one asks,
  // unless the choice was to erase anyway.
  const same = m.machine.rewriteWithSameChoice;
  assert.equal(same(plan, plan, { erase: false, reinstall: false }), true);
  assert.equal(same(plan, { ...plan, askKeepOrErase: true, kind: "install" }, { erase: false, reinstall: false }), false);
  assert.equal(same(plan, { ...plan, askKeepOrErase: true, kind: "install" }, { erase: true, reinstall: false }), true);
  assert.equal(same(plan, { ...plan, eraseRequired: true }, { erase: false, reinstall: false }), false);
  // Done writing: the choice is not kept.
  const done = m.machine.reduce(flashing, { type: "FLASH_DONE" }).state;
  assert.equal(done.ctx.writeChoice, null);
  // A new start forgets it.
  assert.equal(m.machine.initialSetupState().ctx.writeChoice, null);
});

// --- Wi-Fi (13, 58, 57, 66) ------------------------------------------------------------

test("the password hint follows the network picked", () => {
  assert.equal(m.pageRules.passwordHintFor({ secure: true }), "The password of this network.");
  assert.match(m.pageRules.passwordHintFor({ secure: false }), /open/);
  assert.match(m.pageRules.passwordHintFor(null), /open network/);
  assert.doesNotMatch(m.pageRules.passwordHintFor({ secure: true }), /empty/);
});

test("a Wi-Fi error sits under what it is about", () => {
  assert.equal(m.pageRules.wifiErrorPlace(null, false), "list");
  assert.equal(m.pageRules.wifiErrorPlace("ssid", false), "list");
  assert.equal(m.pageRules.wifiErrorPlace("ssid", true), "name");
  assert.equal(m.pageRules.wifiErrorPlace("password", false), "password");
});

test("a board whose firmware cannot take Wi-Fi over USB offers no Try again", () => {
  for (const reason of ["not_available", "pairing_required"]) {
    const message = m.copy.failureMessage("provision_refused", null, reason);
    assert.equal(message.noRetry, true, reason);
    assert.equal(message.primary, "start_over", reason);
  }
  // A busy board can still be tried again.
  assert.notEqual(m.copy.failureMessage("provision_refused", null, "busy").noRetry, true);
});

test("page stopped waiting: a new board is not promised to show up in the app", () => {
  const onboarding = m.copy.failureMessage("no_result", null, null, "onboarding").body;
  assert.doesNotMatch(onboarding, /shows up in the AddOne app/);
  assert.match(onboarding, /name its habit/);
  assert.match(m.copy.failureMessage("no_result", null, null, "recovery").body, /shows up in the AddOne app/);
});

// --- Done (77) ---------------------------------------------------------------------------

test("the Wi-Fi change's done screen does not say the title again", () => {
  assert.doesNotMatch(m.copy.RECOVERY_DONE.body, /new Wi-Fi/);
  assert.match(m.copy.RECOVERY_DONE.title, /new Wi-Fi/);
});

// --- Habit step (22, 23, 81, 84) -------------------------------------------------------

test("the habit intro follows the mode picked", () => {
  const simple = m.copy.habitIntro({ mode: "simple", resumed: false, simpleUnsupported: false });
  const goal = m.copy.habitIntro({ mode: "goal", resumed: false, simpleUnsupported: false });
  assert.match(simple, /Simple/);
  assert.doesNotMatch(goal, /Simple/);
  assert.doesNotMatch(m.copy.habitIntro({ mode: "simple", resumed: false, simpleUnsupported: true }), /Simple/);
});

test("a habit step for the plugged-in board does not read as an older board", () => {
  const thisBoard = m.copy.habitIntro({ mode: "simple", resumed: true, resumedThisBoard: true, simpleUnsupported: false });
  const other = m.copy.habitIntro({ mode: "simple", resumed: true, resumedThisBoard: false, simpleUnsupported: false });
  assert.doesNotMatch(thisBoard, /was not finished/);
  assert.match(other, /was not finished/);
  // The board ID is shown only for another board than the plugged-in one.
  assert.match(mainSource, /resumed && boardUid && !thisBoard \? h\("dl"/);
});

test("the board on the page never draws invented days on the habit step", () => {
  // The owner's rule: no made-up history, and nothing the real board doesn't show.
  const facts = { boardEvent: null, flow: "onboarding", info: { ready_for_tracking: false, state: "SetupRecovery" }, linkLost: false, namingResumed: false, namingThisBoard: false, plan: null, refused: false, usbUnavailable: false, wifiSent: true };
  for (const name of ["naming", "saving_habit", "finalizing"]) {
    const picture = m.pageRules.boardPicture(name, { ...facts, habit: { weeklyTarget: 3 } });
    assert.deepEqual(picture.pixels, [], name);
  }
  assert.deepEqual(m.pageRules.boardPicture("done", facts).pixels, []);
  assert.equal(m.pageRules.boardLight, undefined, "the old progress fill is gone");
});

test("Simple refused: the form switches to Goal and the message says so", () => {
  const text = m.copy.habitSaveMessage("simple_unsupported");
  assert.match(text, /Goal is picked/);
  assert.equal(m.copy.HABIT_STEP.useGoal, undefined);
  assert.match(mainSource, /if \(next\.state\.ctx\.simpleUnsupported\) modeRadios\.simple\.disabled = true;/);
});

test("a habit error sits under the field it is about", () => {
  assert.match(mainSource, /if \(target && text\) fieldBlocks\[target\]\.after\(fieldError\);/);
});

// --- Step bar (72, 86) -------------------------------------------------------------------

const facts = (extra = {}) => ({ flow: "onboarding", habit: null, usbUnavailable: false, ...extra });

test("a failure keeps the step bar it happened on", () => {
  const signIn = m.pageRules.stepBar("signing_in", facts({ flow: "recovery" }), { labels: null, step: "Connect" });
  assert.ok(signIn.labels.includes("Habit"), "not known yet to be a Wi-Fi change");
  const failed = m.pageRules.stepBar("failed", facts({ flow: "recovery" }), { labels: signIn.labels, step: signIn.step });
  assert.deepEqual(failed.labels, signIn.labels);
  assert.equal(failed.items.find((item) => item.mark === "current").label, "Sign in");
});

test("a set-up board drops the habit step once the account has taken it", () => {
  const wifi = m.pageRules.stepBar("choosing_wifi", facts({ flow: "recovery" }), { labels: null, step: "Sign in" });
  assert.equal(wifi.labels.includes("Habit"), false);
  const fresh = m.pageRules.stepBar("choosing_wifi", facts(), { labels: null, step: "Sign in" });
  assert.equal(fresh.labels.includes("Habit"), true);
});

test("Sign in is a step only for a person who has to sign in here", () => {
  const labels = (name, extra) => m.pageRules.stepBar(name, facts(extra), { labels: null, step: "Connect" }).items.map((item) => item.label);
  assert.deepEqual(labels("flashing", { signInStep: false }), ["Connect", "Check", "Install", "Wi-Fi", "Habit", "Done"]);
  assert.deepEqual(labels("flashing", { signInStep: true }), ["Connect", "Check", "Install", "Sign in", "Wi-Fi", "Habit", "Done"]);
  const checking = m.pageRules.stepBar("checking_account", facts({ signInStep: false }), { labels: null, step: "Install" });
  assert.equal(checking.step, "Wi-Fi");
  // Only the habit of a board in the account, with nothing plugged in.
  assert.deepEqual(labels("naming", { noBoard: true, signInStep: false }), ["Habit", "Done"]);
});

test("a sign-in or sign-out in another tab adds or drops the step only while it is still to come", () => {
  const { initialSetupState, reduce } = m.machine;
  const at = (name, ctx) => ({ ...initialSetupState(), ctx: { ...initialSetupState().ctx, ...ctx }, name });
  assert.equal(initialSetupState({ signedIn: true }).ctx.signInStep, false);
  assert.equal(reduce(at("flashing", {}), { type: "SIGNED_IN" }).state.ctx.signInStep, false);
  assert.equal(reduce(at("flashing", { signedIn: true, signInStep: false }), { type: "SIGNED_OUT" }).state.ctx.signInStep, true);
  assert.equal(reduce(at("choosing_wifi", { signedIn: true, signInStep: false }), { type: "SIGNED_OUT" }).state.ctx.signInStep, true);
  assert.equal(reduce(at("waiting_for_board", { signedIn: true, signInStep: false }), { type: "SIGNED_OUT" }).state.ctx.signInStep, false);
  assert.equal(reduce(at("signing_in", { signInStep: true }), { type: "SIGNED_IN" }).state.ctx.signInStep, true);
});

test("no step bar without USB support", () => {
  assert.deepEqual(m.pageRules.stepBar("unsupported_browser", facts({ usbUnavailable: true }), { labels: null, step: "Connect" }).items, []);
});

test("a fault that comes back has a next step: another cable, or someone to write to", () => {
  for (const [code, detail] of [["flash_failed", null], ["probe_incomplete", null], ["no_info", null], ["no_info", "unreliable_link"]]) {
    assert.match(m.copy.failureMessage(code, null, detail).body, /another cable or another USB port/, code);
  }
  assert.equal(m.copy.helpMail("The board did not answer"), "mailto:support@justadd.one?subject=Board%20setup%3A%20The%20board%20did%20not%20answer");
  assert.match(mainSource, /helpMail\(message\.title\)/);
});

test("copy: a second failure says something new, and driver and help pages are linked", () => {
  const { DRIVER_HINT, WIRED_AFTER, failureMessage } = m.copy;
  const links = (parts) => parts.filter((part) => typeof part !== "string").map((part) => part.href);
  // The parts list's chip first.
  assert.match(links(DRIVER_HINT)[0], /^https:\/\/www\.wch-ic\.com\//);
  assert.match(links(DRIVER_HINT)[1], /^https:\/\/www\.silabs\.com\//);
  assert.match(failureMessage("no_port", "no_port", null).body, /Show every port/);
  const all = failureMessage("no_port", "no_port", null, "onboarding", { everyPort: true });
  assert.doesNotMatch(all.body, /Show every port/, "that button is gone by then");
  assert.equal(all.more, DRIVER_HINT);
  const first = failureMessage("no_info", null, null);
  const second = failureMessage("no_info", null, null, "onboarding", { again: true });
  assert.notEqual(first.body, second.body);
  assert.match(links(second.more)[0], /\/discussions$/);
  assert.doesNotMatch(failureMessage("port_busy", null, null).body, /Linux/);
  assert.match(failureMessage("port_busy", null, null, "onboarding", { linux: true }).body, /dialout/);
  assert.ok(WIRED_AFTER.steps.some((step) => links(step).some((href) => href.endsWith("#first-power-on"))));
});
