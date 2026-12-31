import assert from "node:assert/strict";
import test from "node:test";

import { automaticUpdatesNote, canInstallNow, firmwareView, UPDATE_STEPS } from "../lib/firmware-update-view.ts";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString();
const release = { firmwareVersion: "2.2.2", installPolicy: "user_triggered", minimumAppVersion: null, minimumConfirmedFirmwareVersion: null, releaseId: "r" };
const summary = (changes) => ({ availabilityReason: "up_to_date", availableRelease: release, canRequestUpdate: false, currentFirmwareVersion: "2.2.1", currentState: null, lastFailureCode: null, lastFailureDetail: null, lastReportedAt: null, lastRequestedAt: null, otaCompletedAt: null, updateAvailable: false, ...changes });
const offered = { availabilityReason: "user_confirmation_required", canRequestUpdate: true, updateAvailable: true };
const view = (changes, rest = {}) => firmwareView({ installed: "2.2.0", isLive: true, now: NOW, summary: summary(changes), ...rest });

test("a waiting update can be installed, unless something is in the way", () => {
  const ready = view(offered);
  assert.deepEqual([ready.phase, ready.installed, ready.next, ready.action], ["ready", "2.2.1", "2.2.2", "Install"]);
  const locked = view(offered, { locked: "The board is offline." });
  assert.deepEqual([locked.phase, locked.action, locked.body], ["ready", null, "The board is offline."]);
});

test("Home's Update button is there only while a tap on Install would work", () => {
  const can = (changes, rest = {}) => canInstallNow({ installed: "2.2.1", isLive: true, now: NOW, summary: changes && summary(changes), ...rest });
  assert.equal(can(offered), true);
  assert.equal(can({ ...offered, currentState: "failed_download" }), true);
  assert.equal(can(null), false);
  assert.equal(can({}), false);
  assert.equal(can(offered, { locked: "The board is offline." }), false);
  assert.equal(can({ availabilityReason: "in_progress_recheck", currentState: "downloading", lastReportedAt: ago(1) }), false);
  assert.equal(can(offered, { installed: "2.2.2" }), false, "it installed the update by itself since the last look");
});

test("after a failed check nothing can be installed, and a running update stays on screen", () => {
  for (const currentState of [null, "failed_download"]) {
    const old = view({ ...offered, currentState }, { hasError: true });
    assert.equal(old.action, null);
    assert.match(old.body, /last check for updates failed/);
    assert.doesNotMatch(old.body, /try again/);
  }
  assert.equal(view({ currentState: "downloading", lastReportedAt: ago(1) }, { hasError: true }).phase, "updating");
});

test("each report of the board is one step, in order, and no text names a percent", () => {
  const states = ["requested", "downloading", "downloaded", "verifying", "staged", "rebooting", "pending_confirm"];
  const views = states.map((currentState) => view({ availabilityReason: "in_progress_recheck", currentState, lastReportedAt: ago(0.5) }));
  assert.deepEqual(views.map(({ step }) => step), [0, 1, 2, 2, 3, 3, 4]);
  for (const one of views) {
    assert.equal(one.phase, "updating");
    assert.equal(one.action, null);
    assert.doesNotMatch(`${one.title} ${one.body} ${one.short}`, /%|percent/);
  }
  assert.equal(views[6].short, `Updating, step 5 of ${UPDATE_STEPS.length}`);
});

test("after the restart the new version is the one on the board", () => {
  const checking = view({ currentFirmwareVersion: "2.2.2", currentState: "pending_confirm", lastReportedAt: ago(0.5) });
  assert.deepEqual([checking.installed, checking.next], ["2.2.2", null]);
});

test("an update without news says what to do", () => {
  const waits = (currentFirmwareVersion, minutes) => view({ currentFirmwareVersion, currentState: "requested", lastReportedAt: ago(30), lastRequestedAt: ago(minutes) }).body;
  // Only these two need a restart to begin. Another board may be loading, and unplugging would stop it.
  for (const version of ["2.0.0", "2.1.0"]) assert.match(waits(version, 4), /Unplug it/);
  for (const version of ["1.0.1", "2.1.3", "2.2.1"]) assert.match(waits(version, 4), /hasn’t answered.*Keep the board plugged in/);
  assert.doesNotMatch(waits("2.0.0", 1), /Unplug it/);
  assert.match(view({ currentState: "rebooting", lastReportedAt: ago(4) }).body, /hasn’t come back/);
  assert.match(view({ currentState: "downloading", lastReportedAt: ago(1) }, { isLive: false }).body, /offline/);
  // A restart is no reason to worry anybody.
  assert.doesNotMatch(view({ currentState: "rebooting", lastReportedAt: ago(1) }, { isLive: false }).body, /offline/);
});

