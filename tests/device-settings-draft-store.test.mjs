import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import { DEVICE_OFFLINE_MESSAGE, NEW_HABIT_STARTED_MESSAGE, PlainError, settingsSaveProblem } from "../lib/device-command-messages.ts";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-settings-draft-"));
test.after(() => rm(dir, { force: true, recursive: true }));

// The store and every file of ours that it needs, compiled side by side.
const done = new Set();
async function compile(source) {
  if (done.has(source)) return;
  done.add(source);
  const compiled = ts.transpileModule(await readFile(`${source}.ts`, "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
  const needs = [];
  const text = compiled.replace(/from "([^"]+)"/g, (_, name) => {
    if (!/^(@\/|\.)/.test(name)) return `from ${JSON.stringify(import.meta.resolve(name))}`;
    const file = name.startsWith("@/") ? name.slice(2) : path.join(path.dirname(source), name);
    needs.push(file);
    return `from "./${file.replaceAll("/", "_")}.mjs"`;
  });
  await writeFile(path.join(dir, `${source.replaceAll("/", "_")}.mjs`), text);
  for (const file of needs) await compile(file);
}
await compile("store/device-settings-draft-store");
await compile("store/palette-history-store");
await compile("lib/board-time-zones");
const { boardFollowsZone } = await import(pathToFileURL(path.join(dir, "lib_board-time-zones.mjs")).href);
const { hasUnsentChanges, isStillSending, setChangesAside, useDeviceSettingsDraftStore: store } = await import(pathToFileURL(path.join(dir, "store_device-settings-draft-store.mjs")).href);
const { areSettingsDraftsEqual, buildSettingsSave } = await import(pathToFileURL(path.join(dir, "lib_device-settings.mjs")).href);

const board = (id) => ({ autoBrightness: false, brightness: 25, dailyMinimum: "", id, name: id, paletteId: "classic", resetTime: "00:00", timezone: "Europe/Berlin", weeklyTarget: 3 });
const unsaved = () => !areSettingsDraftsEqual(store.getState().baseDraft, store.getState().draft);
function open(id) {
  store.getState().syncFromDeviceIfClean(board(id), id);
}

test("what was sent counts as saved once the board has it", () => {
  store.getState().clearDraft();
  open("a");
  store.getState().setDraftPatch({ weeklyTarget: 5 });
  store.getState().markCommitted("a", store.getState().draft, "a2");
  assert.equal(unsaved(), false);
  assert.equal(store.getState().draft.weeklyTarget, 5);
});

test("a late answer from one board leaves another board's change unsaved", () => {
  store.getState().clearDraft();
  open("a");
  store.getState().setDraftPatch({ weeklyTarget: 5 });
  const sent = store.getState().draft;
  store.getState().clearDraft();
  open("b");
  store.getState().setDraftPatch({ weeklyTarget: 6 });
  store.getState().markCommitted("a", sent, "a2");
  assert.equal(unsaved(), true);
  assert.equal(store.getState().baseDraft.weeklyTarget, 3);
  assert.equal(store.getState().sourceKey, "b");
});

test("a change made while the board was answering stays unsaved", () => {
  store.getState().clearDraft();
  open("a");
  store.getState().setDraftPatch({ weeklyTarget: 5 });
  const sent = store.getState().draft;
  store.getState().setDraftPatch({ weeklyTarget: 6 });
  store.getState().markCommitted("a", sent, "a2");
  assert.equal(unsaved(), true);
  assert.equal(store.getState().baseDraft.weeklyTarget, 5);
});

test("while a board is answering, its changes are not unsaved and another board opens freely", () => {
  store.getState().clearDraft();
  open("a");
  store.getState().setDraftPatch({ weeklyTarget: 5 });
  assert.equal(hasUnsentChanges(store.getState()), true);
  const sent = store.getState().draft;
  store.getState().startSending("a", sent);
  assert.equal(hasUnsentChanges(store.getState()), false);
  open("b");
  assert.equal(store.getState().deviceId, "b");
  store.getState().setDraftPatch({ weeklyTarget: 6 });
  assert.equal(hasUnsentChanges(store.getState()), true);
  store.getState().markCommitted("a", sent, "a2");
  store.getState().endSending("a");
  assert.equal(store.getState().draft.weeklyTarget, 6);
  assert.equal(hasUnsentChanges(store.getState()), true);
});

test("a board opened again before it has answered shows what was sent", () => {
  store.getState().clearDraft();
  open("a");
  store.getState().setDraftPatch({ weeklyTarget: 5 });
  const sent = store.getState().draft;
  store.getState().startSending("a", sent);
  open("b");
  open("a");
  assert.equal(store.getState().draft.weeklyTarget, 5);
  store.getState().markCommitted("a", sent, "a2");
  store.getState().endSending("a");
  assert.equal(unsaved(), false);
  assert.equal(store.getState().draft.weeklyTarget, 5);
});

test("what a board refused is unsaved again", () => {
  store.getState().clearDraft();
  open("a");
  store.getState().setDraftPatch({ weeklyTarget: 5 });
  store.getState().startSending("a", store.getState().draft);
  store.getState().endSending("a");
  assert.equal(hasUnsentChanges(store.getState()), true);
});

