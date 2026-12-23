import { normalizeDayLog } from "./runtime-snapshot.mjs";

const RECIPE_IDS = new Set(["simple", "weekly_goal"]);
const RECIPE_MAX_BYTES = 256;

// Board modes: the recipe the board draws. Checked lightly here (an object
// naming one of the two contract recipes, at most 256 bytes); the database
// compares it exactly.
function normalizeRecipe(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  if (value.v !== 1 || !RECIPE_IDS.has(value.id)) {
    return null;
  }

  return Buffer.byteLength(JSON.stringify(value), "utf8") <= RECIPE_MAX_BYTES ? value : null;
}

function normalizeText(value, fallback = null) {
  if (typeof value !== "string") {
    return fallback;
  }

  const normalized = value.trim();
  return normalized.length > 0 ? normalized : fallback;
}

function normalizeInteger(value) {
  const normalized = Number(value);
  return Number.isInteger(normalized) ? normalized : null;
}

function normalizeWeekTargets(value) {
  if (!Array.isArray(value) || value.length !== 21) {
    return null;
  }

  const normalized = value.map((entry) => normalizeInteger(entry));
  // 0 = no goal that week (board modes).
  return normalized.every((entry) => entry !== null && entry >= 0 && entry <= 7) ? normalized : null;
}

function normalizeBoardDays(value) {
  if (!Array.isArray(value) || value.length !== 21) {
    return null;
  }

  const normalized = value.map((week) => {
    if (!Array.isArray(week) || week.length !== 7) {
      return null;
    }

    return week.every((day) => typeof day === "boolean") ? week : null;
  });

  return normalized.every((week) => week !== null) ? normalized : null;
}

export function parseFriendCelebrationReadyEvent(payload) {
  // Accepts the raw JSON string or an already-parsed object (the gateway parses
  // once, with a guard, before routing).
  const body = typeof payload === "string" ? JSON.parse(payload) : payload;
  const deviceAuthToken = normalizeText(body?.device_auth_token);
  const sourceLocalDate = normalizeText(body?.source_local_date);
  const currentWeekStart = normalizeText(body?.current_week_start);
  const palettePreset = normalizeText(body?.palette_preset, "classic");
  const emittedAt = normalizeText(body?.emitted_at);
  const todayRow = normalizeInteger(body?.today_row);
  const weeklyTarget = normalizeInteger(body?.weekly_target);
  const hasWeekTargets = body?.week_targets !== undefined && body?.week_targets !== null;
  const weekTargets = hasWeekTargets ? normalizeWeekTargets(body?.week_targets) : null;
  const boardDays = normalizeBoardDays(body?.board_days);
  const hasRecipe = body?.recipe !== undefined && body?.recipe !== null;
  const recipe = hasRecipe ? normalizeRecipe(body.recipe) : null;
  const hasDayLog = body?.day_log !== undefined && body?.day_log !== null;
  const dayLog = hasDayLog ? normalizeDayLog(body.day_log) : null;
  const paletteCustom =
    body?.palette_custom && typeof body.palette_custom === "object" && !Array.isArray(body.palette_custom)
      ? body.palette_custom
      : {};

  if (!deviceAuthToken || !sourceLocalDate || !currentWeekStart || boardDays === null) {
    return null;
  }

  if (todayRow === null || todayRow < 0 || todayRow > 6) {
    return null;
  }

  if (weeklyTarget === null || weeklyTarget < 1 || weeklyTarget > 7) {
    return null;
  }

  if (hasWeekTargets && weekTargets === null) {
    return null;
  }

  if ((hasRecipe && recipe === null) || (hasDayLog && dayLog === null)) {
    return null;
  }

  return {
    boardDays,
    currentWeekStart,
    deviceAuthToken,
    emittedAt,
    paletteCustom,
    palettePreset,
    sourceLocalDate,
    todayRow,
    weeklyTarget,
    weekTargets,
    // Only when the board sent them, so an old board's call is unchanged.
    ...(recipe ? { recipe } : {}),
    ...(dayLog ? { dayLog } : {}),
  };
}
