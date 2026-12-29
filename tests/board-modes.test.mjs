// Simple and Goal in the app: reading the snapshot, the grid, Home stats,
// history editing rules, the native frame and demo boards switching mode.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { loadBoardModeModules } from "./board-modes-loader.mjs";

let m;

before(async () => {
  m = await loadBoardModeModules();
});

after(async () => {
  await m?.cleanup();
});

const SIMPLE = { v: 1, id: "simple", step: "day", mark: "toggle", layout: { rows: 8, block: 8, align: "anchor" }, goal: null };
const GOAL = { v: 1, id: "weekly_goal", step: "day", mark: "toggle", layout: { rows: 7, block: 7, align: "monday" }, goal: { per: "week" } };
const TODAY = "2026-12-13"; // Sunday
const WEEK_START = "2026-12-07";

function grid() {
  return Array.from({ length: 21 }, (_, col) =>
    Array.from({ length: 7 }, (_, row) => m.layout.goalDateForCell({ col, currentWeekStart: WEEK_START, row })),
  );
}

// A board as the app holds it. `done` lists logged dates; days outside the 21x7 grid go to the day log.
function device({ anchor = "2026-10-01", done = [], mode = "simple", weekTargets = null, weeklyTarget = 3, recordedDaysTotal = 0, dayLogOnly = [] } = {}) {
  const dateGrid = grid();
  const doneSet = new Set(done);
  const dayLog = {};
  for (const day of [...done, ...dayLogOnly]) dayLog[day] = true;
  return {
    anchorDate: mode === "simple" ? anchor : null,
    boardMode: mode,
    dateGrid,
    dayLog: Object.keys(dayLog).length ? dayLog : null,
    days: dateGrid.map((week) => week.map((day) => doneSet.has(day))),
    habitStartedOnLocal: anchor,
    historyEraStartedAt: null,
    id: "board-1",
    logicalToday: TODAY,
    recordedDaysTotal,
    resetTime: "00:00",
    runtimeRevision: 1,
    successfulWeeksTotal: 0,
    timezone: "UTC",
    today: { dayIndex: 6, weekIndex: 0 },
    weekTargets,
    weeklyTarget,
  };
}

const back = (days) => m.layout.addLocalDays(TODAY, -days);

test("snapshot: no recipe is Goal, exactly today's picture", () => {
  const fields = m.recipe.readSnapshotBoardMode({ settings: { weekly_target: 3 } });
  assert.deepEqual(fields, { anchorDate: null, dayLog: null, mode: "goal", recipeCaps: 0, recipeFallback: false });
  assert.equal(m.recipe.readSnapshotBoardMode({ settings: null }).mode, "goal");
});

test("snapshot: a Simple recipe with anchor, caps and the day log", () => {
  const dayLog = m.recipe.encodeDayLog({ days: { [TODAY]: true, [back(2)]: true }, end: TODAY });
  const fields = m.recipe.readSnapshotBoardMode({
    dayLog,
    settings: { anchor_date: "2026-10-01", recipe: SIMPLE, recipe_caps: 1 },
  });
  assert.equal(fields.mode, "simple");
  assert.equal(fields.anchorDate, "2026-10-01");
  assert.equal(fields.recipeCaps, 1);
  assert.equal(fields.dayLog[TODAY], true);
  assert.equal(fields.dayLog[back(1)], false);
  assert.equal(fields.dayLog[back(2)], true);
  assert.equal(Object.keys(fields.dayLog).length, 168);
});

test("snapshot: the recipe may come as JSON text; Goal recipe reads as Goal; refused recipes show as Goal", () => {
  assert.equal(m.recipe.readSnapshotBoardMode({ settings: { recipe: JSON.stringify(SIMPLE) } }).mode, "simple");
  assert.equal(m.recipe.readSnapshotBoardMode({ settings: { recipe: GOAL } }).mode, "goal");
  assert.equal(m.recipe.readSnapshotBoardMode({ settings: { recipe: { ...SIMPLE, v: 2 } } }).mode, "goal");
  assert.equal(m.recipe.readSnapshotBoardMode({ settings: { recipe: SIMPLE, recipe_fallback: true } }).recipeFallback, true);
});