test("a save holds the habit's name together with the color", () => {
  store.getState().clearDraft();
  open("a");
  const base = store.getState().baseDraft;
  const save = (patch) => buildSettingsSave(base, { ...base, ...patch });
  const both = save({ habitName: " Guitar ", paletteId: "amber" });
  assert.equal(both.values.habitName, "Guitar");
  assert.equal(both.values.settingsPatch.palette_preset, "amber");
  assert.equal(both.needsBoard, true);
  // Each of these alone is something to send, too.
  assert.equal(save({ habitName: "Guitar" }).values.settingsPatch, null);
  assert.equal(save({ weeklyTarget: 5 }).values.weeklyTarget, 5);
  assert.equal(save({ boardMode: "simple" }).values.boardMode, "simple");
  assert.equal(save({ minimumGoal: "One page" }).needsBoard, false);
  assert.equal(save({}), null);
  const simple = { ...base, boardMode: "simple" };
  assert.equal(buildSettingsSave(simple, { ...simple, weeklyTarget: 5 }), null, "in Simple the goal is only remembered");
});

test("what is changed on a board while its answer is awaited stays unsaved", () => {
  store.getState().clearDraft();
  open("a");
  store.getState().setDraftPatch({ weeklyTarget: 5 });
  const sent = store.getState().draft;
  store.getState().startSending("a", sent);
  store.getState().setDraftPatch({ habitName: "Guitar" });
  assert.equal(isStillSending("a", sent), true);
  store.getState().markCommitted("a", sent);
  store.getState().endSending("a");
  assert.equal(store.getState().draft.habitName, "Guitar");
  assert.equal(hasUnsentChanges(store.getState()), true);
});

test("signing out leaves nothing for the next person, not even a save on its way", () => {
  open("a");
  store.getState().setDraftPatch({ habitName: "Private" });
  const sent = store.getState().draft;
  store.getState().startSending("a", sent);
  store.getState().forgetAll();
  assert.equal(isStillSending("a", sent), false);
  assert.equal(store.getState().draft, null);
  open("a");
  assert.notEqual(store.getState().draft.habitName, "Private");
});

test("signing out forgets the colors used before", async () => {
  const { usePaletteHistoryStore: history } = await import(pathToFileURL(path.join(dir, "store_palette-history-store.mjs")).href);
  history.persist.setOptions({ storage: { getItem: () => null, removeItem: () => {}, setItem: () => {} } });
  store.getState().clearDraft();
  open("a");
  history.getState().rememberAppliedPalette(store.getState().draft);
  assert.equal(history.getState().appliedColorsByRole.on.length, 1);
  history.getState().forgetAll();
  assert.deepEqual(history.getState().appliedColorsByRole, { off: [], on: [], weekFail: [], weekSuccess: [] });
});

test("a failed Apply is told in plain words, never in the board's own", () => {
  const say = (text, areChangesKept = true) => settingsSaveProblem(new Error(text), { areChangesKept });
  for (const text of ["Failed to persist runtime revision.", "Runtime revision conflict", "recipe_unsupported"]) {
    assert.match(say(text), /may not have your changes/);
    assert.ok(!say(text).includes(text));
  }
  assert.match(say(DEVICE_OFFLINE_MESSAGE), /offline/);
  assert.match(say("Network request failed"), /connection was lost/);
  assert.match(say("The device did not confirm the updated settings in time."), /didn't answer in time/);
  assert.match(say(NEW_HABIT_STARTED_MESSAGE), /new habit/i);
  assert.equal(settingsSaveProblem(new PlainError("Choose another one."), { areChangesKept: true }), "Choose another one.");
  assert.match(settingsSaveProblem(new PlainError(`${NEW_HABIT_STARTED_MESSAGE} Try again.`), { areChangesKept: true }), /Check its settings/);
  assert.match(say("x"), /still here/);
  assert.doesNotMatch(say("x", false), /still here/);
});

test("a time zone goes only to a board that follows it", () => {
  assert.equal(boardFollowsZone({ knowsTimeZones: true }, "Europe/Berlin"), true);
  assert.equal(boardFollowsZone({ knowsTimeZones: false }, "Europe/Berlin"), false);
  for (const zone of ["America/Los_Angeles", "UTC", "UTC+05:30"]) assert.equal(boardFollowsZone({}, zone), true, zone);
});

test("a board that couldn't be removed gets its changes back, but not over newer ones", () => {
  const change = () => {
    store.getState().clearDraft();
    open("a");
    store.getState().setDraftPatch({ weeklyTarget: 5 });
    const putBack = setChangesAside("a");
    assert.equal(unsaved(), false);
    return putBack;
  };
  change()();
  assert.equal(store.getState().draft.weeklyTarget, 5);

  // Saved something else before the answer came.
  let putBack = change();
  store.getState().setDraftPatch({ brightness: 60 });
  store.getState().markCommitted("a", store.getState().draft, "a2");
  putBack();
  assert.equal(unsaved(), false);
  assert.equal(store.getState().draft.brightness, 60);
  assert.equal(store.getState().draft.weeklyTarget, 3);

  // Another board's page is open by then, or none.
  putBack = change();
  store.getState().clearDraft();
  putBack();
  assert.equal(store.getState().draft, null);
  open("b");
  putBack();
  assert.equal(unsaved(), false);
});
