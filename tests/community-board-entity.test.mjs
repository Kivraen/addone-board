// Community and following cards judge a Goal board's weeks from the board's
// own start (anchor_date), as the board does: no red week before it, and the
// weeks-at-goal count leaves out days before it. Week judging review of
// 5762c89, finding 3.

import assert from "node:assert/strict";
import test from "node:test";

import { loadBoardModeModules } from "./board-modes-loader.mjs";

const monday = "2026-12-14";
const addDays = (date, n) => new Date(Date.parse(date + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);

// 21 weeks x 7 days; `done` lists [week, day] pairs (week 0 = this week).
function communityBoard({ done = [], anchorDate, weeklyTarget = 3, mode = "goal", todayRow = 2 }) {
  const days = Array.from({ length: 21 }, () => Array(7).fill(false));
  for (const [week, day] of done) days[week][day] = true;
  return {
    boardId: "b1", ownerUserId: "u1", handle: "pat", displayName: "Pat", avatarUrl: null, habitName: "Run",
    weeklyTarget, paletteId: "classic", customPalette: {}, mode, anchorDate, dayLog: null,
    grid: { days, todayRow, currentWeekStart: monday }, lastActivityAt: null, isFollowing: false,
  };
}

const statusRow = (cells) => cells[7].map((cell) => (cell === "weekSuccess" ? "G" : cell === "weekFail" ? "R" : ".")).join("");

test("a Goal community card leaves the weeks before the board's start dark", async (t) => {
  const m = await loadBoardModeModules();
  t.after(m.cleanup);
  // Started on the Wednesday four weeks back; met in weeks 4 and 3, missed since.
  const board = communityBoard({
    anchorDate: addDays(monday, -26),
    done: [[4, 2], [4, 3], [4, 4], [3, 0], [3, 1], [3, 2], [10, 1]],
  });
  const entity = m.communityEntity.communityBoardEntity(board);
  assert.equal(entity.habitStartedOnLocal, addDays(monday, -26));
  assert.equal(statusRow(m.board.buildBoardCells(entity)), ".RRGG" + ".".repeat(16));
  // Week 10's day is before the start: drawn, never counted.
  assert.equal(entity.successfulWeeksTotal, 2);
  assert.equal(m.stats.boardStatsForMode(entity).weeksAtGoal, 2);
});

test("a Goal community card without a start leaves the weeks before the first lit day dark", async (t) => {
  const m = await loadBoardModeModules();
  t.after(m.cleanup);
  const board = communityBoard({ anchorDate: null, done: [[3, 0], [3, 1], [3, 2], [1, 4]] });
  const entity = m.communityEntity.communityBoardEntity(board);
  assert.equal(entity.habitStartedOnLocal, addDays(monday, -21));
  assert.equal(entity.successfulWeeksTotal, 1);
  // Weeks 1 and 2 were missed after the start; nothing before week 3 is.
  assert.equal(statusRow(m.board.buildBoardCells(entity)), ".RRG" + ".".repeat(17));

  // Began late in a week: that week isn't missed either.
  const late = m.communityEntity.communityBoardEntity(communityBoard({ anchorDate: null, done: [[1, 5]] }));
  assert.equal(statusRow(m.board.buildBoardCells(late)), ".".repeat(21));

  const empty = m.communityEntity.communityBoardEntity(communityBoard({ anchorDate: null }));
  assert.equal(statusRow(m.board.buildBoardCells(empty)), ".".repeat(21));
});

test("a Simple community card keeps its anchor for the layout and no start for judging", async (t) => {
  const m = await loadBoardModeModules();
  t.after(m.cleanup);
  const entity = m.communityEntity.communityBoardEntity(communityBoard({ mode: "simple", anchorDate: addDays(monday, -3) }));
  assert.equal(entity.anchorDate, addDays(monday, -3));
  assert.equal(entity.habitStartedOnLocal, null);
});

// Only boards with the recipe engine report anchor_date: a card with one
// judges its start week from the start date, one without it (firmware
// before 2.0.0) with the first-done-day grace, as that board does.
test("a community card judges the start week the way its board's firmware does", async (t) => {
  const m = await loadBoardModeModules();
  t.after(m.cleanup);
  // Started on the Wednesday two weeks back, goal 3, nothing pressed in that week.
  const engine = m.communityEntity.communityBoardEntity(communityBoard({ anchorDate: addDays(monday, -12) }));
  assert.equal(engine.recipeCaps, 1);
  assert.equal(statusRow(m.board.buildBoardCells(engine)).slice(0, 3), ".RR");
  // The first lit day was the Saturday two weeks back: too late for a goal of 3
  // by the older rule, so that week isn't judged. The empty one after it is.
  const old = m.communityEntity.communityBoardEntity(communityBoard({ anchorDate: null, done: [[2, 5]] }));
  assert.equal(old.recipeCaps, 0);
  assert.equal(statusRow(m.board.buildBoardCells(old)).slice(0, 3), ".R.");
});

test("a card in Everyone says how many days are lit, in how many weeks", async (t) => {
  const m = await loadBoardModeModules();
  t.after(m.cleanup);
  const { communityBoardEntity, keptUp } = m.communityEntity;
  // `todayRow` 2: the board's today is Wednesday, December 16.
  const at = (day) => new Date(2026, 11, day, 12);
  const goal = (...done) => communityBoardEntity(communityBoard({ anchorDate: null, done }));
  assert.equal(keptUp(goal(), at(16)), null);
  assert.deepEqual(keptUp(goal([0, 0]), at(16)), { days: "1 day", weeks: "this week" });
  // An empty week in between counts: it is part of the time.
  assert.deepEqual(keptUp(goal([0, 0], [0, 1], [2, 3], [2, 4]), at(16)), { days: "4 days", weeks: "in 3 weeks" });
  // An old picture: the time went on. One day more can be the time zones.
  assert.deepEqual(keptUp(goal([0, 0]), at(30)), { days: "1 day", weeks: "in 3 weeks" });
  const sunday = communityBoardEntity(communityBoard({ anchorDate: null, done: [[0, 0]], todayRow: 6 }));
  assert.deepEqual(keptUp(sunday, at(21)), { days: "1 day", weeks: "this week" });
  // A backend without dates.
  assert.deepEqual(keptUp({ ...goal([0, 0], [1, 0]), dateGrid: undefined }, at(16)), { days: "2 days", weeks: "in 2 weeks" });
});

test("a Simple card counts all the days the board can show, more than the 21 weeks of the grid", async (t) => {
  const m = await loadBoardModeModules();
  t.after(m.cleanup);
  const today = addDays(monday, 2);
  const anchorDate = addDays(today, -167);
  const board = communityBoard({ anchorDate, mode: "simple", done: Array.from({ length: 21 * 7 }, (_, n) => [Math.floor(n / 7), n % 7]).filter(([week, day]) => week > 0 || day <= 2) });
  const entity = {
    ...m.communityEntity.communityBoardEntity(board),
    dayLog: Object.fromEntries(Array.from({ length: 200 }, (_, n) => [addDays(today, -n), true])),
  };
  const lit = m.board.buildBoardCells(entity).flat().filter((cell) => cell === "done").length;
  assert.equal(lit, 168);
  assert.deepEqual(m.communityEntity.keptUp(entity, new Date(2026, 11, 16, 12)), { days: "168 days", weeks: "in 25 weeks" });
});
