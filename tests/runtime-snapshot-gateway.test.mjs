import assert from "node:assert/strict";
import test from "node:test";

import { parseRuntimeSnapshotEvent } from "../services/realtime-gateway/src/runtime-snapshot.mjs";

test("parseRuntimeSnapshotEvent preserves week targets from a valid payload", () => {
  const payload = JSON.stringify({
    board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    current_week_start: "2026-04-07",
    device_auth_token: "device-token",
    generated_at: "2026-04-07T07:40:00Z",
    revision: 42,
    settings: {
      name: "Bicycle",
      weekly_target: 5,
    },
    today_row: 1,
    week_targets: Array.from({ length: 21 }, (_, index) => (index === 0 ? 5 : 3)),
  });

  assert.deepEqual(parseRuntimeSnapshotEvent(payload), {
    boardDays: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    currentWeekStart: "2026-04-07",
    deviceAuthToken: "device-token",
    generatedAt: "2026-04-07T07:40:00Z",
    revision: 42,
    settings: {
      name: "Bicycle",
      weekly_target: 5,
    },
    todayRow: 1,
    weekTargets: Array.from({ length: 21 }, (_, index) => (index === 0 ? 5 : 3)),
  });
});

test("parseRuntimeSnapshotEvent rejects malformed week target timelines", () => {
  assert.equal(
    parseRuntimeSnapshotEvent(
      JSON.stringify({
        board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
        current_week_start: "2026-04-07",
        device_auth_token: "device-token",
        revision: 42,
        today_row: 1,
        week_targets: Array.from({ length: 21 }, () => 8),
      }),
    ),
    null,
  );

  assert.equal(
    parseRuntimeSnapshotEvent(
      JSON.stringify({
        board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
        current_week_start: "2026-04-07",
        device_auth_token: "device-token",
        revision: 42,
        today_row: 1,
        week_targets: Array.from({ length: 21 }, (_, index) => (index === 3 ? -1 : 3)),
      }),
    ),
    null,
  );

  assert.equal(
    parseRuntimeSnapshotEvent(
      JSON.stringify({
        board_days: Array.from({ length: 21 }, () => [false]),
        current_week_start: "2026-04-07",
        device_auth_token: "device-token",
        revision: 42,
        today_row: 1,
      }),
    ),
    null,
  );
});

// ---- board modes ----------------------------------------------------------

function modesPayload(overrides = {}) {
  return {
    board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    current_week_start: "2026-12-14",
    day_log: { bits: "0123456789abcdef0123456789abcdef0123456789", end: "2026-12-16", n: 168 },
    device_auth_token: "device-token",
    generated_at: "2026-12-16T07:40:00Z",
    revision: 43,
    settings: {
      anchor_date: "2026-12-01",
      name: "Day one",
      recipe: {
        goal: null,
        id: "simple",
        layout: { align: "anchor", block: 8, rows: 8 },
        mark: "toggle",
        step: "day",
        v: 1,
      },
      recipe_caps: 1,
      weekly_target: 3,
    },
    today_row: 2,
    week_targets: Array.from({ length: 21 }, (_, index) => (index < 2 ? 0 : 3)),
    ...overrides,
  };
}

test("parseRuntimeSnapshotEvent passes the day log through and accepts weeks with no goal", () => {
  const payload = modesPayload();
  const parsed = parseRuntimeSnapshotEvent(JSON.stringify(payload));
  assert.deepEqual(parsed, {
    boardDays: payload.board_days,
    currentWeekStart: "2026-12-14",
    dayLog: { bits: "0123456789abcdef0123456789abcdef0123456789", end: "2026-12-16", n: 168 },
    deviceAuthToken: "device-token",
    generatedAt: "2026-12-16T07:40:00Z",
    revision: 43,
    settings: payload.settings,
    todayRow: 2,
    weekTargets: payload.week_targets,
  });

  // Every week without a goal (a board in Simple).
  assert.deepEqual(
    parseRuntimeSnapshotEvent(modesPayload({ week_targets: Array.from({ length: 21 }, () => 0) }))?.weekTargets,
    Array.from({ length: 21 }, () => 0),
  );
});

test("parseRuntimeSnapshotEvent leaves an old-shape snapshot without a day log key", () => {
  const { day_log: _dayLog, ...oldShape } = modesPayload();
  const parsed = parseRuntimeSnapshotEvent(oldShape);
  assert.ok(parsed);
  assert.equal(Object.hasOwn(parsed, "dayLog"), false);
  assert.equal(Object.hasOwn(parseRuntimeSnapshotEvent(modesPayload({ day_log: null })), "dayLog"), false);
});

test("parseRuntimeSnapshotEvent refuses a snapshot with a malformed day log", () => {
  const good = modesPayload().day_log;
  const bad = [
    [],
    "0123",
    {},
    { ...good, n: 167 },
    { ...good, n: "168" },
    { ...good, bits: good.bits.toUpperCase() },
    { ...good, bits: good.bits.slice(0, 40) },
    { ...good, bits: `${good.bits}00` },
    { ...good, bits: `${good.bits.slice(0, 41)}g` },
    { ...good, end: "2026-02-30" },
    { ...good, end: "16.12.2026" },
    { ...good, end: "2026-12-16T00:00:00Z" },
    { ...good, extra: 1 },
    { bits: good.bits, n: 168 },
  ];
  for (const dayLog of bad) {
    assert.equal(parseRuntimeSnapshotEvent(modesPayload({ day_log: dayLog })), null, JSON.stringify(dayLog));
  }
});
