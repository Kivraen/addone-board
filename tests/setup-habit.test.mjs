import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";

import { REPO_ROOT, transpileGraph } from "../web/setup/build.mjs";

import { loadWebSetupModules } from "./setup-web-loader.mjs";

// The habit step of a new board (design 1.1 step 11): the rules are the
// app's, the reducer's paths, the cloud calls the page sends, and the whole
// practice flow through the real runner, USB adapter, cloud adapter and
// Supabase client against the practice board and cloud. No network.

let m;
let habit;
let cleanup = async () => undefined;

let habitDir = null;

before(async () => {
  m = await loadWebSetupModules();
  // lib/setup/habit.ts through the page's own build step, as the page loads it.
  habitDir = await mkdtemp(path.join(os.tmpdir(), "addone-setup-habit-"));
  transpileGraph([path.join(REPO_ROOT, "lib/setup/habit.ts")], habitDir, { extension: ".mjs" });
  habit = await import(pathToFileURL(path.join(habitDir, "lib/setup/habit.mjs")).href);
  cleanup = m.cleanup;
});

after(async () => {
  await cleanup();
  if (habitDir) await rm(habitDir, { force: true, recursive: true });
});

const SESSION = "11111111-2222-4333-8444-555555555555";
const OTHER_SESSION = "11111111-2222-4333-8444-666666666666";
const DEVICE = "d0000000-0000-4000-8000-0000000000aa";
const UID = "AK_0123456789ABCDEF01234567";
const GOOD = { mode: "goal", name: " Read ", weeklyTarget: 5 };
const SIMPLE = { mode: "simple", name: " Day   one ", weeklyTarget: 3 };

function at(name, ctx = {}) {
  const base = m.machine.initialSetupState({ signedIn: true });
  return { ...base, ctx: { ...base.ctx, path: "usb", ...ctx }, name };
}

const reduce = (state, event) => m.machine.reduce(state, event);

// --- The app's rules ---------------------------------------------------------------------

