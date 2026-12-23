import assert from "node:assert/strict";
import test from "node:test";

import { parseFriendCelebrationReadyEvent } from "../services/realtime-gateway/src/friend-celebration.mjs";

test("parseFriendCelebrationReadyEvent normalizes a valid celebration payload", () => {
  const payload = JSON.stringify({
    board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    current_week_start: "2026-03-23",
    device_auth_token: "device-token",
    emitted_at: "2026-03-24T18:30:00Z",
    palette_custom: {
      dayOn: "#ffffff",
    },
    palette_preset: "amber",
    source_local_date: "2026-03-24",
    today_row: 1,
    weekly_target: 4,
    week_targets: Array.from({ length: 21 }, () => 4),
  });

  assert.deepEqual(parseFriendCelebrationReadyEvent(payload), {
    boardDays: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    currentWeekStart: "2026-03-23",
    deviceAuthToken: "device-token",
    emittedAt: "2026-03-24T18:30:00Z",
    paletteCustom: {
      dayOn: "#ffffff",
    },
    palettePreset: "amber",
    sourceLocalDate: "2026-03-24",
    todayRow: 1,
    weeklyTarget: 4,
    weekTargets: Array.from({ length: 21 }, () => 4),
  });
});

test("parseFriendCelebrationReadyEvent rejects malformed or incomplete celebration payloads", () => {
  assert.equal(
    parseFriendCelebrationReadyEvent(
      JSON.stringify({
        board_days: [],
        current_week_start: "2026-03-23",
        device_auth_token: "device-token",
        source_local_date: "2026-03-24",
        today_row: 8,
        weekly_target: 4,
      }),
    ),
    null,
  );

  assert.equal(
    parseFriendCelebrationReadyEvent(
      JSON.stringify({
        board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
        current_week_start: "2026-03-23",
        device_auth_token: "device-token",
        source_local_date: "2026-03-24",
        today_row: 1,
        weekly_target: 4,
        // 0 is allowed since board modes (no goal that week); 8 is not.
        week_targets: Array.from({ length: 21 }, () => 8),
      }),
    ),
    null,
  );

  assert.equal(
    parseFriendCelebrationReadyEvent(
      JSON.stringify({
        board_days: Array.from({ length: 21 }, () => [false]),
        current_week_start: "2026-03-23",
        device_auth_token: "device-token",
        source_local_date: "2026-03-24",
        today_row: 1,
        weekly_target: 4,
      }),
    ),
    null,
  );
});

// Board modes (simple / weekly goal).
const SIMPLE_RECIPE = {
  v: 1,
  id: "simple",
  step: "day",
  mark: "toggle",
  layout: { rows: 8, block: 8, align: "anchor" },
  goal: null,
};

function modesPayload(extra = {}) {
  return {
    board_days: Array.from({ length: 21 }, () => Array.from({ length: 7 }, () => false)),
    current_week_start: "2026-12-07",
    device_auth_token: "device-token",
    source_local_date: "2026-12-12",
    today_row: 5,
    weekly_target: 3,
    week_targets: Array.from({ length: 21 }, () => 0),
    ...extra,
  };
}

test("parseFriendCelebrationReadyEvent accepts 0 (no goal) in week_targets", () => {
  const parsed = parseFriendCelebrationReadyEvent(modesPayload());
  assert.deepEqual(parsed.weekTargets, Array.from({ length: 21 }, () => 0));
  assert.equal("recipe" in parsed, false);
  assert.equal("dayLog" in parsed, false);
});

test("parseFriendCelebrationReadyEvent passes the recipe and day log when the board sent them", () => {
  const dayLog = { end: "2026-12-12", n: 168, bits: "0".repeat(40) + "0f" };
  const parsed = parseFriendCelebrationReadyEvent(modesPayload({ recipe: SIMPLE_RECIPE, day_log: dayLog, anchor_date: "2026-11-01" }));
  assert.deepEqual(parsed.recipe, SIMPLE_RECIPE);
  assert.deepEqual(parsed.dayLog, dayLog);
});

test("parseFriendCelebrationReadyEvent drops an event with a malformed recipe, day log or target", () => {
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ recipe: { v: 1, id: "spiral" } })), null);
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ recipe: "simple" })), null);
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ recipe: { ...SIMPLE_RECIPE, pad: "x".repeat(300) } })), null);
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ day_log: { end: "2026-12-12", n: 168, bits: "FF".repeat(21) } })), null);
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ day_log: { end: "2026-02-30", n: 168, bits: "0".repeat(42) } })), null);
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ week_targets: Array.from({ length: 21 }, () => 8) })), null);
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ week_targets: Array.from({ length: 21 }, () => -1) })), null);
  assert.equal(parseFriendCelebrationReadyEvent(modesPayload({ weekly_target: 0 })), null);
});
