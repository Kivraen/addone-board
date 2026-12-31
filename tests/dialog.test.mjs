import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

process.env.EXPO_OS = "ios";
const dir = await mkdtemp(path.join(os.tmpdir(), "addone-dialog-"));
test.after(() => rm(dir, { force: true, recursive: true }));
const { outputText } = ts.transpileModule(await readFile(path.resolve("lib/dialog.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } });
await writeFile(path.join(dir, "native.mjs"), "export const shown = []; export const ActionSheetIOS = { dismissActionSheet() {}, showActionSheetWithOptions: (options) => shown.push(options.options) };");
await writeFile(path.join(dir, "announce.mjs"), "export const heard = []; export const announce = (text) => heard.push(text);");
const said = ts.transpileModule(await readFile(path.resolve("lib/said.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText;
await writeFile(path.join(dir, "said.mjs"), said.replace('"@/lib/announce"', '"./announce.mjs"').replace('"zustand"', JSON.stringify(import.meta.resolve("zustand"))));
await writeFile(path.join(dir, "dialog.mjs"), outputText.replace('"@/lib/said"', '"./said.mjs"').replace('"react-native"', '"./native.mjs"').replace('"zustand"', JSON.stringify(import.meta.resolve("zustand"))));
const { shown } = await import(pathToFileURL(path.join(dir, "native.mjs")).href);
const { clearDialogs, settleDialog, showMenu, showSheet, untilSheetLeft, useDialogStore } = await import(pathToFileURL(path.join(dir, "dialog.mjs")).href);
const { heard } = await import(pathToFileURL(path.join(dir, "announce.mjs")).href);
const { clearSaid, hush, isFor, say, sayProblem, staysFor, useSaidStore } = await import(pathToFileURL(path.join(dir, "said.mjs")).href);

test("what a tap did is said at its own place, read aloud, and gone after signing out", () => {
  const news = () => useSaidStore.getState().news;
  say("invite", "Link copied");
  assert.deepEqual(heard, ["Link copied"]);
  assert.equal(isFor(news(), ["invite"], Date.now()), true);
  assert.equal(isFor(news(), ["person"], Date.now()), false);
  assert.equal(isFor(news(), ["invite"], Date.now() + 5 * 60_000), false);

  // The timer of an older message leaves a newer one alone.
  const first = news();
  sayProblem("person", "Link copied");
  clearSaid(first);
  assert.equal(news().place, "person");
  assert.ok(staysFor(news()) > staysFor(first));

  hush("invite");
  assert.equal(news().place, "person");
  hush("person");
  assert.equal(news(), null);

  say("invite", "Link copied");
  clearDialogs();
  assert.equal(news(), null);
});

test("nothing is laid over the top of the page", async () => {
  for (const root of ["app", "components", "hooks", "lib", "providers", "store"])
    for (const file of await readdir(root, { recursive: true }))
      if (/\.tsx?$/.test(file)) assert.doesNotMatch(await readFile(path.join(root, file), "utf8"), /\bshowToast\b|\bToastHost\b/, `${root}/${file}: use say() from lib/said.ts`);
});

test("a menu waits until the sheet before it has left, and comes at once otherwise", (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 1_000_000 });
  const menu = () => showMenu("Ava", [{ label: "Report", onPress() {} }]);
  menu();
  assert.equal(shown.length, 1);

  // From inside a sheet, as Report and Block beside a nudge.
  const sheet = () => {
    showSheet("Nudges", () => null, menu);
    settleDialog(useDialogStore.getState().queue[0].id, null);
  };
  sheet();
  assert.equal(shown.length, 1, "iOS swallows a menu while the sheet is on its way out");
  assert.equal(untilSheetLeft(), 450);
  t.mock.timers.tick(449);
  assert.equal(shown.length, 1);
  t.mock.timers.tick(1);
  assert.deepEqual(shown[1], ["Report", "Cancel"]);

  // Signed out meanwhile: it belongs to the last person.
  sheet();
  clearDialogs();
  t.mock.timers.tick(1_000);
  assert.equal(shown.length, 2);
});