test("snapshot: a day log inside settings is read when the top level has none; a bad one is ignored", () => {
  const dayLog = m.recipe.encodeDayLog({ days: { [TODAY]: true }, end: TODAY });
  assert.equal(m.recipe.readSnapshotBoardMode({ settings: { day_log: dayLog } }).dayLog[TODAY], true);
  assert.equal(m.recipe.readSnapshotBoardMode({ dayLog: { end: TODAY, n: 168, bits: "zz" } }).dayLog, null);
});

test("boards report whether they can switch modes", () => {
  assert.equal(m.recipe.boardSupportsModes({ recipeCaps: 1 }), true);
  assert.equal(m.recipe.boardSupportsModes({ recipeCaps: 0 }), false);
  assert.equal(m.recipe.boardSupportsModes({}), false);
});

test("grid: Simple draws 8 rows of days from the anchor, no status row", () => {
  // Anchor 15 days back: 16 days, two full columns, today at row 7 of column 0.
  const anchor = back(15);
  const board = device({ anchor, done: [TODAY, back(7), anchor] });
  const cells = m.board.buildBoardCells(board);
  assert.equal(cells.length, 8);
  assert.equal(cells[7][0], "done"); // today, n = 15
  assert.equal(cells[0][0], "done"); // n = 8
  assert.equal(cells[0][1], "done"); // the anchor
  assert.equal(cells[1][1], "socket");
  assert.equal(cells[0][2], "future"); // before the anchor
  assert.ok(cells[7].every((cell, col) => col > 1 || cell !== "weekSuccess"));
  assert.deepEqual(m.board.getTodayHighlight(board), { col: 0, row: 7 });
});

test("grid: Simple days after today in today's column stay dark; days older than the grid come from the day log", () => {
  const anchor = back(166); // n(today) = 166 → column 0 holds n 160..167, row 6 is today
  const old = back(160); // within the 168-day window but past the 21x7 grid (147 days)
  const board = device({ anchor, dayLogOnly: [old, anchor], done: [TODAY] });
  const cells = m.board.buildBoardCells(board);
  assert.equal(cells[6][0], "done");
  assert.equal(cells[7][0], "future");
  assert.equal(m.board.getTodayHighlight(board).row, 6);
  const oldCell = m.layout.simpleCellForDate({ anchor, date: old, today: TODAY });
  assert.equal(cells[oldCell.row][oldCell.col], "done");
  assert.equal(cells[0][20], "done"); // the anchor, oldest column
});

test("grid: today's light is the one a check-in turns on, in both modes", () => {
  for (const [mode, build] of [["simple", "buildSimpleCells"], ["goal", null]]) {
    const today = m.board.todayCell(device({ mode }));
    if (build) {
      const lit = m.board.buildBoardCells(device({ mode, done: [TODAY] }));
      assert.equal(lit[today.row][today.col], "done");
      assert.equal(lit.flat().filter((cell) => cell === "done").length, 1);
    } else {
      assert.deepEqual(today, { col: 0, row: 6 });
    }
  }
});

test("grid: Goal is unchanged, and a week with goal 0 has a dark status", () => {
  const done = [back(13), back(12), back(11), back(6), back(5)];
  const targets = [3, 0, ...Array.from({ length: 19 }, () => 3)];
  const goal = device({ anchor: "2026-01-01", done, mode: "goal", weekTargets: targets });
  const cells = m.board.buildBoardCells(goal);
  assert.equal(cells[7][1], "socket"); // 3 days, but no goal that week
  assert.equal(cells[7][0], "socket"); // current week, 2 of 3
  const withGoal = m.board.buildBoardCells({ ...goal, weekTargets: Array.from({ length: 21 }, () => 3) });
  assert.equal(withGoal[7][1], "weekSuccess");
  assert.deepEqual(m.board.getTodayHighlight(goal), { col: 0, row: 6 });
  // The remembered goal shows for the week when this week has none.
  assert.equal(m.board.resolveCurrentWeekTarget({ ...goal, weekTargets: [0, ...targets.slice(1)] }), 3);
});

