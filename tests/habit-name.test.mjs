import assert from "node:assert/strict";
import test from "node:test";
import {
  HABIT_NAME_MAX_LENGTH,
  normalizeHabitNameForSave,
  homeHabitNameLabel,
  resolveHabitNameDraft,
} from "../lib/habit-details.ts";

test("a full two-line name survives draft, save and Home display", () => {
  const name = "Exercise And Sleep Well Every Single Day";
  assert.equal(name.length, HABIT_NAME_MAX_LENGTH);
  const saved = normalizeHabitNameForSave(resolveHabitNameDraft(name));
  assert.equal(homeHabitNameLabel(saved), name);
  assert.equal(homeHabitNameLabel(saved.replace("Sleep ", "Sleep\n")), name);
});

import { homeText } from "../lib/home-type.ts";
import { MINIMUM_GOAL_MAX_LENGTH } from "../lib/habit-details.ts";

// Simulate a proportional face. The iOS implementation obtains real SF widths.
const measure = (lines, size) =>
  lines.map((line) => Array.from(line).reduce((w, c) => w + size * (c === "i" ? 0.2 : c === "W" ? 0.95 : 0.5), 0));

test("the same character count can require different layouts", () => {
  const short = homeText("iiiiiiii iiiiiiii", 380, 1, true, measure);
  const long = homeText("WWWWWWWW WWWWWWWW", 380, 1, true, measure);
  assert.ok(short.fontSize > long.fontSize);
  assert.equal(short.text.includes("\n"), false);
  assert.equal(long.text, "WWWWWWWW\nWWWWWWWW");
});

test("normal titles, near fits and balanced multi-word titles", () => {
  const title = (name) => homeText(name, 380, 1, true, measure);
  assert.equal(title("Run").fontSize, 56);
  assert.equal(title("Morning Stretch").text, "Morning Stretch");
  assert.equal(title("Exercise And Sleep Well Every Single Day").text, "Exercise And Sleep\nWell Every Single Day");
  assert.equal(title("Exercise And Sleep I").text, "Exercise\nAnd Sleep I");
});

test("long goals wrap without reducing body copy below 16 points", () => {
  const goal = "At least 15 minutes of exercise and 8 hours of sleep every night";
  assert.equal(goal.length, MINIMUM_GOAL_MAX_LENGTH);
  for (const width of [280, 328, 350, 386]) {
    const layout = homeText(goal, width, 1, false, measure);
    assert.equal(layout.text.replace("\n", " "), goal);
    assert.ok(layout.fontSize >= 16);
    assert.equal(homeText(goal, width, 1.6, false, measure).text, goal);
  }
});

test("very wide words keep all characters without a one-letter last line", () => {
  const word = "W".repeat(40);
  const layout = homeText(word, 380, 1, true, measure);
  const lines = layout.text.split("\n");
  assert.equal(lines.join(""), word);
  assert.ok(lines.every((line) => line.length >= 10));
  assert.ok(layout.fontSize >= 25);
});

test("large text keeps the longest word of a name whole", () => {
  const measure = (lines, size) => lines.map((line) => line.length * size * 0.6);
  const { fontSize, text } = homeText("Morning exercise", 350, 3, true, measure);
  assert.equal(text, "Morning exercise");
  assert.ok("exercise".length * fontSize * 3 * 0.6 <= 350);
  assert.equal(homeText("Go run", 350, 1.4, true, measure).fontSize, 40);
});
