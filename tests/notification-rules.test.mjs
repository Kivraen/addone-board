import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import ts from "typescript";

import { applePayload } from "../supabase/functions/_shared/notification-text.ts";

const dir = await mkdtemp(path.join(os.tmpdir(), "addone-notifications-"));
await writeFile(
  path.join(dir, "rules.mjs"),
  ts.transpileModule(await readFile(path.resolve("lib/notification-rules.ts"), "utf8"), { compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022 } }).outputText,
);
const { readTap, shouldAsk, showsWhileOpen } = await import(pathToFileURL(path.join(dir, "rules.mjs")).href);
test.after(() => rm(dir, { force: true, recursive: true }));

const phones = [];

const sent = (kind, more, cheers = true) => applePayload({ id: "1", kind, phones, ...more }, cheers).body;
const people = [{ name: "Mia", user_id: "u1" }, { name: "Noah", user_id: "u2" }].map((person) => ({ ...person, week: new Date(Date.now() - 6 * 86_400_000).toISOString().slice(0, 10) }));
const done = people.map((person) => ({ ...person, day: "2026-12-27" }));
const days = people.map(({ week }) => week);

test("the app understands what the server sends", () => {
  assert.deepEqual(readTap(sent("people", { people }), "default"), { ask: true, cheer: ["u1", "u2"], days, now: false, open: "people", person: null });
  assert.deepEqual(readTap(sent("people", { people }), "cheer"), { ask: false, cheer: ["u1", "u2"], days, now: true, open: "people", person: null });
  assert.deepEqual(readTap(sent("checkins", { people: done }), "default"), { ask: false, cheer: ["u1", "u2"], days: ["2026-12-27", "2026-12-27"], now: false, open: "people", person: null });
  assert.equal(readTap(sent("checkins", { people: done }), "cheer").now, true);
  // Tapped a day later: nobody is cheered for something else.
  assert.deepEqual(readTap(sent("people", { people }), "cheer", false), { ask: false, cheer: [], days: [], now: false, open: "people", person: null });
  // Cheers are off.
  for (const kind of ["people", "checkins"]) assert.deepEqual(readTap(sent(kind, { people: done }, false), "cheer"), { ask: false, cheer: [], days: [], now: false, open: "people", person: null });
  // One person checked in: their boards open, also a day later. With more of them, or a completed week, it's People.
  const mia = [done[0]];
  assert.deepEqual(["default", "cheer"].map((action) => readTap(sent("checkins", { people: mia }), action).person), ["u1", "u1"]);
  assert.deepEqual(readTap(sent("checkins", { people: mia }), "cheer", false), { ask: false, cheer: [], days: [], now: false, open: "people", person: "u1" });
  // Also with cheers off, and from a server that names them only in `cheer`.
  assert.deepEqual(readTap(sent("checkins", { people: mia }, false), "default"), { ask: false, cheer: [], days: [], now: false, open: "people", person: "u1" });
  assert.equal(readTap({ cheer: ["u1"], days: ["2026-12-27"], kind: "checkins" }, "default").person, "u1");
  assert.equal(readTap(sent("people", { people: [people[0]] }), "default").person, null);
  assert.deepEqual(readTap(sent("followers", { people }), "default"), { open: "followers" });
  assert.deepEqual(readTap(sent("cheer", { people }), "default"), { open: "cheers" });
  assert.deepEqual(readTap(sent("week", { device_id: "d1" }), "default"), { deviceId: "d1", open: "home" });
  for (const kind of ["nudge", "nudged"]) assert.deepEqual(readTap(sent(kind, { people }), "default"), { deviceId: null, open: "home" });
});

test("anything else opens Home or People and never cheers", () => {
  for (const data of [null, undefined, "x", {}, { kind: "new" }, { deviceId: 5, kind: "week" }]) assert.deepEqual(readTap(data, "cheer"), { deviceId: null, open: "home" });
  // Also a message of the old cheer, which named people in "people".
  for (const row of [{ cheer: "x" }, { cheer: [null, 1] }, { people: [{ id: "u1", name: "Mia" }] }]) assert.equal(readTap({ kind: "people", ...row }, "cheer").now, false);
});

test("the app asks once, as soon as there is a day", () => {
  const right = { asked: false, available: true, hasDays: true, permission: "unasked" };
  assert.equal(shouldAsk(right), true);
  for (const change of [{ asked: true }, { available: false }, { hasDays: false }, { permission: "refused" }, { permission: "allowed" }]) assert.equal(shouldAsk({ ...right, ...change }), false, JSON.stringify(change));
});

test("what no page tells of, or can't wait, is shown while the app is open", () => {
  assert.deepEqual(["checkins", "followers", "cheer", "week", "people", "restart", "nudge", "nudged"].map((kind) => showsWhileOpen({ kind })), [true, true, false, false, false, false, true, true]);
  for (const data of [null, undefined, "x", {}]) assert.equal(showsWhileOpen(data), false);
});
