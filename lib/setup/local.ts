// Setup without an account: what the page sends to the board as `setup_local`
// (firmware/src/local_setup.h, Docs/AddOne_Device_AP_Provisioning_Contract.md).
// The board then counts days on its own: no sign-in, no Wi-Fi, no server. The
// same command changes the habit or sets the clock again later.

import { checkHabitEntry, habitEntryMessage } from "./habit";
import type { HabitDraft, HabitEntryError, HabitField } from "./habit";
import type { BoardInfo } from "./types";

export interface LocalSettings {
  // "HH:MM", when a new day starts.
  dayReset: string;
  habit: HabitDraft;
  // IANA name, from the computer.
  timezone: string;
}

export type LocalField = HabitField | "day_reset";

export type LocalEntryError = HabitEntryError | "day_reset" | "name_too_long_for_board" | "timezone_missing";

// The board's own answers to setup_local, and the two ways the cable fails.
export type LocalSendError =
  | "busy"
  | "date_check"
  | "has_account"
  | "invalid_payload"
  | "send_failed"
  | "storage_failed"
  | "time_invalid"
  | "timezone_unknown";

export type LocalCheck = { ok: true; settings: LocalSettings } | { error: LocalEntryError; field: LocalField | null; ok: false };

// LocalSetup::kNameMaxBytes: the board counts bytes, not characters.
const BOARD_NAME_MAX_BYTES = 63;
const utf8 = new TextEncoder();

export function checkLocalEntry(raw: {
  dayReset?: string | null;
  habit: { mode?: unknown; name?: string | null; weeklyTarget?: unknown };
  timezone?: string | null;
}): LocalCheck {
  const habit = checkHabitEntry(raw.habit);
  if (!habit.ok) return habit;
  if (utf8.encode(habit.habit.name).length > BOARD_NAME_MAX_BYTES) return { error: "name_too_long_for_board", field: "name", ok: false };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(raw.dayReset ?? "")) return { error: "day_reset", field: "day_reset", ok: false };
  if (!raw.timezone) return { error: "timezone_missing", field: null, ok: false };
  return { ok: true, settings: { dayReset: raw.dayReset as string, habit: habit.habit, timezone: raw.timezone } };
}

export function localEntryMessage(error: LocalEntryError): string {
  switch (error) {
    case "day_reset":
      return "Pick the time your day starts.";
    case "name_too_long_for_board":
      return "The board cannot hold a name this long. Shorten it.";
    case "timezone_missing":
      return "Your browser does not say which time zone you are in. Set the time zone on this computer, then reload this page.";
    default:
      return habitEntryMessage(error);
  }
}

// The command's members (`utc` is the time it is sent). `confirmDate`: the
// board said this date would lose days ("date_check"), and it is right.
export function localCommand(settings: LocalSettings, utcSeconds: number, confirmDate = false): Record<string, unknown> {
  const { name, weeklyTarget } = settings.habit;
  return {
    day_reset: settings.dayReset,
    habit_name: name,
    recipe: weeklyTarget === null ? "simple" : "weekly_goal",
    schema_version: 1,
    timezone: settings.timezone,
    utc: utcSeconds,
    ...(confirmDate ? { confirm_date: true } : {}),
    ...(weeklyTarget === null ? {} : { weekly_target: weeklyTarget }),
  };
}

// setup_info `local`, or null when it is not a whole set of settings.
export function localSettingsFromInfo(value: unknown): LocalSettings | null {
  if (typeof value !== "object" || value === null) return null;
  const { day_reset, habit_name, recipe, timezone, weekly_target } = value as Record<string, unknown>;
  const check = checkLocalEntry({
    dayReset: typeof day_reset === "string" ? day_reset : null,
    habit: { mode: recipe === "weekly_goal" ? "goal" : "simple", name: typeof habit_name === "string" ? habit_name : null, weeklyTarget: weekly_target },
    timezone: typeof timezone === "string" ? timezone : null,
  });
  return check.ok ? check.settings : null;
}

// This firmware can run without an account, and no account owns the board.
// Older firmware does not report `standalone`: it needs an account.
export function canSetUpLocally(info: BoardInfo): boolean {
  return typeof info.standalone === "boolean" && info.ready_for_tracking !== true;
}
