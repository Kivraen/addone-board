// Board modes as the board reports them (Docs/plans/board-recipes-design.md,
// "Contract (v1)"). Pure: reads snapshot fields, never decides for the board.
//
// The app calls the two modes Simple and Goal; the recipe ids are `simple` and
// `weekly_goal`. A snapshot without a recipe is a board on older firmware or a
// board that kept its weekly goal: Goal mode, drawn exactly as before.

import { addLocalDays, isLocalDate } from "@/lib/board-layout";
import type { BoardMode } from "@/types/addone";

export type { BoardMode };
export type BoardRecipeId = "simple" | "weekly_goal";

export const SIMPLE_RECIPE = {
  v: 1,
  id: "simple",
  step: "day",
  mark: "toggle",
  layout: { rows: 8, block: 8, align: "anchor" },
  goal: null,
} as const;

export const WEEKLY_GOAL_RECIPE = {
  v: 1,
  id: "weekly_goal",
  step: "day",
  mark: "toggle",
  layout: { rows: 7, block: 7, align: "monday" },
  goal: { per: "week" },
} as const;

export const DAY_LOG_MAX_DAYS = 256;

export function recipeIdForMode(mode: BoardMode): BoardRecipeId {
  return mode === "simple" ? "simple" : "weekly_goal";
}

export function recipeForMode(mode: BoardMode) {
  return mode === "simple" ? SIMPLE_RECIPE : WEEKLY_GOAL_RECIPE;
}

