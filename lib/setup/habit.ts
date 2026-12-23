// The habit step of a new board (design 1.1 step 11), the same with and
// without an account. It suggests a Goal called "Main habit"
// (Docs/plans/board-recipes-design.md, "Words on screen"), which the
// person keeps or changes:
//
//   name          required; whitespace runs become one space, then trimmed
//                 (the app's normaliser in lib/habit-details.ts); at most
//                 HABIT_NAME_MAX_LENGTH; "Main habit" to start with
//   mode          "simple" (no goal) or "goal"; Goal to start with
//   weekly target Goal only: 1 to 7, DEFAULT_WEEKLY_TARGET to start with.
//                 Simple has none: null, which is what
//                 update_active_habit_metadata_from_app takes for Simple.
//
// Lengths count UTF-16 code units, as the page's input maxlength does.

import { DEFAULT_WEEKLY_TARGET, HABIT_NAME_MAX_LENGTH, normalizeMinimumGoalForSave } from "../habit-details";

export { DEFAULT_WEEKLY_TARGET, HABIT_NAME_MAX_LENGTH };

// The contract's default habit name (board-recipes-design.md, "Words on screen").
export const DEFAULT_SETUP_HABIT_NAME = "Main habit";

export type HabitMode = "simple" | "goal";

export interface HabitDraft {
  name: string;
  // null: Simple (no goal). 1..7: Goal, that many days a week.
  weeklyTarget: number | null;
}

// What the form starts with, and what "Skip for now" saves.
export const DEFAULT_SETUP_HABIT: HabitDraft = { name: DEFAULT_SETUP_HABIT_NAME, weeklyTarget: DEFAULT_WEEKLY_TARGET };

export type HabitEntryError = "name_missing" | "name_too_long" | "mode" | "weekly_target";

export type HabitField = "name" | "mode" | "weekly_target";

export type HabitCheck = { habit: HabitDraft; ok: true } | { error: HabitEntryError; field: HabitField; ok: false };

const HABIT_ENTRY_MESSAGES: Record<HabitEntryError, string> = {
  mode: "Pick Simple or Goal.",
  name_missing: "Name your habit.",
  name_too_long: `Keep the name to ${HABIT_NAME_MAX_LENGTH} characters.`,
  weekly_target: "Pick 1 to 7 days.",
};

export function habitEntryMessage(error: HabitEntryError): string {
  return HABIT_ENTRY_MESSAGES[error];
}

// The app trims and collapses its texts with this one rule.
export function normalizeHabitText(value?: string | null): string {
  return normalizeMinimumGoalForSave(value);
}

export function habitMode(habit: HabitDraft): HabitMode {
  return habit.weeklyTarget === null ? "simple" : "goal";
}

// `mode` may be left out: then no weekly target (null, undefined or "") means
// Simple and anything else is a Goal that must be 1..7.
export function checkHabitEntry(raw: { mode?: unknown; name?: string | null; weeklyTarget?: unknown }): HabitCheck {
  const name = normalizeHabitText(raw.name);
  if (name.length === 0) return { error: "name_missing", field: "name", ok: false };
  if (name.length > HABIT_NAME_MAX_LENGTH) return { error: "name_too_long", field: "name", ok: false };
  const noTarget = raw.weeklyTarget === null || raw.weeklyTarget === undefined || raw.weeklyTarget === "";
  const mode = raw.mode === undefined ? (noTarget ? "simple" : "goal") : raw.mode;
  if (mode === "simple") return { habit: { name, weeklyTarget: null }, ok: true };
  if (mode !== "goal") return { error: "mode", field: "mode", ok: false };
  const weeklyTarget = typeof raw.weeklyTarget === "string" && /^\d+$/.test(raw.weeklyTarget) ? Number(raw.weeklyTarget) : raw.weeklyTarget;
  if (typeof weeklyTarget !== "number" || !Number.isInteger(weeklyTarget) || weeklyTarget < 1 || weeklyTarget > 7) {
    return { error: "weekly_target", field: "weekly_target", ok: false };
  }
  return { habit: { name, weeklyTarget }, ok: true };
}

export function sameHabit(a: HabitDraft | null, b: HabitDraft | null): boolean {
  return Boolean(a && b && a.name === b.name && a.weeklyTarget === b.weeklyTarget);
}
