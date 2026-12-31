import assert from "node:assert/strict";
import test from "node:test";

import { daysDoneLine } from "../lib/profile-days.ts";

const now = new Date("2026-12-31T12:00:00Z");
const board = (recordedDaysTotal, habitStartedOnLocal) => ({ habitStartedOnLocal, recordedDaysTotal });

test("the line on Profile counts every habit, from the first one's start", () => {
  assert.equal(daysDoneLine([board(40, "2026-09-07"), board(12, "2026-11-02")], now), "52 days done since September");
  assert.equal(daysDoneLine([board(1, "2026-12-30")], now), "1 day done since December");
  assert.equal(daysDoneLine([board(1204, "2024-01-01")], now), "1,204 days done since January 2024");
});

test("a habit without a day doesn't count, and an unknown start isn't guessed", () => {
  assert.equal(daysDoneLine([], now), null);
  assert.equal(daysDoneLine([board(0, "2026-01-01")], now), null);
  assert.equal(daysDoneLine([board(0, "2026-01-01"), board(3, "2026-12-01")], now), "3 days done since December");
  assert.equal(daysDoneLine([board(5, null), board(3, "2026-12-01")], now), "8 days done");
});