test("the habit rules: the app's name normaliser and limit, the contract's default name", async () => {
  const details = await readFile(path.join(m.repoRoot, "lib/habit-details.ts"), "utf8");
  const contract = await readFile(path.join(m.repoRoot, "Docs/plans/board-recipes-design.md"), "utf8");
  assert.match(details, /function normalized\(value\?: string \| null\) \{\n\s+return \(value \?\? ""\)\.replace\(\/\\s\+\/g, " "\)\.trim\(\);/);
  assert.match(details, /export function normalizeMinimumGoalForSave\(value\?: string \| null\) \{\n\s+return normalized\(value\);/);
  // The page uses the app's own constants, whatever they are set to.
  const constant = (name) => Number(details.match(new RegExp(`export const ${name} = (\\d+);`))[1]);
  assert.equal(habit.HABIT_NAME_MAX_LENGTH, constant("HABIT_NAME_MAX_LENGTH"));
  assert.equal(habit.DEFAULT_WEEKLY_TARGET, constant("DEFAULT_WEEKLY_TARGET"));
  // The words the contract fixes: Simple and Goal, and the default name.
  assert.match(contract, /Default habit name: \*\*Main habit\*\*/);
  assert.equal(habit.DEFAULT_SETUP_HABIT_NAME, "Main habit");
  assert.deepEqual(habit.DEFAULT_SETUP_HABIT, { name: "Main habit", weeklyTarget: 3 }, "a new board is suggested a Goal");
  assert.equal(m.copy.HABIT_MODES.simple.label, "Simple");
  assert.equal(m.copy.HABIT_MODES.goal.label, "Goal");
  assert.equal(m.copy.HABIT_MODES.simple.hint, "One light for every day you do it.");
  assert.equal(m.copy.HABIT_MODES.goal.hint, "Pick how many days count as a good week.");

  const appNormalize = (value) => (value ?? "").replace(/\s+/g, " ").trim();
  for (const sample of ["", "   ", " Read\tbooks \n", "Ünïcode  ok", "a b", null, undefined]) {
    assert.equal(habit.normalizeHabitText(sample), appNormalize(sample));
  }
});

test("checkHabitEntry: a name, then Simple (no goal) or Goal with 1 to 7 days", () => {
  const check = habit.checkHabitEntry;
  const NAME = habit.HABIT_NAME_MAX_LENGTH;
  assert.deepEqual(check(GOOD), { habit: { name: "Read", weeklyTarget: 5 }, ok: true });
  // Simple: no goal, whatever the days radios last held.
  assert.deepEqual(check(SIMPLE), { habit: { name: "Day one", weeklyTarget: null }, ok: true });
  assert.deepEqual(check({ mode: "simple", name: "Day one", weeklyTarget: 0 }), { habit: { name: "Day one", weeklyTarget: null }, ok: true });
  // No mode: no target is Simple, a target is a Goal.
  for (const weeklyTarget of [null, undefined, ""]) assert.deepEqual(check({ name: "x", weeklyTarget }), { habit: { name: "x", weeklyTarget: null }, ok: true });
  assert.deepEqual(check({ name: "x", weeklyTarget: "4" }), { habit: { name: "x", weeklyTarget: 4 }, ok: true });
  assert.deepEqual(check({ name: "x", weeklyTarget: 9 }), { error: "weekly_target", field: "weekly_target", ok: false });
  assert.deepEqual(check({ ...GOOD, mode: "weekly" }), { error: "mode", field: "mode", ok: false });
  assert.deepEqual(check({ ...GOOD, name: "   " }), { error: "name_missing", field: "name", ok: false });
  assert.equal(check({ ...GOOD, name: "x".repeat(NAME) }).ok, true);
  assert.deepEqual(check({ ...GOOD, name: "x".repeat(NAME + 1) }), { error: "name_too_long", field: "name", ok: false });
  assert.equal(check({ ...GOOD, name: ` ${"x".repeat(NAME)}  ` }).ok, true, "spaces around do not count");
  for (const weeklyTarget of [0, 8, 2.5, "x", null, undefined]) {
    assert.deepEqual(check({ ...GOOD, weeklyTarget }), { error: "weekly_target", field: "weekly_target", ok: false });
  }
  for (const weeklyTarget of [1, 7, "3"]) assert.equal(check({ ...GOOD, weeklyTarget }).ok, true);
  // The name is checked first, as the form reads top to bottom.
  assert.equal(check({ mode: "goal", name: "", weeklyTarget: 0 }).error, "name_missing");
  for (const error of ["name_missing", "name_too_long", "mode", "weekly_target"]) assert.ok(habit.habitEntryMessage(error).length > 0);
  assert.equal(habit.sameHabit({ name: "a", weeklyTarget: null }, { name: "a", weeklyTarget: null }), true);
  assert.equal(habit.sameHabit({ name: "a", weeklyTarget: null }, { name: "a", weeklyTarget: 3 }), false);
});

// --- Reducer -----------------------------------------------------------------------------

// An unfinished setup asks first which days stay; here there is nothing to choose.
function noDaysToChoose(state) {
  assert.equal(state.name, "checking_days");
  return reduce(state, { restored: false, sessionId: state.ctx.sessionId, type: "DAYS_CHECKED" }).state;
}

test("a new board's claim goes to the habit step; a Wi-Fi change is done", () => {
  for (const event of [{ event: { event: "claimed" }, type: "BOARD_EVENT" }, { status: { status: "claimed" }, type: "SESSION_STATUS" }]) {
    const onboarding = reduce(at("waiting_for_board", { claimToken: "tok", flow: "onboarding", sessionId: SESSION }), event).state;
    assert.equal(onboarding.name, "checking_days");
    assert.equal(reduce(onboarding, { restored: false, sessionId: SESSION, type: "DAYS_CHECKED" }).state.name, "naming");
    assert.equal(onboarding.ctx.claimToken, null);
    assert.equal(onboarding.ctx.sessionId, SESSION);
    assert.equal(onboarding.ctx.namingResumed, false);
    const recovery = reduce(at("waiting_for_board", { claimToken: "tok", flow: "recovery", sessionId: SESSION }), event).state;
    assert.equal(recovery.name, "done");
  }
});

test("a board started over: its days go back, with no habit step; a failure can be tried again", () => {
  const checking = at("checking_days", { flow: "onboarding", sessionId: SESSION });
  const done = reduce(checking, { restored: true, sessionId: SESSION, type: "DAYS_CHECKED" }).state;
  assert.equal(done.name, "done");
  assert.equal(done.ctx.daysRestored, true);
  assert.equal(done.ctx.daysFromApp, false);
  assert.equal(reduce(checking, { restored: "app", sessionId: SESSION, type: "DAYS_CHECKED" }).state.ctx.daysFromApp, true);
  const failed = reduce(checking, { sessionId: SESSION, step: "restore", type: "CLOUD_FAILED" }).state;
  assert.equal(failed.name, "checking_days");
  assert.ok(failed.ctx.habitError);
  assert.deepEqual(reduce(failed, { type: "RETRY" }).effects, [{ sessionId: SESSION, type: "restoreDays" }]);
});

test("a board started over and used on its own since: the person picks which days stay", () => {
  const local = { dayReset: "00:00", habit: { name: "Read", weeklyTarget: null }, timezone: "Europe/Kyiv" };
  const waiting = at("waiting_for_board", { claimToken: "tok", flow: "onboarding", info: { local, standalone: true }, sessionId: SESSION });
  const claimed = reduce(waiting, { event: { event: "claimed" }, type: "BOARD_EVENT" });
  assert.deepEqual(claimed.effects, [{ ask: true, sessionId: SESSION, type: "restoreDays" }]);
  const asking = reduce(claimed.state, { restored: "ask", sessionId: SESSION, type: "DAYS_CHECKED" }).state;
  assert.equal(asking.name, "checking_days");
  assert.equal(asking.ctx.daysChoice, "ask");

  const keep = reduce(asking, { type: "KEEP_BOARD_DAYS" });
  assert.deepEqual(keep.effects, [{ sessionId: SESSION, type: "keepDays" }]);
  const refused = reduce(keep.state, { sessionId: SESSION, step: "restore", type: "CLOUD_FAILED" }).state;
  assert.deepEqual(reduce(refused, { type: "RETRY" }).effects, keep.effects, "Try again repeats the pick");
  const naming = reduce(keep.state, { sessionId: SESSION, type: "DAYS_KEPT" }).state;
  assert.equal(naming.name, "naming");
  assert.deepEqual(reduce(naming, { type: "KEEP_DEFAULTS" }).effects, [{ dayReset: "00:00", habit: local.habit, sessionId: SESSION, type: "saveHabit" }], "Skip keeps the board's own habit");

  assert.deepEqual(reduce(asking, { type: "BRING_DAYS_BACK" }).effects, [{ sessionId: SESSION, type: "restoreDays" }]);
});

test("a setup closed at the question which days to keep asks it again, on every way back to it", () => {
  const setup = { deviceId: DEVICE, hardwareUid: UID, sessionId: SESSION };
  const checking = at("checking_account", { flow: "recovery", hardwareUid: UID });
  const fromSignIn = reduce(checking, { checkId: checking.ctx.accountCheckId, setup, type: "UNFINISHED" });
  const fromFirstScreen = reduce(at("choose_path", { signedIn: true, unfinished: setup }), { type: "RESUME_NAMING" });
  for (const back of [fromSignIn, fromFirstScreen]) {
    assert.deepEqual(back.effects, [{ ask: true, sessionId: SESSION, type: "restoreDays" }]);
    // A failed check asks again too: it never brings days back unasked.
    const failed = reduce(back.state, { sessionId: SESSION, step: "restore", type: "CLOUD_FAILED" }).state;
    assert.deepEqual(reduce(failed, { type: "RETRY" }).effects, back.effects);
    const asking = reduce(back.state, { restored: "ask", sessionId: SESSION, type: "DAYS_CHECKED" }).state;
    assert.equal(asking.name, "checking_days");
    assert.equal(asking.ctx.daysChoice, "ask");
    assert.equal(reduce(asking, { habit: GOOD, type: "HABIT_ENTERED" }).state.name, "checking_days", "no habit before the answer");
    const keep = reduce(asking, { type: "KEEP_BOARD_DAYS" });
    assert.deepEqual(keep.effects, [{ sessionId: SESSION, type: "keepDays" }]);
    // The session is gone: the habit step offers the way on.
    const gone = reduce(keep.state, { reason: "session_gone", sessionId: SESSION, step: "restore", type: "CLOUD_FAILED" }).state;
    assert.equal(gone.name, "naming");
    assert.equal(gone.ctx.habitError.code, "session_gone");
  }
});

test("practice: reopened at the question which days to keep, the days on the board are kept", async () => {
  const flow = await flowFor("unfinished_days");
  await toSignIn(flow);
  await until(flow.runner, (s) => s.state.name === "checking_days" && s.state.ctx.daysChoice === "ask");
  assert.ok(!flow.seen.includes("naming"));
  flow.runner.send({ type: "KEEP_BOARD_DAYS" });
  await until(flow.runner, inState("naming"));
  enterHabit(flow);
  await until(flow.runner, inState("done"));
  assert.ok(flow.requests.includes("keep_board_days_from_app"));
  assert.ok(!flow.requests.includes("restore_current_board_to_device_from_app"));
  dispose(flow);
});

test("perSignIn: a sign-in or sign-out forgets the value, and an answer asked before it is dropped", async () => {
  const kept = m.pageRules.perSignIn();
  await kept.read(async () => ({ name: "First" }));
  assert.deepEqual(kept.get(), { name: "First" });
  await kept.read(async () => ({ name: "Not read again" }));
  assert.deepEqual(kept.get(), { name: "First" });
  kept.clear();
  assert.equal(kept.get(), null);
  let answer;
  const late = kept.read(() => new Promise((resolve) => (answer = resolve)));
  kept.clear();
  answer({ name: "First" });
  await late;
  assert.equal(kept.get(), null);
  let asked = 0;
  const twice = [0, 1].map(() => kept.read(async () => ((asked += 1), { name: "Second" })));
  await Promise.all(twice);
  assert.equal(asked, 1, "the habit step and the last step wait for the same answer");
  assert.deepEqual(kept.get(), { name: "Second" });
});

test("the line about who sees the board waits while the habit is saved, and is said once", () => {
  const { maySayShowing } = m.pageRules;
  const now = { kind: "shown" };
  assert.equal(maySayShowing(null, { busy: false, said: false }), false);
  assert.equal(maySayShowing({ kind: "none" }, { busy: false, said: false }), false);
  assert.equal(maySayShowing({ kind: "ask" }, { busy: false, said: false }), false, "asked after the habit instead");
  assert.equal(maySayShowing(now, { busy: true, said: false }), false, "arrived after Finish was pressed: not seen");
  assert.equal(maySayShowing(now, { busy: false, said: true }), false);
  assert.equal(maySayShowing(now, { busy: false, said: false }), true);
});

test("practice: a board started over is finished with its days and keeps its habit", async () => {
  const flow = await flowFor("started_over");
  await toSignIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  const done = await until(flow.runner, inState("done"));
  assert.equal(done.state.ctx.daysRestored, true);
  const session = flow.practice.world.sessions[0];
  assert.ok(session.finalizedAt !== null);
  assert.deepEqual(flow.practice.world.commands, [{ deviceId: session.deviceId, keys: ["restore"] }]);
  assert.equal(flow.practice.world.habits[session.deviceId], undefined, "no new habit saved");
  dispose(flow);
});

test("practice: a habit started in the app moves onto the new board, without a habit step", async () => {
  const flow = await flowFor("app_habit");
  await toSignIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  const done = await until(flow.runner, inState("done"));
  assert.equal(done.state.ctx.daysFromApp, true);
  const session = flow.practice.world.sessions[0];
  assert.ok(session.finalizedAt !== null);
  assert.deepEqual(flow.practice.world.commands, [{ deviceId: session.deviceId, keys: ["restore"] }]);
  assert.equal(flow.practice.world.habits[session.deviceId], undefined, "no new habit saved");
  dispose(flow);
});

test("naming: a bad entry stays with the field; a good one saves, then finalizes, then done", () => {
  const naming = at("naming", { sessionId: SESSION });
  const bad = reduce(naming, { habit: { ...GOOD, name: " " }, type: "HABIT_ENTERED" });
  assert.equal(bad.state.name, "naming");
  assert.deepEqual(bad.effects, []);
  assert.deepEqual(bad.state.ctx.habitError, { code: "name_missing", field: "name", message: null });

  const saving = reduce(bad.state, { habit: GOOD, type: "HABIT_ENTERED" });
  assert.equal(saving.state.name, "saving_habit");
  assert.equal(saving.state.ctx.habitError, null);
  assert.deepEqual(saving.effects, [{ habit: { name: "Read", weeklyTarget: 5 }, sessionId: SESSION, type: "saveHabit" }]);

  const finalizing = reduce(saving.state, { deviceId: DEVICE, sessionId: SESSION, type: "HABIT_SAVED" });
  assert.equal(finalizing.state.name, "finalizing");
  assert.equal(finalizing.state.ctx.habitSaved, true);
  assert.equal(finalizing.state.ctx.deviceId, DEVICE);
  assert.deepEqual(finalizing.effects, [{ sessionId: SESSION, type: "finalizeSession" }]);

  const done = reduce(finalizing.state, { sessionId: SESSION, type: "SESSION_FINALIZED" });
  assert.equal(done.state.name, "done");
  assert.equal(done.state.ctx.habit.name, "Read");
});

test("the save failing returns to the form; a retry saves again", () => {
  const saving = reduce(at("naming", { sessionId: SESSION }), { habit: GOOD, type: "HABIT_ENTERED" }).state;
  const failed = reduce(saving, { message: "HTTP 503", sessionId: SESSION, step: "save_habit", type: "CLOUD_FAILED" }).state;
  assert.equal(failed.name, "naming");
  assert.deepEqual(failed.ctx.habitError, { code: "save_failed", field: null, message: "HTTP 503" });
  assert.equal(failed.ctx.habitSaved, false);
  assert.equal(failed.ctx.habit.name, "Read", "nothing lost");
  const retry = reduce(failed, { habit: GOOD, type: "HABIT_ENTERED" });
  assert.equal(retry.state.name, "saving_habit");
  assert.equal(retry.effects[0].type, "saveHabit");
});

test("finalizing failing after the save: the same habit retries only the finalize; a changed one saves again", () => {
  let state = reduce(at("naming", { sessionId: SESSION }), { habit: GOOD, type: "HABIT_ENTERED" }).state;
  state = reduce(state, { deviceId: DEVICE, sessionId: SESSION, type: "HABIT_SAVED" }).state;
  const failed = reduce(state, { message: "HTTP 503", sessionId: SESSION, step: "finalize", type: "CLOUD_FAILED" }).state;
  assert.equal(failed.name, "naming");
  assert.equal(failed.ctx.habitError.code, "finalize_failed");
  assert.equal(failed.ctx.habitSaved, true);

  const same = reduce(failed, { habit: { ...GOOD, name: "Read  " }, type: "HABIT_ENTERED" });
  assert.equal(same.state.name, "finalizing");
  assert.deepEqual(same.effects, [{ sessionId: SESSION, type: "finalizeSession" }]);

  const changed = reduce(failed, { habit: { ...GOOD, weeklyTarget: 4 }, type: "HABIT_ENTERED" });
  assert.equal(changed.state.name, "saving_habit");
  assert.equal(changed.effects[0].habit.weeklyTarget, 4);
  assert.equal(changed.state.ctx.habitSaved, false);
});

test("results for another session are dropped; a pulled cable and stray board events change nothing", () => {
  const saving = reduce(at("naming", { sessionId: SESSION }), { habit: GOOD, type: "HABIT_ENTERED" }).state;
  assert.equal(reduce(saving, { sessionId: OTHER_SESSION, type: "HABIT_SAVED" }).state.name, "saving_habit");
  assert.equal(reduce(saving, { sessionId: OTHER_SESSION, step: "save_habit", type: "CLOUD_FAILED" }).state.name, "saving_habit");
  const finalizing = { ...saving, name: "finalizing" };
  assert.equal(reduce(finalizing, { sessionId: OTHER_SESSION, type: "SESSION_FINALIZED" }).state.name, "finalizing");
  for (const name of ["naming", "saving_habit", "finalizing"]) {
    const state = at(name, { sessionId: SESSION });
    const unplugged = reduce(state, { type: "DISCONNECTED" }).state;
    assert.equal(unplugged.name, name);
    assert.equal(unplugged.ctx.linkLost, true);
    assert.equal(reduce(state, { event: { event: "reverted" }, type: "BOARD_EVENT" }).state.name, name);
  }
});

test("Start over in the habit step tells the board nothing; signed in, the first screen looks for a setup to finish", () => {
  const { effects, state } = reduce(at("naming", { habit: { name: "Read", weeklyTarget: 5 }, provisionSent: true, sessionId: SESSION }), { type: "CANCEL" });
  assert.deepEqual(effects, [{ type: "close" }, { checkId: state.ctx.accountCheckId, type: "findUnfinished" }]);
  assert.equal(state.name, "choose_path");
  assert.equal(state.ctx.habit, null, "the next setup starts empty");
});

test("a sign-out in the habit step asks to sign in again, forgets the habit, and checks the account after", () => {
  const naming = at("naming", { accountChecked: true, habit: { name: "Read", weeklyTarget: 5 }, sessionId: SESSION });
  const out = reduce(naming, { expired: true, type: "SIGNED_OUT" }).state;
  assert.equal(out.name, "signing_in");
  assert.equal(out.ctx.accountChecked, false);
  assert.equal(out.ctx.sessionId, null);
  // Someone else may sign in next.
  assert.equal(out.ctx.habit, null);
  assert.equal(out.ctx.namingResumed, false);
  const back = reduce(out, { type: "SIGNED_IN" });
  assert.equal(back.state.name, "checking_account");
  assert.deepEqual(back.effects, [{ checkId: back.state.ctx.accountCheckId, type: "findUnfinished" }]);
  const found = noDaysToChoose(reduce(back.state, { setup: { deviceId: DEVICE, sessionId: SESSION }, type: "UNFINISHED" }).state);
  assert.equal(found.name, "naming");
  assert.equal(found.ctx.sessionId, SESSION);
  // A cloud call that finds the sign-in gone does the same.
  assert.equal(reduce(at("saving_habit", { sessionId: SESSION }), { reason: "signed_out", sessionId: SESSION, step: "save_habit", type: "CLOUD_FAILED" }).state.name, "signing_in");
});

test("coming back after sign-in: the plugged-in board's own unfinished setup is offered; none, or a failed check, goes on with the board", () => {
  const signingIn = at("signing_in", { flow: "recovery", hardwareUid: UID, signedIn: false });
  const checking = reduce(signingIn, { type: "SIGNED_IN" });
  assert.equal(checking.state.name, "checking_account");
  assert.deepEqual(checking.effects, [{ checkId: checking.state.ctx.accountCheckId, hardwareUid: UID, type: "findUnfinished" }]);

  const offered = noDaysToChoose(reduce(checking.state, { setup: { deviceId: DEVICE, hardwareUid: UID, sessionId: SESSION }, type: "UNFINISHED" }).state);
  assert.equal(offered.name, "naming");
  assert.equal(offered.ctx.namingResumed, true);
  assert.equal(offered.ctx.deviceId, DEVICE);
  assert.equal(offered.ctx.accountChecked, true);

  for (const event of [{ setup: null, type: "UNFINISHED" }, { message: "HTTP 500", step: "find", type: "CLOUD_FAILED" }]) {
    const next = reduce(checking.state, event);
    assert.equal(next.state.name, "creating_session");
    assert.equal(next.state.ctx.accountChecked, true);
  }
  // A board read while already signed in checks too, once per sign-in.
  const info = { firmware_version: "2.1.0", hardware_uid: UID, has_operating_token: false, ready_for_tracking: false };
  // It has no button and clock test here (setup-parts-test.test.mjs).
  const readBoard = (extra) => reduce(reduce(at("reading_board", extra), { info, type: "INFO" }).state, { type: "TEST_ENDED" });
  const read = readBoard({ signedIn: true });
  assert.equal(read.state.name, "checking_account");
  const readChecked = readBoard({ accountChecked: true, signedIn: true });
  assert.equal(readChecked.state.name, "creating_session");
  // Not now on a claimed board's own step is not offered.
  assert.equal(reduce(at("naming", { sessionId: SESSION }), { type: "SKIP_NAMING" }).state.name, "naming");
});

test("opened signed in: looks once, goes straight to the habit, and Not now comes back to the first screen, which offers it", () => {
  const start = m.machine.initialSetupState();
  const signedIn = reduce(start, { type: "SIGNED_IN" });
  assert.deepEqual(signedIn.effects, [{ checkId: 1, type: "findUnfinished" }]);
  assert.deepEqual(reduce(signedIn.state, { type: "SIGNED_IN" }).effects, [], "asked once");
  const offered = reduce(signedIn.state, { setup: { deviceId: DEVICE, sessionId: SESSION }, type: "UNFINISHED" }).state;
  const naming = noDaysToChoose(offered);
  assert.equal(naming.name, "naming");
  assert.equal(naming.ctx.namingResumed, true);
  assert.equal(naming.ctx.sessionId, SESSION);
  const back = reduce(naming, { type: "SKIP_NAMING" }).state;
  assert.equal(back.name, "choose_path");
  assert.deepEqual(back.ctx.unfinished, { deviceId: DEVICE, hardwareUid: null, sessionId: SESSION });
  assert.equal(noDaysToChoose(reduce(back, { type: "RESUME_NAMING" }).state).name, "naming");
  // A later look (after Start over) only offers it.
  const later = m.machine.initialSetupState({ signedIn: true });
  assert.equal(reduce(later, { setup: { deviceId: DEVICE, sessionId: SESSION }, type: "UNFINISHED" }).state.name, "choose_path");
  // A sign-out forgets what was found.
  const out = reduce(back, { type: "SIGNED_OUT" }).state;
  assert.equal(out.ctx.unfinished, null);
  assert.equal(reduce(out, { type: "RESUME_NAMING" }).state.name, "choose_path");
});

// --- Cloud -------------------------------------------------------------------------------

test("unfinishedSetupFromRows: the app's rule, the newest claimed session of each board decides", () => {
  const read = m.cloud.unfinishedSetupFromRows;
  const s = (n) => `5e550000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  const d = (n) => `d0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  assert.equal(read([]), null);
  assert.deepEqual(read([{ device_id: d(1), finalized_at: null, flow_kind: "onboarding", id: s(1) }]), { deviceId: d(1), sessionId: s(1) });
  // A newer Wi-Fi change on the same board: the app shows it, nothing to finish.
  assert.equal(read([
    { device_id: d(1), finalized_at: null, flow_kind: "recovery", id: s(2) },
    { device_id: d(1), finalized_at: null, flow_kind: "onboarding", id: s(1) },
  ]), null);
  // Finalized, or no board: nothing.
  assert.equal(read([{ device_id: d(1), finalized_at: "2026-12-13T00:00:00Z", flow_kind: "onboarding", id: s(1) }]), null);
  assert.equal(read([{ device_id: null, finalized_at: null, flow_kind: "onboarding", id: s(1) }]), null);
  // The newest unfinished board wins.
  assert.deepEqual(read([
    { device_id: d(2), finalized_at: "2026-12-13T00:00:00Z", flow_kind: "onboarding", id: s(3) },
    { device_id: d(1), finalized_at: null, flow_kind: null, id: s(2) },
    { device_id: d(3), finalized_at: null, flow_kind: "onboarding", id: s(1) },
  ]), { deviceId: d(1), sessionId: s(2) });
});

test("the cloud sends the app's RPCs with the app's parameters, in its order", async () => {
  const calls = [];
  const backend = {
    isSignedIn: () => true,
    refreshAuth: async () => undefined,
    async rpc(name, args) {
      calls.push({ args, name });
      return {};
    },
    async select(table, query) {
      calls.push({ query, table });
      if (table === "devices") return [{ hardware_uid: UID, id: DEVICE }];
      if (query.id) return [{ device_id: DEVICE, flow_kind: "onboarding", status: "claimed" }];
      return [{ device_id: DEVICE, finalized_at: null, flow_kind: "onboarding", id: SESSION }];
    },
  };
  // The receipt the save RPC returns (20260426072500), passed on as the app does.
  backend.rpc = async (name, args) => {
    calls.push({ args, name });
    return name === "update_active_habit_metadata_from_app" ? { device_id: DEVICE, habit_started_on_local: "2026-12-13", history_era: 2 } : {};
  };
  const cloud = m.cloud.createSetupCloud({ backend, timezone: () => "Europe/Kyiv" });
  assert.deepEqual(await cloud.findUnfinishedSetup(), { deviceId: DEVICE, hardwareUid: UID, sessionId: SESSION });
  assert.deepEqual(await cloud.saveHabit(SESSION, { name: "Read", weeklyTarget: 5 }), { deviceId: DEVICE });
  await cloud.finalizeSession(SESSION);
  assert.deepEqual(calls, [
    {
      query: { limit: "50", order: "claimed_at.desc.nullslast,created_at.desc", select: "id,device_id,claimed_at,created_at,finalized_at,flow_kind", status: "eq.claimed" },
      table: "device_onboarding_sessions",
    },
    // Owner-only RLS on devices: a board no longer owned is not offered.
    { query: { id: `in.(${DEVICE})`, select: "id,hardware_uid" }, table: "devices" },
    { query: { id: `eq.${SESSION}`, select: "device_id,status,flow_kind,finalized_at" }, table: "device_onboarding_sessions" },
    {
      args: { p_daily_minimum: null, p_device_id: DEVICE, p_habit_name: "Read", p_settings_patch: { recipe_id: "weekly_goal", timezone: "Europe/Kyiv" }, p_weekly_target: 5 },
      name: "update_active_habit_metadata_from_app",
    },
    {
      args: { p_device_id: DEVICE, p_habit_started_on_local: "2026-12-13", p_history_era: 2 },
      name: "mark_first_habit_created_for_email_lifecycle",
    },
    { args: { p_session_id: SESSION }, name: "complete_device_onboarding_session" },
  ]);
});

test("saveHabit refuses a session that is not claimed; a lapsed sign-in says so", async () => {
  const backend = (row, signedIn = true) => ({
    isSignedIn: () => signedIn,
    refreshAuth: async () => undefined,
    rpc: async () => assert.fail("no RPC for an unclaimed session"),
    select: async () => (row ? [row] : []),
  });
  const h = { name: "y", weeklyTarget: 3 };
  await assert.rejects(m.cloud.createSetupCloud({ backend: backend(null) }).saveHabit(SESSION, h), (error) => error.reason === "session_gone");
  await assert.rejects(m.cloud.createSetupCloud({ backend: backend({ device_id: null, status: "awaiting_cloud" }) }).saveHabit(SESSION, h), (error) => error.reason === "session_gone");
  await assert.rejects(m.cloud.createSetupCloud({ backend: backend(null, false) }).saveHabit(SESSION, h), (error) => error.reason === "signed_out");
  await assert.rejects(m.cloud.createSetupCloud({ backend: backend(null, false) }).findUnfinishedSetup(), (error) => error.reason === "signed_out");
});

// --- The practice flow, end to end -------------------------------------------------------

const FAST = { answerTimeoutMs: 80, infoWindowMs: 400, listenMs: 60, probeAskAfterMs: 10, resetPulseMs: 1, scanTimeoutMs: 80 };

async function flowFor(scenario) {
  const practice = m.fakeCloud.createPracticeCloud({ hardwareUid: m.fake.FAKE_UID, latencyMs: 0, scenario });
  const requests = [];
  const fetch = (url, init) => {
    const { pathname } = new URL(url);
    if (pathname.startsWith("/rest/v1/rpc/")) requests.push(pathname.slice("/rest/v1/rpc/".length));
    return practice.fetch(url, init);
  };
  const board = await m.fake.createFakeBoard({ cloud: practice, scenario, speed: 0 });
  const device = m.usb.createUsbSetup({ fetchPart: board.fetchPart, openLoader: board.openLoader, release: board.release, requestPort: board.requestPort, timing: FAST });
  const auth = m.supabase.createSupabaseLite({ anonKey: m.fakeCloud.PRACTICE_ANON_KEY, fetch, store: m.supabase.memoryStore(), url: m.fakeCloud.PRACTICE_URL });
  const cloud = m.cloud.createSetupCloud({ backend: auth, pollMs: 15, sleep: async () => undefined, timezone: () => "Europe/Amsterdam" });
  const runner = m.run.createSetupRunner({
    browserSupported: true,
    cloud,
    device,
    faultOf: m.usb.usbFaultOf,
    release: board.release,
    setTimer(fn, ms) {
      const handle = setTimeout(fn, Math.min(ms, 1500));
      handle.unref?.();
      return handle;
    },
  });
  auth.onAuthChange((change) => {
    if (change === "signed_in") runner.send({ type: "SIGNED_IN" });
    else runner.send({ expired: change === "expired", type: "SIGNED_OUT" });
  });
  const seen = [];
  runner.subscribe((snapshot) => {
    if (seen.at(-1) !== snapshot.state.name) seen.push(snapshot.state.name);
  });
  return { auth, board, practice, requests, runner, seen };
}

function until(runner, predicate, ms = 5000) {
  if (predicate(runner.snapshot())) return Promise.resolve(runner.snapshot());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      stop();
      const { state } = runner.snapshot();
      reject(new Error(`timed out in ${state.name} (${state.failure?.code ?? state.ctx.habitError?.code ?? ""})`));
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

async function toSignIn(flow) {
  flow.runner.start();
  await until(flow.runner, inState("plan_ready"));
  flow.runner.accept({ erase: false });
  await until(flow.runner, inState("signing_in"));
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
}

async function toNaming(flow) {
  await toSignIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  return until(flow.runner, inState("naming"));
}

const enterHabit = (flow, entry = GOOD) => flow.runner.send({ habit: entry, type: "HABIT_ENTERED" });

function dispose(flow) {
  flow.runner.cancel();
  flow.runner.dispose();
  // Ends a practice board that would keep joining.
  flow.board.unplug();
}

test("practice: a new board is claimed, named and finalized; the app would show it", async () => {
  const flow = await flowFor("ready");
  await toNaming(flow);
  const session = flow.practice.world.sessions[0];
  assert.equal(session.status, "claimed");
  assert.equal(session.finalizedAt, null, "the app hides the board until this step");
  enterHabit(flow, { ...GOOD, name: "" });
  assert.equal(flow.runner.snapshot().state.ctx.habitError.code, "name_missing");
  enterHabit(flow);
  const done = await until(flow.runner, inState("done"));
  assert.equal(done.state.ctx.habit.name, "Read");
  assert.deepEqual(flow.practice.world.habits[session.deviceId], { dailyMinimum: null, mode: "goal", name: "Read", weeklyTarget: 5 });
  assert.ok(session.finalizedAt !== null);
  // The board reported Simple at its claim: Goal is a mode change (the recipe
  // command carries the target), with the name and the time zone.
  assert.deepEqual(flow.practice.world.commands, [{ deviceId: session.deviceId, keys: ["name", "recipe", "timezone"] }]);
  assert.deepEqual(flow.seen.slice(-6), ["waiting_for_board", "checking_days", "naming", "saving_habit", "finalizing", "done"]);
  assert.deepEqual(flow.requests.slice(-3), ["update_active_habit_metadata_from_app", "mark_first_habit_created_for_email_lifecycle", "complete_device_onboarding_session"]);
  assert.equal(flow.practice.world.emailLifecycle.length, 1);
  assert.equal(flow.practice.world.emailLifecycle[0].p_device_id, session.deviceId);
  assert.equal(flow.practice.world.emailLifecycle[0].p_history_era, 1);
  assert.ok(!flow.requests.includes("cancel_device_onboarding_session"));
  dispose(flow);
});

test("practice: the save fails once; Try again saves and finishes", async () => {
  const flow = await flowFor("name_save_fails");
  await toNaming(flow);
  enterHabit(flow);
  const failed = await until(flow.runner, (s) => s.state.name === "naming" && s.state.ctx.habitError !== null);
  assert.equal(failed.state.ctx.habitError.code, "save_failed");
  assert.equal(flow.practice.world.sessions[0].finalizedAt, null);
  enterHabit(flow);
  await until(flow.runner, inState("done"));
  assert.deepEqual(flow.requests.filter((name) => name !== "create_device_onboarding_session" && name !== "bind_device_onboarding_session" && name !== "mark_device_onboarding_waiting"), [
    "update_active_habit_metadata_from_app",
    "update_active_habit_metadata_from_app",
    "mark_first_habit_created_for_email_lifecycle",
    "complete_device_onboarding_session",
  ]);
  dispose(flow);
});

test("practice: finishing fails once after the save; Try again only finishes", async () => {
  const flow = await flowFor("finalize_fails");
  await toNaming(flow);
  enterHabit(flow);
  const failed = await until(flow.runner, (s) => s.state.name === "naming" && s.state.ctx.habitError !== null);
  assert.equal(failed.state.ctx.habitError.code, "finalize_failed");
  assert.equal(failed.state.ctx.habitSaved, true);
  enterHabit(flow);
  await until(flow.runner, inState("done"));
  assert.equal(flow.requests.filter((name) => name === "update_active_habit_metadata_from_app").length, 1);
  assert.equal(flow.requests.filter((name) => name === "complete_device_onboarding_session").length, 2);
  assert.ok(flow.practice.world.sessions[0].finalizedAt !== null);
  dispose(flow);
});

test("practice: coming back to a board whose habit was never named finishes that setup", async () => {
  const flow = await flowFor("unfinished");
  await toSignIn(flow);
  const naming = await until(flow.runner, inState("naming"));
  assert.equal(naming.state.ctx.namingResumed, true);
  const earlier = flow.practice.world.sessions[0];
  assert.equal(naming.state.ctx.sessionId, earlier.id);
  assert.deepEqual(flow.seen.slice(-3), ["checking_account", "checking_days", "naming"]);
  enterHabit(flow);
  await until(flow.runner, inState("done"));
  assert.ok(earlier.finalizedAt !== null);
  assert.equal(flow.practice.world.sessions.length, 1, "no new session was started");
  assert.ok(flow.practice.world.habits[earlier.deviceId]);
  dispose(flow);
});

test("practice: signed in from the start, with another board unfinished: each step once and in order", async () => {
  const flow = await flowFor("another_unfinished");
  const steps = [];
  let previous = { labels: null, step: "Connect" };
  flow.runner.subscribe(({ state }) => {
    const { ctx, name } = state;
    const bar = m.pageRules.stepBar(name, { flow: ctx.flow, habit: ctx.habit, noBoard: ctx.path === null && name !== "choose_path", signInStep: ctx.signInStep, usbUnavailable: ctx.usbUnavailable }, previous);
    previous = { labels: bar.labels, step: bar.step };
    const line = `${bar.step}: ${bar.labels.join(", ")}`;
    if (steps.at(-1) !== line) steps.push(line);
  });
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  // Which board is on the desk is not known yet: the waiting habit comes first, "Not now" leaves it.
  await until(flow.runner, inState("naming"));
  flow.runner.send({ type: "SKIP_NAMING" });
  await until(flow.runner, (s) => s.state.name === "choose_path" && s.state.ctx.unfinished !== null);
  flow.seen.length = 0;
  steps.length = 0;
  flow.runner.start();
  await until(flow.runner, inState("plan_ready"));
  flow.runner.accept({ erase: false });
  await until(flow.runner, inState("choosing_wifi"));
  assert.ok(!flow.seen.includes("naming"), "straight to this board's Wi-Fi");
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  await until(flow.runner, inState("naming"));
  enterHabit(flow);
  await until(flow.runner, inState("done"));
  const all = "Connect, Check, Install, Wi-Fi, Habit, Done";
  assert.deepEqual(steps, all.split(", ").map((step) => `${step}: ${all}`));
  // The other board is still offered afterwards, on the first screen.
  assert.equal(flow.practice.world.sessions[0].finalizedAt, null);
  flow.runner.cancel();
  await until(flow.runner, (s) => s.state.name === "choose_path" && s.state.ctx.unfinished !== null);
  dispose(flow);
});

// The board got on the Wi-Fi late, and nothing on USB said so (seen on a real board, 2026-12-23).
test("practice: a board that joins late takes the page on to the habit by itself", async () => {
  const flow = await flowFor("late_join");
  await toSignIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  await until(flow.runner, (s) => s.state.ctx.boardEvent?.event === "wifi_failed");
  await until(flow.runner, inState("naming"), 8000);
  assert.equal(flow.practice.world.sessions.length, 1);
  assert.equal(flow.practice.world.sessions[0].status, "claimed");
  dispose(flow);
});

test("practice: Try again asks first; a board that has joined is not set up twice", async () => {
  const flow = await flowFor("cancel"); // joins for ever, as far as USB tells
  await toSignIn(flow);
  const wifi = await until(flow.runner, inState("choosing_wifi"));
  const { claimToken, hardwareUid, sessionId } = wifi.state.ctx;
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  await until(flow.runner, inState("waiting_for_board"));
  assert.deepEqual(flow.practice.redeem({ claimToken, hardwareUid, sessionId }), { kind: "claimed" });
  flow.runner.send({ type: "CHANGE_WIFI" });
  await until(flow.runner, inState("naming"));
  assert.deepEqual(flow.seen.slice(-4), ["waiting_for_board", "checking_claim", "checking_days", "naming"]);
  assert.equal(flow.practice.world.sessions.length, 1, "no second setup");
  dispose(flow);
});

test("practice: Try again with a board that has not joined starts a new setup, back at the Wi-Fi step", async () => {
  const flow = await flowFor("cancel");
  await toSignIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  await until(flow.runner, inState("waiting_for_board"));
  flow.runner.send({ type: "CHANGE_WIFI" });
  await until(flow.runner, inState("choosing_wifi"));
  assert.equal(flow.practice.world.sessions.length, 2);
  assert.equal(flow.runner.snapshot().state.ctx.boardEvent, null);
  dispose(flow);
});

test("after the page gave up: a late claim goes on, and Try again asks about every setup sent to this board", () => {
  const FIRST = "5e550000-0000-4000-8000-000000000001";
  const gaveUp = { ...at("failed", { hardwareUid: UID, sentSessions: [FIRST, SESSION], sessionId: SESSION, signedIn: true }), failure: { code: "no_result", retryTo: "creating_session" } };
  const late = reduce(gaveUp, { sessionId: FIRST, status: { lastError: null, status: "claimed" }, type: "SESSION_STATUS" }).state;
  assert.equal(late.name, "checking_days");
  assert.equal(late.ctx.sessionId, FIRST, "the setup that was claimed, not the newest");

  const asking = reduce(gaveUp, { type: "RETRY" });
  assert.equal(asking.state.name, "checking_claim");
  const { checkId } = asking.effects[0];
  assert.deepEqual(asking.effects, [{ checkId, sessionIds: [FIRST, SESSION], type: "findClaimed" }]);
  assert.equal(reduce(asking.state, { checkId, sessionId: FIRST, type: "CLAIMED_CHECKED" }).state.ctx.sessionId, FIRST);
  assert.equal(reduce(asking.state, { checkId, sessionId: null, type: "CLAIMED_CHECKED" }).state.name, "creating_session");
  assert.equal(reduce(asking.state, { checkId: checkId - 1, sessionId: null, type: "CLAIMED_CHECKED" }).state.name, "checking_claim", "an old answer");
  // No answer from the server: nothing is thrown away, Try again asks again.
  const offline = reduce(asking.state, { checkId, message: "HTTP 500", step: "claimed", type: "CLOUD_FAILED" }).state;
  assert.equal(offline.failure.code, "cloud_failed");
  assert.equal(reduce(offline, { type: "RETRY" }).state.name, "checking_claim");
  // A Wi-Fi change that got there late is done.
  assert.equal(reduce({ ...gaveUp, ctx: { ...gaveUp.ctx, flow: "recovery" } }, { status: { lastError: null, status: "claimed" }, type: "SESSION_STATUS" }).state.name, "done");
});

test("an earlier setup that was claimed: its days are asked for, also when a newer setup exists or failed", () => {
  const FIRST = "5e550000-0000-4000-8000-000000000001";
  const ctx = { hardwareUid: UID, sentSessions: [FIRST], sentTo: UID, signedIn: true };
  const claimed = { sessionId: FIRST, status: { lastError: null, status: "claimed" }, type: "SESSION_STATUS" };
  for (const sessionId of [SESSION, null]) {
    const gaveUp = { ...at("failed", { ...ctx, sessionId }), failure: { code: "no_result", retryTo: "creating_session" } };
    const result = reduce(gaveUp, claimed);
    assert.equal(result.state.name, "checking_days");
    assert.deepEqual(result.effects.map(({ sessionId: asked, type }) => [type, asked]), [["restoreDays", FIRST]]);
    assert.equal(result.state.ctx.sessionId, FIRST);
  }
});

test("another board plugged in: the first board's setups are forgotten; the same board keeps them", () => {
  const FIRST = "5e550000-0000-4000-8000-000000000001";
  const reading = at("reading_board", { accountChecked: true, hardwareUid: null, sentSessions: [FIRST], sentTo: UID, signedIn: true });
  const info = (hardware_uid) => ({ info: { firmware_version: "2.0.0", hardware_uid }, type: "INFO" });
  const readBoard = (event) => reduce(reduce(reading, event).state, { type: "TEST_ENDED" });
  const same = readBoard(info(UID));
  assert.equal(same.state.name, "checking_claim");
  const other = readBoard(info(UID.replace(/.$/, (last) => (last === "0" ? "1" : "0"))));
  assert.equal(other.state.name, "creating_session");
  assert.deepEqual(other.state.ctx.sentSessions, []);
});

test("the watch also reports an earlier setup of this board that was claimed after all", async () => {
  const FIRST = "5e550000-0000-4000-8000-000000000001";
  const backend = {
    isSignedIn: () => true,
    select: async (_table, query) => (query.id.startsWith("in.") ? [{ finalized_at: null, id: FIRST }] : [{ expires_at: null, last_error: null, status: "awaiting_cloud" }]),
  };
  const cloud = m.cloud.createSetupCloud({ backend, pollMs: 5 });
  const said = [];
  await new Promise((resolve) => {
    cloud.watchSession(SESSION, (status, id) => {
      said.push([status.status, id]);
      if (id) resolve();
    }, [FIRST]);
  });
  assert.deepEqual(said, [["awaiting_cloud", undefined], ["claimed", FIRST]]);
});

test("practice: Not now on the offered habit of the plugged-in board goes back to the first screen, not to a Wi-Fi change", async () => {
  const flow = await flowFor("unfinished");
  await toSignIn(flow);
  const naming = await until(flow.runner, inState("naming"));
  // The board waiting is the one plugged in.
  assert.equal(naming.state.ctx.namingBoardUid, naming.state.ctx.hardwareUid);
  flow.runner.send({ type: "SKIP_NAMING" });
  // The first screen offers the habit again; nothing else is set up on that board.
  const first = await until(flow.runner, (s) => s.state.name === "choose_path" && s.state.ctx.unfinished !== null);
  assert.equal(first.state.ctx.unfinished.sessionId, flow.practice.world.sessions[0].id);
  assert.equal(first.state.ctx.hardwareUid, null);
  assert.equal(flow.practice.world.sessions[0].finalizedAt, null);
  flow.runner.send({ type: "RESUME_NAMING" });
  await until(flow.runner, inState("naming"));
  enterHabit(flow);
  await until(flow.runner, inState("done"));
  assert.ok(flow.practice.world.sessions[0].finalizedAt !== null);
  dispose(flow);
});

test("Not now on the offered habit of the plugged-in board closes the link and goes to the first screen", () => {
  const base = m.machine.initialSetupState({ signedIn: true });
  const naming = {
    ...base,
    ctx: { ...base.ctx, hardwareUid: "AK_PLUGGED", namingBoardUid: "AK_PLUGGED", namingResumed: true, path: "usb", sessionId: "s-old" },
    name: "naming",
  };
  const next = m.machine.reduce(naming, { type: "SKIP_NAMING" });
  assert.equal(next.state.name, "choose_path");
  assert.deepEqual(next.effects, [{ type: "close" }]);
});

test("the practice scenarios for the habit step are offered on the page", () => {
  for (const scenario of ["name_save_fails", "finalize_fails", "unfinished", "another_unfinished", "no_longer_owned", "save_sign_in_expires", "no_simple"]) assert.ok(m.fake.FAKE_SCENARIOS.includes(scenario));
  for (const name of ["naming", "saving_habit", "finalizing"]) assert.equal(m.pageRules.holdsPage(name), true);
  assert.equal(m.pageRules.holdsPage("done"), false);
});

// --- Review fixes (9492b16) --------------------------------------------------------------

test("time zone: the browser's zone is resolved as the app resolves the phone's", () => {
  const zone = m.cloud.boardTimezone;
  const winter = new Date("2026-01-15T12:00:00Z");
  const summer = new Date("2026-07-15T12:00:00Z");
  // A zone the firmware knows is sent as it is.
  assert.equal(zone("Europe/Kyiv", winter), "Europe/Kyiv");
  assert.equal(zone("America/New_York", summer), "America/New_York");
  // A real zone the firmware does not know: its offset now, in the fixed form
  // the firmware parses (DST decides which).
  assert.equal(zone("Europe/London", winter), "UTC+00:00");
  assert.equal(zone("Europe/London", summer), "UTC+01:00");
  assert.equal(zone("Asia/Kolkata", winter), "UTC+05:30");
  // Unknown or missing: UTC, never the firmware's Pacific default.
  assert.equal(zone("Mars/Olympus_Mons", winter), "UTC");
  assert.equal(zone(null, winter), "UTC");
  assert.equal(zone("Etc/UTC", winter), "UTC");
});

test("time zone: the same resolved value goes into the new session and into the habit save", async () => {
  const calls = [];
  const backend = {
    isSignedIn: () => true,
    refreshAuth: async () => undefined,
    async rpc(name, args) {
      calls.push({ args, name });
      if (name === "create_device_onboarding_session") return [{ claim_token: "tok", id: SESSION }];
      return {};
    },
    async select(table) {
      if (table === "device_onboarding_sessions") return [{ device_id: DEVICE, flow_kind: "onboarding", status: "claimed" }];
      return [];
    },
  };
  const now = Date.parse("2026-07-15T12:00:00Z");
  const cloud = m.cloud.createSetupCloud({ backend, now: () => now, timezone: () => "Europe/London" });
  await cloud.createSession("onboarding");
  await cloud.saveHabit(SESSION, { name: "y", weeklyTarget: 3 });
  assert.equal(calls.find((c) => c.name === "create_device_onboarding_session").args.p_bootstrap_timezone, "UTC+01:00");
  assert.deepEqual(calls.find((c) => c.name === "update_active_habit_metadata_from_app").args.p_settings_patch, { recipe_id: "weekly_goal", timezone: "UTC+01:00" });
});

test("the email lifecycle mark is best effort: a failure neither blocks the save nor surfaces", async () => {
  const sent = [];
  const backend = {
    isSignedIn: () => true,
    refreshAuth: async () => undefined,
    async rpc(name, args) {
      sent.push({ args, name });
      if (name === "mark_first_habit_created_for_email_lifecycle") throw Object.assign(new Error("Could not find the function"), { status: 404 });
      return null; // no receipt: the device id from the session row, nulls for the rest
    },
    select: async () => [{ device_id: DEVICE, flow_kind: "onboarding", status: "claimed" }],
  };
  const cloud = m.cloud.createSetupCloud({ backend });
  assert.deepEqual(await cloud.saveHabit(SESSION, { name: "y", weeklyTarget: 3 }), { deviceId: DEVICE });
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], { args: { p_device_id: DEVICE, p_habit_started_on_local: null, p_history_era: null }, name: "mark_first_habit_created_for_email_lifecycle" });
});

test("another board's unfinished setup never interrupts the board that is plugged in", () => {
  const OTHER_UID = "AK_FEDCBA9876543210FEDCBA98";
  const checking = reduce(at("signing_in", { hardwareUid: UID, signedIn: false }), { type: "SIGNED_IN" }).state;
  const next = reduce(checking, { setup: { deviceId: DEVICE, hardwareUid: OTHER_UID, sessionId: OTHER_SESSION }, type: "UNFINISHED" });
  assert.equal(next.state.name, "creating_session", "on to this board's Wi-Fi");
  assert.equal(next.state.ctx.namingResumed, false);
  // This board, erased since its earlier setup: it needs its Wi-Fi again.
  const mine = { setup: { deviceId: DEVICE, hardwareUid: UID, sessionId: OTHER_SESSION }, type: "UNFINISHED" };
  assert.equal(reduce(checking, mine).state.name, "creating_session");
  // This board, on its Wi-Fi already: only the habit is left, then done.
  let same = { ...checking, ctx: { ...checking.ctx, flow: "recovery" } };
  for (const event of [mine, { restored: false, sessionId: OTHER_SESSION, type: "DAYS_CHECKED" }, { habit: GOOD, type: "HABIT_ENTERED" }, { sessionId: OTHER_SESSION, type: "HABIT_SAVED" }, { sessionId: OTHER_SESSION, type: "SESSION_FINALIZED" }]) same = reduce(same, event).state;
  assert.equal(same.name, "done");
  // No board plugged in (resumed from the first screen): done.
  const offered = reduce(reduce(m.machine.initialSetupState(), { type: "SIGNED_IN" }).state, { checkId: 1, setup: { deviceId: DEVICE, hardwareUid: OTHER_UID, sessionId: OTHER_SESSION }, type: "UNFINISHED" }).state;
  let alone = noDaysToChoose(reduce(offered, { type: "RESUME_NAMING" }).state);
  for (const event of [{ habit: GOOD, type: "HABIT_ENTERED" }, { sessionId: OTHER_SESSION, type: "HABIT_SAVED" }, { sessionId: OTHER_SESSION, type: "SESSION_FINALIZED" }]) alone = reduce(alone, event).state;
  assert.equal(alone.name, "done");
});

test("a board no longer owned: never offered, and a refusal is final with a way on", async () => {
  // The devices read is owner-only: a session whose board is not in it is skipped.
  const rows = [
    { device_id: "d0000000-0000-4000-8000-000000000999", finalized_at: null, flow_kind: "onboarding", id: OTHER_SESSION },
    { device_id: DEVICE, finalized_at: null, flow_kind: "onboarding", id: SESSION },
  ];
  assert.deepEqual(m.cloud.unfinishedSetupFromRows(rows, new Map([[DEVICE, UID]])), { deviceId: DEVICE, hardwareUid: UID, sessionId: SESSION });
  assert.equal(m.cloud.unfinishedSetupFromRows(rows, new Map()), null);
  // For the plugged-in board: its own setup, also when another board's is newer.
  const both = new Map([[DEVICE, UID], ["d0000000-0000-4000-8000-000000000999", "AK_NEWER"]]);
  assert.equal(m.cloud.unfinishedSetupFromRows(rows, both).hardwareUid, "AK_NEWER");
  assert.equal(m.cloud.unfinishedSetupFromRows(rows, both, UID).sessionId, SESSION);
  assert.equal(m.cloud.unfinishedSetupFromRows(rows, both, "AK_NOT_THERE"), null);
  // The RPCs' owner and session refusals become final reasons.
  const refusing = (message) => ({
    isSignedIn: () => true,
    refreshAuth: async () => undefined,
    rpc: async () => {
      throw Object.assign(new Error(message), { code: "P0001", status: 400 });
    },
    select: async () => [{ device_id: DEVICE, flow_kind: "onboarding", status: "claimed" }],
  });
  const h = { name: "y", weeklyTarget: 3 };
  await assert.rejects(m.cloud.createSetupCloud({ backend: refusing("Only the owner can update habit metadata for this device.") }).saveHabit(SESSION, h), (e) => e.reason === "not_owner");
  await assert.rejects(m.cloud.createSetupCloud({ backend: refusing("Only claimed onboarding sessions can be finalized.") }).finalizeSession(SESSION), (e) => e.reason === "session_gone");
  await assert.rejects(m.cloud.createSetupCloud({ backend: refusing("upstream request timeout") }).saveHabit(SESSION, h), (e) => e.reason === undefined);

  // The reducer: final, no retry, "Continue without it".
  const saving = at("saving_habit", { habit: GOOD, sessionId: SESSION });
  const refused = reduce(saving, { message: "Only the owner…", reason: "not_owner", sessionId: SESSION, step: "save_habit", type: "CLOUD_FAILED" }).state;
  assert.equal(refused.name, "naming");
  assert.equal(refused.ctx.habitError.code, "not_owner");
  assert.deepEqual(reduce(refused, { habit: GOOD, type: "HABIT_ENTERED" }).effects, [], "no Try again");
  // This board's own step: on to done without a habit (the app names it).
  const own = reduce(refused, { type: "SKIP_NAMING" }).state;
  assert.equal(own.name, "done");
  assert.equal(own.ctx.habit, null);
  assert.equal(own.ctx.habitError.code, "not_owner", "the done screen says why");
  // A resumed one: back to the first screen, not offered again.
  const resumed = reduce({ ...refused, ctx: { ...refused.ctx, hardwareUid: null, namingResumed: true } }, { type: "SKIP_NAMING" }).state;
  assert.equal(resumed.name, "choose_path");
  assert.equal(resumed.ctx.unfinished, null);
  assert.equal(m.copy.habitSaveMessage("not_owner").includes("internet"), false);
});

test("practice: an old board given away is not offered; this one leaving the account ends the habit step plainly", async () => {
  const flow = await flowFor("no_longer_owned");
  await toSignIn(flow);
  await until(flow.runner, inState("choosing_wifi"));
  assert.ok(!flow.seen.includes("naming"), "the given-away board was not offered");
  flow.runner.send({ password: "correct horse battery", ssid: "Home", type: "WIFI_ENTERED" });
  await until(flow.runner, inState("naming"));
  enterHabit(flow);
  const refused = await until(flow.runner, (s) => s.state.name === "naming" && s.state.ctx.habitError !== null);
  assert.equal(refused.state.ctx.habitError.code, "not_owner");
  flow.runner.send({ type: "SKIP_NAMING" });
  await until(flow.runner, inState("done"));
  assert.equal(flow.practice.world.emailLifecycle.length, 0);
  dispose(flow);
});

test("practice: the sign-in lapses at the save; signing in again finds the setup and finishes it", async () => {
  const flow = await flowFor("save_sign_in_expires");
  await toNaming(flow);
  const sessionId = flow.runner.snapshot().state.ctx.sessionId;
  enterHabit(flow);
  const again = await until(flow.runner, inState("signing_in"));
  assert.equal(again.state.ctx.authNotice, "expired");
  assert.equal(again.state.ctx.habit, null);
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  const naming = await until(flow.runner, inState("naming"));
  assert.equal(naming.state.ctx.sessionId, sessionId);
  assert.equal(naming.state.ctx.namingBoardUid, m.fake.FAKE_UID);
  enterHabit(flow);
  const done = await until(flow.runner, inState("done"));
  assert.equal(done.state.ctx.habit.name, "Read");
  assert.ok(flow.practice.world.sessions.find((s) => s.id === sessionId).finalizedAt !== null);
  dispose(flow);
});

test("no Web Serial: sign-in and the habit step still work; the USB parts stay unavailable", () => {
  const start = m.machine.initialSetupState();
  const unsupported = reduce(start, { browserSupported: false, path: "usb", release: null, type: "START" }).state;
  assert.equal(unsupported.name, "unsupported_browser");
  assert.equal(unsupported.ctx.usbUnavailable, true);
  assert.equal(reduce(unsupported, { browserSupported: true, path: "usb", release: null, type: "START" }).state.name, "unsupported_browser");
  const signingIn = reduce(unsupported, { type: "SIGN_IN_TO_FINISH" }).state;
  assert.equal(signingIn.name, "signing_in");
  // Start over from sign-in: back to the same message.
  assert.equal(reduce(signingIn, { type: "CANCEL" }).state.name, "unsupported_browser");
  const checking = reduce(signingIn, { type: "SIGNED_IN" });
  assert.equal(checking.state.name, "checking_account");
  // Nothing to finish: back to the message, checked.
  const nothing = reduce(checking.state, { checkId: checking.state.ctx.accountCheckId, setup: null, type: "UNFINISHED" }).state;
  assert.equal(nothing.name, "unsupported_browser");
  assert.equal(nothing.ctx.accountChecked, true);
  // A setup to finish: named and finished without a board.
  let state = noDaysToChoose(reduce(checking.state, { checkId: checking.state.ctx.accountCheckId, setup: { deviceId: DEVICE, hardwareUid: UID, sessionId: SESSION }, type: "UNFINISHED" }).state);
  assert.equal(state.name, "naming");
  for (const event of [{ habit: GOOD, type: "HABIT_ENTERED" }, { sessionId: SESSION, type: "HABIT_SAVED" }, { sessionId: SESSION, type: "SESSION_FINALIZED" }]) state = reduce(state, event).state;
  assert.equal(state.name, "done");
  // Loaded signed in: the message screen checks the account and goes to it.
  const loaded = reduce(unsupported, { type: "SIGNED_IN" });
  assert.deepEqual(loaded.effects, [{ checkId: loaded.state.ctx.accountCheckId, type: "findUnfinished" }]);
  const offer = reduce(loaded.state, { checkId: loaded.state.ctx.accountCheckId, setup: { deviceId: DEVICE, sessionId: SESSION }, type: "UNFINISHED" }).state;
  const named = noDaysToChoose(offer);
  assert.equal(named.name, "naming");
  // Not now there: back to the message with the offer kept.
  const back = reduce(named, { type: "SKIP_NAMING" }).state;
  assert.equal(back.name, "unsupported_browser");
  assert.equal(back.ctx.unfinished.sessionId, SESSION);
});

test("cloud failures match their step; an account check from before a sign-out is dropped", () => {
  // A find failure landing mid-save or mid-finalize is not a save failure.
  for (const name of ["saving_habit", "finalizing"]) {
    const s = at(name, { habit: GOOD, sessionId: SESSION });
    assert.equal(reduce(s, { message: "HTTP 500", step: "find", type: "CLOUD_FAILED" }).state.name, name);
  }
  assert.equal(reduce(at("saving_habit", { sessionId: SESSION }), { sessionId: SESSION, step: "finalize", type: "CLOUD_FAILED" }).state.name, "saving_habit");
  assert.equal(reduce(at("finalizing", { sessionId: SESSION }), { sessionId: SESSION, step: "save_habit", type: "CLOUD_FAILED" }).state.name, "finalizing");

  // Account A's check, then a sign-out and account B's sign-in on the first screen.
  const a = reduce(m.machine.initialSetupState(), { type: "SIGNED_IN" });
  const checkA = a.effects[0].checkId;
  const out = reduce(a.state, { type: "SIGNED_OUT" }).state;
  const b = reduce(out, { type: "SIGNED_IN" });
  const checkB = b.effects[0].checkId;
  assert.notEqual(checkA, checkB);
  const late = reduce(b.state, { checkId: checkA, setup: { deviceId: DEVICE, sessionId: SESSION }, type: "UNFINISHED" }).state;
  assert.equal(late.ctx.unfinished, null, "A's setup is never shown to B");
  assert.equal(late.ctx.accountChecked, false);
  assert.equal(reduce(b.state, { checkId: checkA, message: "x", step: "find", type: "CLOUD_FAILED" }).state.ctx.accountChecked, false);
  const current = reduce(b.state, { checkId: checkB, setup: null, type: "UNFINISHED" }).state;
  assert.equal(current.ctx.accountChecked, true);
  // The same in checking_account: an answer for the old sign-in does not start naming.
  const checking = reduce(at("signing_in", { hardwareUid: UID, signedIn: false }), { type: "SIGNED_IN" }).state;
  assert.equal(reduce(checking, { checkId: checking.ctx.accountCheckId - 1, setup: { deviceId: DEVICE, sessionId: SESSION }, type: "UNFINISHED" }).state.name, "checking_account");
});

// --- Modes: Simple and Goal (board recipes, Contract v1) ---------------------------------

test("modes: Simple saves no goal, Goal saves its days, Skip for now saves the board's defaults", () => {
  const naming = at("naming", { sessionId: SESSION });
  const simple = reduce(naming, { habit: SIMPLE, type: "HABIT_ENTERED" });
  assert.deepEqual(simple.effects, [{ habit: { name: "Day one", weeklyTarget: null }, sessionId: SESSION, type: "saveHabit" }]);
  const goal = reduce(naming, { habit: { mode: "goal", name: "Run", weeklyTarget: 4 }, type: "HABIT_ENTERED" });
  assert.deepEqual(goal.effects, [{ habit: { name: "Run", weeklyTarget: 4 }, sessionId: SESSION, type: "saveHabit" }]);
  // Skip for now: the suggested habit, then finalize as usual.
  const skip = reduce(naming, { type: "KEEP_DEFAULTS" });
  assert.equal(skip.state.name, "saving_habit");
  assert.deepEqual(skip.effects, [{ habit: { name: "Main habit", weeklyTarget: 3 }, sessionId: SESSION, type: "saveHabit" }]);
  const finalizing = reduce(skip.state, { deviceId: DEVICE, sessionId: SESSION, type: "HABIT_SAVED" });
  assert.deepEqual(finalizing.effects, [{ sessionId: SESSION, type: "finalizeSession" }]);
  const done = reduce(finalizing.state, { sessionId: SESSION, type: "SESSION_FINALIZED" }).state;
  assert.equal(done.name, "done");
  assert.deepEqual(done.ctx.habit, { name: "Main habit", weeklyTarget: 3 });
  // Saved, finishing failed: Skip again only finalizes.
  const failed = reduce(finalizing.state, { sessionId: SESSION, step: "finalize", type: "CLOUD_FAILED" }).state;
  assert.deepEqual(reduce(failed, { type: "KEEP_DEFAULTS" }).effects, [{ sessionId: SESSION, type: "finalizeSession" }]);
  // Not while saving, and not after a final refusal.
  assert.deepEqual(reduce(skip.state, { type: "KEEP_DEFAULTS" }).effects, []);
  const refused = reduce(skip.state, { reason: "not_owner", sessionId: SESSION, step: "save_habit", type: "CLOUD_FAILED" }).state;
  assert.deepEqual(reduce(refused, { type: "KEEP_DEFAULTS" }).effects, []);
  // The done screen's words for each mode.
  assert.equal(m.copy.habitModeLine(null), "Simple");
  assert.equal(m.copy.habitModeLine(1), "Goal, 1 day a week");
  assert.equal(m.copy.habitModeLine(3), "Goal, 3 days a week");
});

test("modes: Simple refused (old firmware) offers Goal; Skip then finishes with Goal, 3 days", () => {
  const saving = reduce(at("naming", { sessionId: SESSION }), { habit: SIMPLE, type: "HABIT_ENTERED" }).state;
  const refused = reduce(saving, { message: "This board's firmware cannot use Simple yet.", reason: "simple_unsupported", sessionId: SESSION, step: "save_habit", type: "CLOUD_FAILED" }).state;
  assert.equal(refused.name, "naming");
  assert.deepEqual(refused.ctx.habitError, { code: "simple_unsupported", field: "mode", message: "This board's firmware cannot use Simple yet." });
  assert.equal(refused.ctx.simpleUnsupported, true);
  // Not final: Goal saves.
  const goal = reduce(refused, { habit: { mode: "goal", name: "Day one", weeklyTarget: 5 }, type: "HABIT_ENTERED" });
  assert.deepEqual(goal.effects, [{ habit: { name: "Day one", weeklyTarget: 5 }, sessionId: SESSION, type: "saveHabit" }]);
  // Skip for now on such a board: Goal with the default days.
  assert.deepEqual(reduce(refused, { type: "KEEP_DEFAULTS" }).effects, [{ habit: { name: "Main habit", weeklyTarget: 3 }, sessionId: SESSION, type: "saveHabit" }]);
  // The words: plain, and they point at Goal.
  assert.match(m.copy.habitSaveMessage("simple_unsupported"), /Simple/);
  assert.match(m.copy.habitSaveMessage("simple_unsupported"), /Goal/);
  // The flag belongs to that board: a resumed setup starts without it.
  const resumed = reduce(reduce(at("signing_in", { signedIn: false, simpleUnsupported: true }), { type: "SIGNED_IN" }).state, { setup: { deviceId: DEVICE, sessionId: OTHER_SESSION }, type: "UNFINISHED" }).state;
  assert.equal(resumed.ctx.simpleUnsupported, false);
  // A finalize failure is never read as a Simple refusal.
  const finalizing = at("finalizing", { habit: { name: "Day one", weeklyTarget: null }, habitSaved: true, sessionId: SESSION });
  assert.equal(reduce(finalizing, { reason: "simple_unsupported", sessionId: SESSION, step: "finalize", type: "CLOUD_FAILED" }).state.ctx.habitError.code, "finalize_failed");
});

test("modes: the cloud sends null for Simple; a Simple refusal is simple_unsupported, nothing else is", async () => {
  const calls = [];
  const backend = (fail = null) => ({
    isSignedIn: () => true,
    refreshAuth: async () => undefined,
    async rpc(name, args) {
      calls.push({ args, name });
      if (fail && name === "update_active_habit_metadata_from_app") throw Object.assign(new Error(fail.message), { code: "P0001", status: fail.status ?? 400 });
      return {};
    },
    select: async () => [{ device_id: DEVICE, flow_kind: "onboarding", status: "claimed" }],
  });
  await m.cloud.createSetupCloud({ backend: backend(), timezone: () => "Europe/Kyiv" }).saveHabit(SESSION, { name: "Day one", weeklyTarget: null });
  assert.deepEqual(calls[0].args, { p_daily_minimum: null, p_device_id: DEVICE, p_habit_name: "Day one", p_settings_patch: { recipe_id: "simple", timezone: "Europe/Kyiv" }, p_weekly_target: null });
  const simple = { name: "Day one", weeklyTarget: null };
  // The modes SQL's exact refusal, and the pre-modes SQL's refusal of a null target.
  for (const message of ["This board needs a firmware update before it can use Simple.", "Weekly target must be between 1 and 7."]) {
    await assert.rejects(m.cloud.createSetupCloud({ backend: backend({ message }) }).saveHabit(SESSION, simple), (e) => e.reason === "simple_unsupported", message);
  }
  // Other words that mention Simple or the recipe are not this refusal.
  for (const message of ["This board's firmware cannot use Simple yet.", "recipe_unsupported", "settings_patch.recipe_id must be simple or weekly_goal."]) {
    await assert.rejects(m.cloud.createSetupCloud({ backend: backend({ message }) }).saveHabit(SESSION, simple), (e) => e.reason === undefined, message);
  }
  // A Goal save refused with the same words is not about Simple; nor is a 5xx.
  await assert.rejects(m.cloud.createSetupCloud({ backend: backend({ message: "Weekly target must be between 1 and 7." }) }).saveHabit(SESSION, { name: "x", weeklyTarget: 3 }), (e) => e.reason === undefined);
  await assert.rejects(m.cloud.createSetupCloud({ backend: backend({ message: "simple upstream timeout", status: 503 }) }).saveHabit(SESSION, simple), (e) => e.reason === undefined);
  // The owner refusal still wins.
  await assert.rejects(m.cloud.createSetupCloud({ backend: backend({ message: "Only the owner can update habit metadata for this device." }) }).saveHabit(SESSION, simple), (e) => e.reason === "not_owner");
});

test("practice: keeping Simple and Day one queues only the time zone; the answer's mode is shown", async () => {
  const flow = await flowFor("ready");
  await toNaming(flow);
  assert.deepEqual(flow.board.world.recipe, { engine: 1, id: "simple" }, "a fresh board reports Simple");
  const session = flow.practice.world.sessions[0];
  const device = flow.practice.world.devices.find((d) => d.id === session.deviceId);
  assert.equal(device.recipeId, "simple");
  enterHabit(flow, { mode: "simple", name: "Day one", weeklyTarget: 3 });
  const done = await until(flow.runner, inState("done"));
  assert.deepEqual(done.state.ctx.habit, { name: "Day one", weeklyTarget: null });
  assert.deepEqual(flow.practice.world.habits[session.deviceId], { dailyMinimum: null, mode: "simple", name: "Day one", weeklyTarget: null });
  // The board already runs Day one in Simple: only the time zone goes to it.
  assert.deepEqual(flow.practice.world.commands, [{ deviceId: session.deviceId, keys: ["timezone"] }]);
  assert.deepEqual(done.state.ctx.savedMode, { weeklyTarget: null }, "from the answer's recipe_id");
  assert.equal(device.weeklyTarget, 5, "the remembered goal stays");
  assert.ok(session.finalizedAt !== null);
  dispose(flow);
});

test("practice: Goal with 4 days; Skip for now on another board finishes with the defaults", async () => {
  const goal = await flowFor("ready");
  await toNaming(goal);
  enterHabit(goal, { mode: "goal", name: "Run", weeklyTarget: 4 });
  await until(goal.runner, inState("done"));
  const goalDevice = goal.practice.world.sessions[0].deviceId;
  assert.deepEqual(goal.practice.world.habits[goalDevice], { dailyMinimum: null, mode: "goal", name: "Run", weeklyTarget: 4 });
  assert.equal(goal.practice.world.devices[0].recipeId, "weekly_goal");
  dispose(goal);

  const skip = await flowFor("ready");
  await toNaming(skip);
  skip.runner.send({ type: "KEEP_DEFAULTS" });
  const done = await until(skip.runner, inState("done"));
  assert.deepEqual(done.state.ctx.habit, { name: "Main habit", weeklyTarget: 3 });
  const session = skip.practice.world.sessions[0];
  assert.deepEqual(skip.practice.world.habits[session.deviceId], { dailyMinimum: null, mode: "goal", name: "Main habit", weeklyTarget: 3 });
  assert.ok(session.finalizedAt !== null, "skipping still finishes the setup: the app shows the board");
  assert.equal(skip.practice.world.emailLifecycle.length, 1);
  dispose(skip);
});

test("practice: a board without modes refuses Simple; Goal finishes it, and so does Skip", async () => {
  for (const way of ["goal", "skip"]) {
    const flow = await flowFor("no_simple");
    await toNaming(flow);
    assert.deepEqual(flow.board.world.recipe, { engine: 0, id: "weekly_goal" });
    enterHabit(flow, { mode: "simple", name: "Day one", weeklyTarget: 3 });
    const refused = await until(flow.runner, (s) => s.state.name === "naming" && s.state.ctx.habitError !== null);
    assert.equal(refused.state.ctx.habitError.code, "simple_unsupported");
    const session = flow.practice.world.sessions[0];
    assert.equal(flow.practice.world.habits[session.deviceId], undefined, "nothing saved");
    assert.equal(session.finalizedAt, null);
    if (way === "goal") enterHabit(flow, { mode: "goal", name: "Day one", weeklyTarget: 2 });
    else flow.runner.send({ type: "KEEP_DEFAULTS" });
    await until(flow.runner, inState("done"));
    assert.deepEqual(flow.practice.world.habits[session.deviceId], { dailyMinimum: null, mode: "goal", name: way === "goal" ? "Day one" : "Main habit", weeklyTarget: way === "goal" ? 2 : 3 });
    assert.ok(session.finalizedAt !== null);
    dispose(flow);
  }
});

test("practice: a resumed setup picks a mode too; Simple on a board set up before modes is a mode change", async () => {
  const flow = await flowFor("unfinished");
  await toSignIn(flow);
  const naming = await until(flow.runner, inState("naming"));
  assert.equal(naming.state.ctx.namingResumed, true);
  enterHabit(flow, { mode: "simple", name: "Walk", weeklyTarget: 3 });
  await until(flow.runner, inState("done"));
  const earlier = flow.practice.world.sessions[0];
  assert.deepEqual(flow.practice.world.habits[earlier.deviceId], { dailyMinimum: null, mode: "simple", name: "Walk", weeklyTarget: null });
  assert.deepEqual(flow.practice.world.commands.at(-1).keys, ["name", "recipe", "timezone"]);
  assert.ok(earlier.finalizedAt !== null);
  dispose(flow);
});

test("cloud as built: recipe_id picks the mode, the answer's recipe_id is what the done screen shows", async () => {
  // The save's answer: recipe_id and the (remembered) weekly_target.
  const answering = (answer) => ({
    isSignedIn: () => true,
    refreshAuth: async () => undefined,
    rpc: async (name) => (name === "update_active_habit_metadata_from_app" ? answer : {}),
    select: async () => [{ device_id: DEVICE, flow_kind: "onboarding", status: "claimed" }],
  });
  const save = (answer, habit) => m.cloud.createSetupCloud({ backend: answering(answer) }).saveHabit(SESSION, habit);
  assert.deepEqual(await save({ recipe_command_id: null, recipe_id: "simple", weekly_target: 5 }, { name: "a", weeklyTarget: null }), { deviceId: DEVICE, saved: { weeklyTarget: null } });
  assert.deepEqual(await save({ recipe_id: "weekly_goal", weekly_target: 4 }, { name: "a", weeklyTarget: 4 }), { deviceId: DEVICE, saved: { weeklyTarget: 4 } });
  // An older answer without recipe_id: the page shows what it sent.
  assert.deepEqual(await save({ weekly_target: 4 }, { name: "a", weeklyTarget: 4 }), { deviceId: DEVICE });
  assert.deepEqual(await save({ recipe_id: "other" }, { name: "a", weeklyTarget: null }), { deviceId: DEVICE });

  // The reducer keeps it for the done screen, and forgets it on the next save.
  const saving = reduce(at("naming", { sessionId: SESSION }), { habit: GOOD, type: "HABIT_ENTERED" }).state;
  const finalizing = reduce(saving, { saved: { weeklyTarget: 5 }, sessionId: SESSION, type: "HABIT_SAVED" }).state;
  assert.deepEqual(finalizing.ctx.savedMode, { weeklyTarget: 5 });
  const failed = reduce(finalizing, { sessionId: SESSION, step: "finalize", type: "CLOUD_FAILED" }).state;
  assert.equal(reduce(failed, { habit: SIMPLE, type: "HABIT_ENTERED" }).state.ctx.savedMode, null);

  // The practice cloud as built: 1..7 alone keeps the mode; recipe_id switches it.
  const practice = m.fakeCloud.createPracticeCloud({ hardwareUid: m.fake.FAKE_UID, latencyMs: 0, scenario: "unfinished" });
  const signIn = m.supabase.createSupabaseLite({ anonKey: m.fakeCloud.PRACTICE_ANON_KEY, fetch: practice.fetch, store: m.supabase.memoryStore(), url: m.fakeCloud.PRACTICE_URL });
  await signIn.requestCode("you@example.com");
  await signIn.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  const device = practice.world.devices[0];
  device.recipeId = "simple";
  const rpc = (args) => signIn.rpc("update_active_habit_metadata_from_app", { p_daily_minimum: null, p_device_id: device.id, p_habit_name: "Day one", ...args });
  const kept = await rpc({ p_settings_patch: {}, p_weekly_target: 4 });
  assert.equal(kept.recipe_id, "simple", "an old app's rename does not end Simple");
  assert.equal(kept.recipe_command_id, null);
  const goal = await rpc({ p_settings_patch: { recipe_id: "weekly_goal" }, p_weekly_target: 4 });
  assert.equal(goal.recipe_id, "weekly_goal");
  assert.ok(goal.recipe_command_id);
  assert.equal(goal.weekly_target, 4);
  const simple = await rpc({ p_settings_patch: { recipe_id: "simple" }, p_weekly_target: null });
  assert.equal(simple.recipe_id, "simple");
  assert.equal(simple.weekly_target, 4, "the remembered goal, never null");
});

// --- The name others see ------------------------------------------------------------

test("first and last name: both or neither, 40 characters together", () => {
  const { checkNames } = m.communityRules;
  assert.deepEqual(checkNames(" Ann ", "de  Vries"), { first: "Ann", last: "de Vries", ok: true, shown: "Ann de Vries" });
  assert.equal(checkNames(" ", "").shown, null);
  assert.equal(checkNames("Ann", " ").problem, "missingLast");
  assert.equal(checkNames("", "Vries").problem, "missingFirst");
  assert.equal(checkNames("A".repeat(20), "B".repeat(19)).ok, true);
  assert.equal(checkNames("A".repeat(20), "B".repeat(20)).problem, "tooLong");
});

test("showing a board: a refused name is not taken for a failure", () => {
  const { shownOutcome } = m.pageRules;
  assert.equal(shownOutcome({ status: "ok" }), "shown");
  assert.equal(shownOutcome({ status: "display_name_invalid" }), "refused");
  assert.equal(shownOutcome({ status: "display_name_unavailable" }), "refused");
  assert.equal(shownOutcome({ status: "rate_limited" }), "tooMany");
  assert.equal(shownOutcome({ status: "unavailable" }), "failed");
  assert.equal(shownOutcome(null), "failed");
});

test("who sees the board is asked after a new habit or returned days, never otherwise", () => {
  const { asksShowing } = m.pageRules;
  const ctx = { daysRestored: false, habit: null, keptWifi: false, localAck: null };
  const habit = { name: "Read", weeklyTarget: 3 };
  assert.equal(asksShowing({ ctx: { ...ctx, habit }, name: "done" }), true);
  assert.equal(asksShowing({ ctx: { ...ctx, daysRestored: true }, name: "done" }), true);
  assert.equal(asksShowing({ ctx, name: "done" }), false, "a Wi-Fi change, or an end on a refusal");
  assert.equal(asksShowing({ ctx: { ...ctx, habit }, name: "naming" }), false, "the habit is saved first");
  assert.equal(asksShowing({ ctx: { ...ctx, habit, localAck: {} }, name: "done" }), false, "without an account");
  assert.equal(asksShowing({ ctx: { ...ctx, habit, keptWifi: true }, name: "done" }), false);
});

test("the question says what sharing means, and the step list that it is still open", () => {
  const { SHOWING, stepStatusWords } = m.copy;
  assert.equal(SHOWING.title, "Share your board?");
  assert.match(SHOWING.whatShared(false, false), /everyone on AddOne sees this and your photo/);
  assert.match(SHOWING.whatShared(true, false), /all your boards, your name and your photo/);
  assert.match(SHOWING.whatShared(false, true), /sees this with all its days, and your photo/);
  assert.match(SHOWING.whatShared(true, true), /all your boards with their days/);
  assert.match(SHOWING.whatPrivate(false), /only people you follow and friends you already share with/);
  const facts = { flashed: false, foundVersion: null, habitName: null, linkLost: false, plan: null, ssid: null };
  const words = (asking) => stepStatusWords(m.pageRules.stepStatus("Done", "done", "done", { ...facts, asking }).key, null);
  assert.equal(words(true), "One question");
  assert.equal(words(false), "All done");
});

test("a first idea for the username comes from the name and always fits the server's rule", () => {
  const { suggestUsername } = m.pageRules;
  const { validateHandle } = m.communityRules;
  assert.equal(suggestUsername("Alex", "Rivers"), "alexrivers");
  assert.equal(suggestUsername("Zo\u00eb", "de Vries"), "zoedevries");
  assert.equal(suggestUsername("Alex", "Rivers", 27), "alexrivers27");
  for (const [first, last, taken] of [["A".repeat(20), "B".repeat(19), 42], ["Jo", "O'Neil-Smith", null], ["Al", "B", null]]) {
    assert.equal(validateHandle(suggestUsername(first, last, taken)), null, `${first} ${last}`);
  }
  assert.equal(suggestUsername("\u674e", "\u96f7"), "", "nothing a username can hold: the person types one");
  assert.equal(suggestUsername("\u674e", "\u96f7", 27), "");
});

test("practice: a taken username is said, another one is saved", async () => {
  const flow = await flowFor("username_taken");
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  assert.equal(await flow.auth.saveOwnUsername("alexrivers"), null);
  assert.equal((await flow.auth.ownName()).username, "");
  assert.equal(await flow.auth.saveOwnUsername("alexrivers27"), "alexrivers27");
  assert.equal((await flow.auth.ownName()).username, "alexrivers27");
  assert.equal(await flow.auth.saveOwnUsername("another"), "alexrivers27", "one they chose elsewhere in the meantime is never replaced");
  dispose(flow);
});

const ASKED = { answered: false, boards: 1, needs_name: false, shown: false };
const OWN = { first: "Alex", last: "Rivers", shown: "Alex Rivers", username: "alexrivers" };
function account({ choice = ASKED, own = OWN, habits = [], share = { status: "ok" } }) {
  const answer = async (value) => {
    if (value instanceof Error) throw value;
    return value;
  };
  return {
    ownName: () => answer(own),
    rpc: (name) => answer(name === "get_my_board_choice" ? choice : share),
    select: () => answer(habits),
  };
}

test("an account that could not be read is never taken for one without a name", async () => {
  const { readShowing } = m.pageRules;
  const lost = new Error("offline");
  assert.equal((await readShowing(account({}))).kind, "ask");
  assert.equal((await readShowing(account({}))).usernameSaved, true);
  assert.equal((await readShowing(account({ own: lost }))).kind, "none", "the app asks instead");
  assert.equal((await readShowing(account({ choice: lost }))).kind, "none");
  assert.equal((await readShowing(account({}))).appHabit, false);
  assert.equal((await readShowing(account({ habits: lost }))).appHabit, true, "said to be safe");
});

test("a Share stays unsure until there is a definite answer", async () => {
  const { sharePressed } = m.pageRules;
  const lost = new Error("offline");
  const press = async (setup) => {
    const now = { unsure: false };
    return [await sharePressed(account(setup), now, null, () => true), now.unsure];
  };
  assert.deepEqual(await press({}), ["shown", false]);
  assert.deepEqual(await press({ share: { status: "rate_limited" } }), ["tooMany", false]);
  assert.deepEqual(await press({ share: { status: "display_name_invalid" } }), ["refused", false]);
  for (const share of [null, {}, { status: "new" }, lost]) {
    assert.deepEqual(await press({ choice: lost, share }), ["failed", true], "nothing definite");
    assert.deepEqual(await press({ share }), ["failed", false], "read again: not shared");
    assert.deepEqual(await press({ choice: { ...ASKED, answered: true, shown: true }, share }), ["shown", false]);
  }
});

test("Keep private that was not saved is called private only when nothing can be shared", () => {
  const { saysPrivate } = m.pageRules;
  assert.equal(saysPrivate(false, { appHabit: false, unsure: false }), true, "a new board is hidden");
  assert.equal(saysPrivate(false, { appHabit: true, unsure: false }), false, "the habit in the app may be shared");
  assert.equal(saysPrivate(false, { appHabit: false, unsure: true }), false, "a Share may have arrived");
  assert.equal(saysPrivate(true, { appHabit: true, unsure: true }), true);
});

test("a board whose days came back says who sees it only after an answer on this page", () => {
  const { showingNote } = m.pageRules;
  for (const kind of ["shown", "private"]) {
    const before = { answeredNow: false, kind, seen: true };
    assert.equal(showingNote(before, false), kind);
    assert.equal(showingNote(before, true), null, "it keeps its own setting");
    assert.equal(showingNote({ ...before, answeredNow: true }, true), kind);
  }
  assert.equal(showingNote(null, false), null);
  assert.equal(showingNote({ answeredNow: false, kind: "ask", seen: false }, false), null);
});

test("practice: both answers are kept, and nobody has answered before", async () => {
  for (const shown of [true, false]) {
    const flow = await flowFor("ready");
    await flow.auth.requestCode("you@example.com");
    await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
    assert.equal((await flow.auth.rpc("get_my_board_choice", {})).answered, false);
    await flow.auth.rpc("set_my_boards_shown", { p_display_name: shown ? "Alex Rivers" : null, p_shown: shown });
    const after = await flow.auth.rpc("get_my_board_choice", {});
    assert.equal(after.answered, true);
    assert.equal(after.shown, shown);
    dispose(flow);
  }
});

test("the person's own name is read and saved, never a friend's", async () => {
  const flow = await flowFor("ready");
  await flow.auth.requestCode("you@example.com");
  await flow.auth.verifyCode("you@example.com", m.fakeCloud.PRACTICE_CODE);
  assert.deepEqual(await flow.auth.ownName(), { first: "", last: "", shown: "AddOne User", username: "" });
  await flow.auth.saveOwnName("Ann", "Vries");
  assert.deepEqual(await flow.auth.ownName(), { first: "Ann", last: "Vries", shown: "AddOne User", username: "" });
  dispose(flow);
});
