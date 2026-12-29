// What the widgets get from the server while the app is closed, and the iPhone code that asks for it.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { readQuestion } from "../supabase/functions/_shared/widget-question.ts";
import { widgetMoments } from "../supabase/functions/_shared/widget-moments.js";
import { BUNDLE, buildBundle } from "../tools/build-widget-content.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

test("the server's copy of the app's code is up to date", async () => {
  assert.equal(readFileSync(BUNDLE, "utf8"), await buildBundle(), "Run: node tools/build-widget-content.mjs");
});

// As read_widget answers: a board whose day (Wednesday, December 16) is done.
const DAY = 86_400_000;
const NOW = new Date("2026-12-16T17:41:00.000Z");
const bits = Array.from({ length: 21 }, (_, index) => (index === 0 ? "05" : "00")).join("");
const rows = (extra = {}) => ({
  cheers: [{ board_id: "b1", color: 0, day: "2026-12-16", name: "Sam Lee", user_id: "u2" }],
  memberships: [
    {
      approved_at: "2026-11-01T00:00:00+00:00",
      created_at: "2026-11-01T00:00:00+00:00",
      device_id: "d1",
      device: {
        account_removal_state: "active", board: { history_era_started_at: "2026-11-01T00:00:00+00:00" }, board_id: "b1", case_color: null,
        created_at: "2026-11-01T00:00:00+00:00", day_reset_time: "00:00:00", id: "d1", in_app: false, last_factory_reset_at: null, last_runtime_revision: 7,
        last_seen_at: new Date(NOW - 60_000).toISOString(), last_snapshot_at: new Date(NOW - 60_000).toISOString(), last_sync_at: null, name: "Stretch",
        palette_custom: {}, palette_preset: "classic", recipe_id: "weekly_goal", recovery_state: "ready", reset_epoch: 0, timezone: "America/Los_Angeles",
        week_start: "monday", weekly_target: 3,
      },
      reminder_enabled: false,
      reminder_time: null,
    },
  ],
  metrics: [],
  nudges: [],
  sessions: [],
  snapshots: [
    {
      board_days: Array.from({ length: 21 }, (_, week) => Array.from({ length: 7 }, (_, day) => week === 0 && (day === 0 || day === 2))),
      board_hash: "x", created_at: new Date(NOW - 60_000).toISOString(), current_week_start: "2026-12-14", day_log: { bits, end: "2026-12-16", n: 168 },
      device_id: "d1", generated_at: new Date(NOW - 60_000).toISOString(), history_era: 1, id: "s1", revision: 7, settings: {}, today_row: 2, week_targets: Array(21).fill(3),
    },
  ],
  timezone: "America/Los_Angeles",
  ...extra,
});

test("answers the boards the app shows, in its order, without null", () => {
  const moments = widgetMoments(rows(), ["gone", "d1"], NOW);
  const [board] = moments[0].boards;
  assert.equal(moments[0].timestamp, NOW.getTime());
  assert.deepEqual([board.name, board.doneToday, board.count, board.goal], ["Stretch", true, 2, 3]);
  assert.equal(board.friends.text, "Sam cheered you");
  assert.ok(moments.length > 2 && moments.at(-1).timestamp - NOW.getTime() <= 7 * DAY);
  assert.ok(!JSON.stringify(moments).includes("null"), "iOS can't store it");
  assert.deepEqual(widgetMoments(rows(), ["gone"], NOW), [], "the widget keeps what it has");
  assert.equal(widgetMoments(rows({ timezone: "Not/AZone" }), ["d1"], NOW)[0].boards.length, 1);
});

test("only a real question reaches the database", () => {
  const key = "ab".repeat(32);
  assert.deepEqual(readQuestion(JSON.stringify({ boards: ["d1", 5], key })), { boards: ["d1"], key, token: null });
  assert.equal(readQuestion(JSON.stringify({ boards: ["d1"], key, token: "AB'" })).token, null);
  assert.equal(readQuestion(JSON.stringify({ boards: [], key, token: "cd".repeat(32) })).token, "cd".repeat(32));
  for (const bad of ["", "null", "{}", "[]", JSON.stringify({ boards: [], key: "short" }), JSON.stringify({ key }), "x".repeat(5_000)]) assert.equal(readQuestion(bad), null, bad.slice(0, 20));
});

test("the iPhone build gets widgets that ask the server and take pushes", async (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), "addone-widgets-"));
  t.after(() => rmSync(folder, { force: true, recursive: true }));
  writeFileSync(path.join(folder, "Podfile"), "target 'AddOne' do\n  use_expo_modules!\nend\n");
  const [plugin, props] = require("../app.config.js").expo.plugins.find(([name]) => name === "./plugins/with-widget-updates");
  const config = require(path.join(ROOT, plugin))({ _internal: { projectRoot: ROOT }, extra: {}, ios: { bundleIdentifier: "studio.addone.dev" }, name: "AddOne", slug: "addone", version: "1.0.0" }, props);
  await config.mods.ios.dangerous({ ...config, modRequest: { modName: "dangerous", platform: "ios", platformProjectRoot: folder, projectName: "AddOne", projectRoot: ROOT }, modResults: {} });

  const read = (file) => readFileSync(path.join(folder, "ExpoWidgetsTarget", file), "utf8");
  for (const { name } of props.widgets) {
    const swift = read(`${name}.swift`);
    for (const part of [`await WidgetServer.shared.refresh("${name}")`, `WidgetServer.timeline(for: "${name}")`, ".pushHandler(WidgetPushes.self)"]) assert.equal(swift.split(part).length, 2, `${name}: ${part}`);
  }
  assert.ok(read("index.swift").includes("actor WidgetServer"));
  assert.ok(read("ExpoWidgetsTarget.entitlements").includes("aps-environment"));
  const [extension] = config.extra.eas.build.experimental.ios.appExtensions;
  assert.equal(extension.entitlements["aps-environment"], props.apsEnvironment);
  assert.ok(extension.entitlements["com.apple.security.application-groups"]);
});