test("stats: Simple streak, days logged and last 30 days", () => {
  const done = [back(1), back(2), back(3), back(5), back(29), back(30)];
  const board = device({ anchor: back(40), done });
  const open = m.stats.simpleBoardStats(board);
  assert.equal(open.streak, 3); // today still open: counts up to yesterday
  assert.equal(open.last30, 5); // back(30) is outside the window
  assert.equal(open.last30Days.length, 30);
  assert.equal(open.last30Days[29], false);
  assert.equal(open.daysLogged, 6);

  const checked = m.stats.simpleBoardStats(m.board.setDayDoneOn(board, TODAY, true));
  assert.equal(checked.streak, 4);
  assert.equal(checked.last30, 6);

  // The cloud total wins when it knows more than the board's window.
  assert.equal(m.stats.simpleBoardStats({ ...board, recordedDaysTotal: 250 }).daysLogged, 250);
  // A streak never runs past the era start.
  assert.equal(m.stats.simpleBoardStats(device({ anchor: back(1), done: [TODAY, back(1), back(2)] })).streak, 2);
});

test("stats: boardStatsForMode answers for owned and friend boards in either mode", () => {
  const simple = m.stats.boardStatsForMode(device({ anchor: back(10), done: [TODAY] }));
  assert.equal(simple.mode, "simple");
  assert.equal(simple.streak, 1);
  const goal = m.stats.boardStatsForMode({
    ...device({ anchor: "2026-01-01", done: [back(1), back(2)], mode: "goal", weekTargets: Array.from({ length: 21 }, () => 4) }),
    recordedDaysTotal: 40,
    successfulWeeksTotal: 7,
  });
  assert.deepEqual(goal, { daysLogged: 40, mode: "goal", thisWeek: 2, thisWeekTarget: 4, weeksAtGoal: 7 });
});

test("history: Simple toggles any day from the era start to today, including row 7", () => {
  const anchor = back(15);
  const board = device({ anchor });
  const today = m.board.toggleHistoryCell(board, 7, 0);
  assert.equal(m.board.isDayDoneOn(today, TODAY), true);
  assert.equal(m.board.isDayDoneOn(m.board.toggleHistoryCell(today, 7, 0), TODAY), false);
  assert.equal(m.board.toggleHistoryCell(board, 0, 1).days.flat().filter(Boolean).length, 1); // the anchor
  assert.equal(m.board.toggleHistoryCell(board, 0, 2), board); // before the anchor
  assert.equal(m.board.isCellBeforeHabitStart(board, 0, 2), false); // nothing is locked in Simple

  const shortEra = device({ anchor: back(2) }); // today is row 2: rows 3-7 are after today
  assert.equal(m.board.toggleHistoryCell(shortEra, 3, 0), shortEra);
});

