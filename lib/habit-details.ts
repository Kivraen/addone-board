export const DEFAULT_HABIT_NAME = "Main habit";
export const DEFAULT_MINIMUM_GOAL = "Do the smallest version that still counts.";
export const DEFAULT_WEEKLY_TARGET = 3;
export const HABIT_NAME_MAX_LENGTH = 40;
export const MINIMUM_GOAL_MAX_LENGTH = 64;
export const MINIMUM_GOAL_PLACEHOLDER = DEFAULT_MINIMUM_GOAL;

// Names the firmware ships with out of the factory or writes when it has no
// user-configured habit yet. Treated as placeholders on the Home screen so a
// user who never completed the habit step (e.g., onboarding interrupted mid-
// flow) still sees a meaningful fallback label instead of the raw firmware
// default leaking into the hero title.
const PLACEHOLDER_HABIT_NAMES = new Set(["", "addone", "addone-v1", "add1"]);

function normalized(value?: string | null) {
  return (value ?? "").replace(/\s+/g, " ").trim();
}

export function resolveHabitNameDraft(value?: string | null) {
  const trimmed = normalized(value);
  if (!trimmed || PLACEHOLDER_HABIT_NAMES.has(trimmed.toLowerCase())) {
    return DEFAULT_HABIT_NAME;
  }

  return trimmed;
}

export function normalizeHabitNameForSave(value?: string | null) {
  const trimmed = normalized(value);
  return trimmed || DEFAULT_HABIT_NAME;
}

export function normalizeMinimumGoalForSave(value?: string | null) {
  return normalized(value);
}

export function resolveMinimumGoalDraft(value?: string | null) {
  const trimmed = normalizeMinimumGoalForSave(value);
  return trimmed || DEFAULT_MINIMUM_GOAL;
}

// Display-ready label for the Home hero title. Returns the user's habit name
// if it's real, or DEFAULT_HABIT_NAME if the value is blank or a known
// firmware placeholder ("AddOne", "add1", etc). Keeps a never-empty title
// so the hero never shows as a naked factory placeholder.
export function homeHabitNameLabel(value?: string | null) {
  return resolveHabitNameDraft(value);
}

// Display-ready subtitle for the Home hero. Returns the user's daily goal
// if set, or DEFAULT_MINIMUM_GOAL as a gentle prompt otherwise. Previously
// returned null (no subtitle shown) — the empty slot read as "unfinished"
// after a user landed on Home with habit data never configured. A sensible
// default here makes a skipped habit step forgiving.
export function homeMinimumGoalLabel(value?: string | null) {
  const trimmed = normalizeMinimumGoalForSave(value);
  return trimmed || DEFAULT_MINIMUM_GOAL;
}
