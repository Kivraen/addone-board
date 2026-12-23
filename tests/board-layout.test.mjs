// The app's board layout against the cases the board firmware is tested with
// (tests/fixtures/board-layout/ and tests/fixtures/board-recipe/). Both sides
// must draw the same picture from the same days.

import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { loadBoardModeModules, readFixtureCases } from "./board-modes-loader.mjs";

let m;
let layoutCases;
let recipeCases;

before(async () => {
  m = await loadBoardModeModules();
  layoutCases = await readFixtureCases("board-layout");
  recipeCases = await readFixtureCases("board-recipe");
});

after(async () => {
  await m?.cleanup();
});

const KNOWN_FILES = new Set(["cells.json", "pictures.json", "week-status.json", "day-log.json", "recipes.json"]);

function modeOf(recipeId) {
  return recipeId === "simple" ? "simple" : "goal";
}

// A board as the app holds it, from a fixture's anchor, today, day log and week goals.
function fixtureDevice(input) {
  const currentWeekStart = m.layout.weekStartOf(input.today);
  const dateGrid = Array.from({ length: 21 }, (_, col) =>
    Array.from({ length: 7 }, (_, row) => m.layout.goalDateForCell({ col, currentWeekStart, row })),
  );
  const log = input.day_log ? m.recipe.parseDayLog(input.day_log) : null;
  assert.ok(!input.day_log || log, "the fixture day log parses");
  const dayLog = log?.days ?? {};
  return {
    anchorDate: input.anchor,
    boardMode: modeOf(input.recipe),
    dateGrid,
    dayLog,
    days: dateGrid.map((week) => week.map((localDate) => Boolean(dayLog[localDate]))),
    habitStartedOnLocal: input.anchor,
    historyEraStartedAt: null,
    logicalToday: input.today,
    // The fixtures are the recipe-engine firmware's pictures.
    recipeCaps: 1,
    recordedDaysTotal: 0,
    resetTime: "00:00",
    successfulWeeksTotal: 0,
    timezone: "UTC",
    today: { dayIndex: m.layout.daysBetween(currentWeekStart, input.today), weekIndex: 0 },
    weekTargets: input.week_targets ?? null,
    weeklyTarget: input.week_targets?.[0] || 3,
  };
}

function picture(device) {
  const cells = m.board.buildBoardCells(device);
  const simple = device.boardMode === "simple";
  return cells.map((row, rowIndex) =>
    row
      .map((cell) => {
        if (rowIndex === 7 && !simple) {
          return cell === "weekSuccess" ? "S" : cell === "weekFail" ? "F" : ".";
        }

        return cell === "done" ? "#" : ".";
      })
      .join(""),
  );
}

test("the shared fixtures are all files the app knows how to check", () => {
  const files = new Set([...layoutCases, ...recipeCases].map((entry) => entry.file));
  assert.ok(files.size >= 5, "board-layout and board-recipe fixtures are present");
  for (const file of files) {
    if (!KNOWN_FILES.has(file)) {
      console.log(`# fixture file not checked by the app yet: ${file}`);
    }
  }
});

test("cells: every day lands where the board draws it", () => {
  const cases = layoutCases.filter((entry) => entry.file === "cells.json");
  assert.ok(cases.length > 0);
  for (const { expected, input, name } of cases) {
    const cell = m.layout.cellForDay({ anchor: input.anchor, day: input.day, mode: modeOf(input.recipe), today: input.today });
    if (expected.drawn) {
      assert.deepEqual(cell, { col: expected.col, row: expected.row }, name);
    } else {
      assert.equal(cell, null, name);
    }
  }
});

test("cells: the Simple layout reads back the same date from the cell", () => {
  for (const { expected, input, name } of layoutCases.filter((entry) => entry.file === "cells.json")) {
    if (input.recipe !== "simple" || !expected.drawn) continue;
    assert.equal(
      m.layout.simpleDateForCell({ anchor: input.anchor, col: expected.col, row: expected.row, today: input.today }),
      input.day,
      name,
    );
  }
});

test("pictures: the app's grid matches the board's picture for both modes", () => {
  const cases = layoutCases.filter((entry) => entry.file === "pictures.json");
  assert.ok(cases.length > 0);
  for (const { expected, input, name } of cases) {
    assert.deepEqual(picture(fixtureDevice(input)), expected.rows, name);
  }
});

test("week status: the app's status row follows the board's rule", () => {
  const cases = layoutCases.filter((entry) => entry.file === "week-status.json");
  assert.ok(cases.length > 0);
  // Today is a Sunday, so the current week is complete on screen.
  const today = "2026-06-14";
  const currentWeekStart = "2026-06-08";
  for (const { expected, input, name } of cases) {
    const col = input.current_week ? 0 : 1;
    const weekStart = m.layout.addLocalDays(currentWeekStart, -7 * col);
    const firstInEra = [0, 1, 2, 3, 4, 5, 6].find((day) => input.in_era_mask & (1 << day));
    const anchor = firstInEra === undefined ? m.layout.addLocalDays(weekStart, 7) : m.layout.addLocalDays(weekStart, firstInEra);
    const dayLog = {};
    for (let day = 0; day < 7; day += 1) {
      dayLog[m.layout.addLocalDays(weekStart, day)] = Boolean(input.done_mask & (1 << day));
    }

    const device = fixtureDevice({
      anchor,
      day_log: m.recipe.encodeDayLog({ days: dayLog, end: today }),
      recipe: "weekly_goal",
      today,
      week_targets: Array.from({ length: 21 }, () => input.target),
    });
    const status = m.board.buildBoardCells(device)[7][col];
    assert.equal(status === "weekSuccess" ? 1 : status === "weekFail" ? 0 : -1, expected.status, name);
  }
});

test("day log: encoding and reading match the board's bits", () => {
  const cases = recipeCases.filter((entry) => entry.file === "day-log.json");
  assert.ok(cases.length > 0);
  for (const { expected, input, name } of cases) {
    if (input.done_days) {
      const days = Object.fromEntries(input.done_days.map((day) => [day, true]));
      const encoded = m.recipe.encodeDayLog({ days, end: input.end, n: input.n });
      assert.equal(encoded.bits, expected.bits, name);
      const parsed = m.recipe.parseDayLog(encoded);
      assert.ok(parsed, name);
      assert.deepEqual(
        Object.entries(parsed.days).filter(([, done]) => done).map(([day]) => day).sort(),
        [...input.done_days].sort(),
        name,
      );
    } else {
      const parsed = m.recipe.parseDayLog({ bits: input.bits, end: input.end, n: input.n });
      assert.equal(Boolean(parsed), expected.valid, name);
    }
  }
});

test("recipes: the app accepts exactly the recipes the board accepts", () => {
  const cases = recipeCases.filter((entry) => entry.file === "recipes.json");
  assert.ok(cases.length > 0);
  for (const { expected, input, name } of cases) {
    const mode = m.recipe.parseBoardRecipe(input.json);
    assert.equal(mode !== null, expected.valid, name);
    if (expected.valid) {
      assert.equal(m.recipe.recipeIdForMode(mode), expected.id, name);
    }
  }
});