test("history: Simple edits are collected by date back to the habit start, at most 167 days back", () => {
  const anchor = back(166);
  const base = device({ anchor, done: [back(3)] });
  // Older than the 21-week date grid, still editable: the cloud takes dated Simple edits.
  const oldCell = m.layout.simpleCellForDate({ anchor, date: back(160), today: TODAY });
  let draft = m.board.toggleHistoryCell(base, oldCell.row, oldCell.col);
  draft = m.board.setDayDoneOn(draft, back(3), false);
  const updates = m.simpleHistory.collectSimpleHistoryUpdates(base, draft);
  assert.deepEqual(
    updates.sort((a, b) => a.localDate.localeCompare(b.localDate)),
    [
      { isDone: true, localDate: back(160) },
      { isDone: false, localDate: back(3) },
    ],
  );
  assert.deepEqual(m.simpleHistory.simpleDayLogPatch(base, updates), { [back(160)]: true });
  const saved = m.simpleHistory.applySimpleHistoryUpdates(base, updates);
  assert.equal(m.historyView.getDayStateByLocalDate(saved, back(160)), true);
  assert.equal(m.historyView.getDayStateByLocalDate(saved, back(3)), false);
  // Bounds: the habit start, today, and 167 days back.
  assert.equal(m.board.canToggleSimpleDay(base, back(166)), true);
  assert.equal(m.board.canToggleSimpleDay(base, back(167)), false);
  assert.equal(m.board.canToggleSimpleDay(device({ anchor: back(200) }), back(167)), true);
  assert.equal(m.board.canToggleSimpleDay(device({ anchor: back(200) }), back(168)), false);
  assert.equal(m.board.canToggleSimpleDay(base, m.layout.addLocalDays(TODAY, 1)), false);
  assert.equal(m.simpleHistory.simpleEditableColumnCount(base), 21);
  assert.equal(m.simpleHistory.simpleEditableColumnCount(device({ anchor: back(9) })), 2);
  assert.deepEqual(m.simpleHistory.simpleColumnDates(device({ anchor: back(9) }), 1), [
    back(9), back(8), back(7), back(6), back(5), back(4), back(3), back(2),
  ]);
});

test("mirror: a pending mode change shows until the board confirms it", () => {
  const goal = device({ anchor: back(30), mode: "goal" });
  const pending = { boardMode: "simple" };
  assert.equal(m.historyView.applyPendingMirrorState(goal, pending).boardMode, "simple");
  assert.equal(m.historyView.deviceMatchesPendingMirrorState(goal, pending), false);
  assert.equal(m.historyView.deviceMatchesPendingMirrorState({ ...goal, boardMode: "simple" }, pending), true);
  const dayLogPending = { dayLog: { [back(160)]: true } };
  assert.equal(m.historyView.deviceMatchesPendingMirrorState(goal, dayLogPending), false);
  assert.equal(m.historyView.applyPendingMirrorState(goal, dayLogPending).dayLog[back(160)], true);
});

test("frame: a Simple board lights row 7 as a day and sends the day colour for it", () => {
  const palette = { dayOn: "#3682FF", weekFail: "#000000", weekSuccess: "#FFFFFF" };
  const cells = Array.from({ length: 8 }, () => Array(21).fill("socket"));
  cells[7][0] = "done";
  cells[0][0] = "done";
  const frame = m.boardFrame.boardFrame(cells, palette, { dayIndex: 7, weekIndex: 0 }, { simple: true });
  assert.equal(frame[0], 1 | 128);
  assert.equal(frame[22], 0x3682ff);
  assert.equal(frame[24], 9999); // row 7 is never pulsed by the renderer
  assert.equal(m.boardFrame.boardFrame(cells, palette, { dayIndex: 3, weekIndex: 2 }, { simple: true })[24], 17);
  // Goal frames are unchanged.
  assert.equal(m.boardFrame.boardFrame(cells, palette, { dayIndex: 4, weekIndex: 0 })[0], 1);
});

test("demo: one board stays the Goal sample; with more, the second board is Simple", () => {
  const [single] = m.mockData.demoDevicesForCount(1);
  assert.equal(m.board.resolveBoardMode(single), "goal");
  assert.equal(single.name, "Morning Stretch");
  const boards = m.mockData.demoDevicesForCount(3);
  assert.deepEqual(boards.map((board) => m.board.resolveBoardMode(board)), ["goal", "simple", "goal"]);
  const simple = boards[1];
  assert.equal(m.board.buildBoardCells(simple).length, 8);
  assert.equal(m.stats.simpleBoardStats(simple).streak, 9);
  assert.equal(simple.recordedDaysTotal, m.stats.simpleBoardStats(simple).daysLogged);
});