export function modeForRecipeId(value: unknown): BoardMode | null {
  return value === "simple" ? "simple" : value === "weekly_goal" ? "goal" : null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function hasExactlyKeys(value: Record<string, unknown>, keys: string[]) {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function sameShape(value: unknown, expected: unknown): boolean {
  if (expected === null || typeof expected !== "object") {
    return value === expected;
  }

  if (!isPlainObject(value)) {
    return false;
  }

  const expectedRecord = expected as Record<string, unknown>;
  const keys = Object.keys(expectedRecord);
  return hasExactlyKeys(value, keys) && keys.every((key) => sameShape(value[key], expectedRecord[key]));
}

const RECIPE_MAX_BYTES = 256;

function utf8Length(text: string) {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }

  return bytes;
}

/**
 * The strict JSON subset the board accepts for a recipe: objects, plain strings
 * (no escapes), non-negative integers without leading zeros, and null. No
 * duplicate keys, nothing after the value. Returns undefined when refused.
 */
function parseStrictRecipeText(text: string): unknown {
  let index = 0;
  const fail = Symbol("fail");
  const skipSpace = () => {
    while (index < text.length && " \t\n\r".includes(text[index])) index += 1;
  };
  const parseValue = (): unknown => {
    skipSpace();
    const char = text[index];
    if (char === "{") {
      index += 1;
      const result: Record<string, unknown> = {};
      skipSpace();
      if (text[index] === "}") {
        index += 1;
        return result;
      }

      for (;;) {
        skipSpace();
        const key = parseString();
        if (key === fail || Object.prototype.hasOwnProperty.call(result, key as string)) return fail;
        skipSpace();
        if (text[index] !== ":") return fail;
        index += 1;
        const value = parseValue();
        if (value === fail) return fail;
        result[key as string] = value;
        skipSpace();
        if (text[index] === ",") {
          index += 1;
          continue;
        }

        if (text[index] === "}") {
          index += 1;
          return result;
        }

        return fail;
      }
    }

    if (char === "\"") return parseString();
    if (text.startsWith("null", index)) {
      index += 4;
      return null;
    }

    const number = /^(0|[1-9][0-9]*)(?![0-9.eE+-])/.exec(text.slice(index));
    if (number) {
      index += number[0].length;
      return Number(number[0]);
    }

    return fail;
  };
  const parseString = (): string | typeof fail => {
    if (text[index] !== "\"") return fail;
    const end = text.indexOf("\"", index + 1);
    if (end < 0) return fail;
    const value = text.slice(index + 1, end);
    if (/[\\\u0000-\u001f]/.test(value)) return fail;
    index = end + 1;
    return value;
  };

  const value = parseValue();
  skipSpace();
  return value === fail || index !== text.length ? undefined : value;
}

/** The mode a recipe describes, or null for anything the contract refuses. Accepts the object or its JSON text. */
export function parseBoardRecipe(value: unknown): BoardMode | null {
  let recipe = value;
  if (typeof recipe === "string") {
    if (utf8Length(recipe) > RECIPE_MAX_BYTES) {
      return null;
    }

    recipe = parseStrictRecipeText(recipe);
  }

  if (sameShape(recipe, SIMPLE_RECIPE)) {
    return "simple";
  }

  if (sameShape(recipe, WEEKLY_GOAL_RECIPE)) {
    return "goal";
  }

  return null;
}

export interface ParsedDayLog {
  /** Logged days by local date, for every day the log covers (true and false). */
  days: Record<string, boolean>;
  end: string;
  n: number;
}

/**
 * The board's dated day log: `{"end":"YYYY-MM-DD","n":168,"bits":"<hex>"}`.
 * Bit i (byte i div 8, mask 1 << (i mod 8)) is day `end - i`.
 */
export function parseDayLog(value: unknown): ParsedDayLog | null {
  let log = value;
  if (typeof log === "string") {
    try {
      log = JSON.parse(log);
    } catch {
      return null;
    }
  }

  if (!isPlainObject(log)) {
    return null;
  }

  const { bits, end, n } = log;
  if (!isLocalDate(end) || typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > DAY_LOG_MAX_DAYS) {
    return null;
  }

  if (typeof bits !== "string" || !/^[0-9a-f]*$/.test(bits) || bits.length !== Math.ceil(n / 8) * 2) {
    return null;
  }

  // Bits past day n - 1 must be clear.
  const lastByte = Number.parseInt(bits.slice(-2), 16);
  if (n % 8 !== 0 && lastByte >> (n % 8) !== 0) {
    return null;
  }

  const days: Record<string, boolean> = {};
  for (let i = 0; i < n; i += 1) {
    const byte = Number.parseInt(bits.slice(Math.floor(i / 8) * 2, Math.floor(i / 8) * 2 + 2), 16);
    days[addLocalDays(end, -i)] = (byte & (1 << (i % 8))) !== 0;
  }

  return { days, end, n };
}

/** The day-log encoding of `days` (the inverse of parseDayLog); used by demo data and tests. */
export function encodeDayLog(input: { days: Record<string, boolean>; end: string; n?: number }) {
  const n = input.n ?? 168;
  const bytes = new Array<number>(Math.ceil(n / 8)).fill(0);
  for (let i = 0; i < n; i += 1) {
    if (input.days[addLocalDays(input.end, -i)]) {
      bytes[Math.floor(i / 8)] |= 1 << (i % 8);
    }
  }

  return { end: input.end, n, bits: bytes.map((byte) => byte.toString(16).padStart(2, "0")).join("") };
}

export interface SnapshotBoardModeFields {
  anchorDate: string | null;
  dayLog: Record<string, boolean> | null;
  mode: BoardMode;
  recipeCaps: number;
  recipeFallback: boolean;
}

/** A capability number in a snapshot's settings (recipe_caps, animation_caps); 0 when the board reports none. */
export function readCaps(value: unknown) {
  const numeric = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
}

/**
 * Reads the mode fields of a runtime snapshot. `settings` is the snapshot's
 * settings object; `dayLog` the top-level day_log (null when the board sent
 * none: the caller keeps reading board_days). No recipe means Goal.
 */
export function readSnapshotBoardMode(input: { dayLog?: unknown; settings?: unknown }): SnapshotBoardModeFields {
  const settings = isPlainObject(input.settings) ? input.settings : {};
  const hasRecipe = settings.recipe !== undefined && settings.recipe !== null;
  const parsedMode = hasRecipe ? parseBoardRecipe(settings.recipe) : null;
  // A recipe the app cannot read is shown as Goal, the picture older apps draw.
  const mode: BoardMode = parsedMode ?? "goal";
  const anchorDate = isLocalDate(settings.anchor_date) ? settings.anchor_date : null;
  const dayLog = parseDayLog(input.dayLog ?? settings.day_log ?? null);

  return {
    anchorDate,
    dayLog: dayLog?.days ?? null,
    mode,
    recipeCaps: readCaps(settings.recipe_caps),
    recipeFallback: settings.recipe_fallback === true,
  };
}

/** Whether a board can switch modes: its snapshot says recipe_caps >= 1, or the cloud records recipe_engine >= 1. */
export function boardSupportsModes(entity: { recipeCaps?: number | null }) {
  return (entity.recipeCaps ?? 0) >= 1;
}