test("an update stands still while the board is away, and not while it restarts", () => {
  const away = (currentState) => view({ currentState, lastReportedAt: ago(1) }, { isLive: false });
  assert.deepEqual([away("downloading").isPaused, away("downloading").title], [true, "Waiting for the board"]);
  assert.equal(away("rebooting").isPaused, false);
  assert.equal(view({ currentState: "downloading", lastReportedAt: ago(1) }).isPaused, false);
});

test("nobody is asked to unplug a board that is past the first step", () => {
  for (const currentState of ["downloading", "verifying", "rebooting", "pending_confirm"]) {
    for (const isLive of [true, false]) assert.doesNotMatch(view({ currentState, lastReportedAt: ago(60) }, { isLive }).body, /unplug/i);
  }
});

test("a failure says where it stopped and that the old version runs, without the board's own error text", () => {
  const failed = view({ ...offered, currentState: "failed_download", lastFailureDetail: "OTA artifact stream closed after 1/2 bytes." });
  assert.deepEqual([failed.phase, failed.step, failed.action], ["failed", 1, "Try again"]);
  assert.match(failed.body, /still runs 2\.2\.1/);
  assert.doesNotMatch(failed.body, /OTA|bytes/);
  assert.equal(view({ availabilityReason: "no_active_release", currentState: "rolled_back" }).action, null);
  const overUsb = view({ ...offered, currentState: "blocked", lastFailureCode: "command_rejected", lastFailureDetail: "Unsupported command kind." });
  assert.match(overUsb.body, /USB/);
  assert.equal(overUsb.action, null);
});

test("an old failure doesn't matter once the board has the newest version", () => {
  assert.equal(view({ currentState: "failed_download" }).phase, "current");
});

test("just after an update the board should stay plugged in, and later it is simply up to date", () => {
  const done = view({ currentState: "succeeded", otaCompletedAt: ago(1) });
  assert.deepEqual([done.phase, done.step], ["done", UPDATE_STEPS.length]);
  assert.match(done.body, /plugged in/);
  assert.deepEqual([view({ currentState: "succeeded", otaCompletedAt: ago(60) }).phase, view({}).body], ["current", null]);
});

test("a newer update after a finished one is offered", () => {
  assert.equal(view({ ...offered, currentState: "succeeded", otaCompletedAt: ago(1) }).phase, "ready");
});

test("a board with its owner's version, a too old app, no offer and no answer", () => {
  assert.equal(view({ currentFirmwareVersion: "2.2.1-mine.3" }).short, "Your own version");
  assert.match(view({ availabilityReason: "minimum_app_version_not_met", availableRelease: { ...release, minimumAppVersion: "2.4.0" } }).body, /app 2\.4\.0 or newer/);
  assert.deepEqual([view({ availabilityReason: "minimum_app_version_not_met" }).needsApp, view(offered).needsApp], [true, false]);
  assert.equal(view({ availabilityReason: "not_in_rollout" }).short, "No update");
  assert.deepEqual(["checking", "unknown"], [false, true].map((hasError) => firmwareView({ hasError, installed: "2.2.0", isLive: true, now: NOW, summary: null }).phase));
});

test("the switch for automatic updates says what this board really does", () => {
  for (const installed of ["2.2.1", "2.2.2", "2.10.0", "3.0.0"]) assert.match(automaticUpdatesNote(installed, true), /^New firmware installs by itself/, installed);
  for (const installed of ["1.0.1", "2.0.0", "2.2.0"]) assert.match(automaticUpdatesNote(installed, true), /one update that you start yourself/, installed);
  assert.match(automaticUpdatesNote("2.2.1", false), /tap Install/);
  assert.equal(automaticUpdatesNote("2.2.1-mine.1", true), null);
});