test("demo: switching mode keeps every logged day and sets the goal from this week on", () => {
  const [goal] = m.mockData.demoDevicesForCount(1);
  const doneBefore = goal.days.flat().filter(Boolean).length;
  const simple = m.demo.switchDemoBoardMode(goal, { boardMode: "simple", weeklyTarget: goal.weeklyTarget });
  assert.equal(simple.boardMode, "simple");
  assert.equal(simple.days.flat().filter(Boolean).length, doneBefore);
  assert.equal(simple.weekTargets[0], 0);
  assert.equal(simple.weekTargets[1], goal.weeklyTarget);
  assert.equal(simple.anchorDate, goal.habitStartedOnLocal);
  assert.equal(simple.weeklyTarget, goal.weeklyTarget); // remembered

  const back2 = m.demo.switchDemoBoardMode(simple, { boardMode: "goal", weeklyTarget: 5 });
  assert.equal(back2.boardMode, "goal");
  assert.equal(back2.weekTargets[0], 5);
  assert.equal(back2.days.flat().filter(Boolean).length, doneBefore);
  assert.deepEqual(m.board.buildBoardCells(back2).slice(0, 7), m.board.buildBoardCells({ ...goal, weekTargets: back2.weekTargets }).slice(0, 7));

  const [, simpleDemo] = m.mockData.demoDevicesForCount(2);
  const asGoal = m.demo.switchDemoBoardMode(simpleDemo, { boardMode: "goal", weeklyTarget: 4 });
  const cells = m.board.buildBoardCells(asGoal);
  assert.ok(cells[7].slice(1).every((cell) => cell === "socket" || cell === "future")); // Simple weeks: no goal, dark
  assert.equal(m.demo.recalculateDemoTotals(asGoal).successfulWeeksTotal, cells[7].filter((cell) => cell === "weekSuccess").length);
});

// Week judging review 2 (N2): the start-week rule follows the board's
// firmware. Boards with the recipe engine judge the start week from the start
// date; older boards (1.0.x) keep the first-done-day grace, as before 5762c89.
// The switch (judgesStartWeekFromStartDate) can go once no pre-2.0.0 boards remain.
test("the start-week rule follows the board's firmware", () => {
  const statusRow = (entity) =>
    m.board.buildBoardCells(entity)[7].map((cell) => (cell === "weekSuccess" ? "G" : cell === "weekFail" ? "R" : ".")).join("");
  // Started on Wednesday two weeks back, goal 3, nothing pressed.
  const quiet = device({ anchor: "2026-11-25", mode: "goal" });
  assert.equal(m.board.judgesStartWeekFromStartDate(quiet), false);
  assert.equal(statusRow(quiet).slice(0, 3), ".R.", "old board: an empty start week is graced");
  assert.equal(statusRow({ ...quiet, recipeCaps: 1 }).slice(0, 3), ".RR", "engine board: 5 days left, goal 3: judged");
  // Pressed only on Saturday of the start week (too late for 3 days).
  const late = device({ anchor: "2026-11-25", mode: "goal", done: ["2026-11-28"] });
  assert.equal(statusRow(late).slice(0, 3), ".R.", "old board: the first done day came too late");
  assert.equal(statusRow({ ...late, recipeCaps: 1 }).slice(0, 3), ".RR");
  // Started on Saturday, goal 3: dark on both (old: nothing done; engine: 2 days < 3).
  const saturday = device({ anchor: "2026-11-28", mode: "goal" });
  assert.equal(statusRow(saturday).slice(0, 3), ".R.");
  assert.equal(statusRow({ ...saturday, recipeCaps: 1 }).slice(0, 3), ".R.");
  // Pressed on Wednesday and Thursday of a Monday start week: early enough for
  // the old grace, a full week for the new rule: red on both.
  const early = device({ anchor: "2026-11-23", mode: "goal", done: ["2026-11-25", "2026-11-26"] });
  assert.equal(statusRow(early).slice(0, 3), ".RR");
  assert.equal(statusRow({ ...early, recipeCaps: 1 }).slice(0, 3), ".RR");
});
