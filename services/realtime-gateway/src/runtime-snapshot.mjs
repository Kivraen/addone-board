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

  // 0 = no goal that week (board modes: Simple). Old firmware sends 1..7.
  const normalized = value.map((entry) => normalizeInteger(entry));
  return normalized.every((entry) => entry !== null && entry >= 0 && entry <= 7) ? normalized : null;
}

const DAY_LOG_KEYS = ["bits", "end", "n"];

function isCalendarDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// Board modes day log, exactly as the contract and the database
// (day_log_json_is_valid) define it:
// {"end":"YYYY-MM-DD","n":168,"bits":"<42 lowercase hex characters>"}.
// Returns the object unchanged, or null when it is not that shape.
export function normalizeDayLog(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }

  const keys = Object.keys(value).sort();
  if (keys.length !== DAY_LOG_KEYS.length || keys.some((key, index) => key !== DAY_LOG_KEYS[index])) {
    return null;
  }

  if (value.n !== 168 || typeof value.bits !== "string" || !/^[0-9a-f]{42}$/.test(value.bits) || !isCalendarDate(value.end)) {
    return null;
  }

  return { bits: value.bits, end: value.end, n: 168 };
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

export function parseRuntimeSnapshotEvent(payload) {
  // Accepts the raw JSON string or an already-parsed object (the gateway parses
  // once, with a guard, before routing).
  const body = typeof payload === "string" ? JSON.parse(payload) : payload;
  const deviceAuthToken = normalizeText(body?.device_auth_token);
  const currentWeekStart = normalizeText(body?.current_week_start);
  const generatedAt = normalizeText(body?.generated_at);
  const revision = normalizeInteger(body?.revision);
  const todayRow = normalizeInteger(body?.today_row);
  const hasWeekTargets = body?.week_targets !== undefined && body?.week_targets !== null;
  const weekTargets = hasWeekTargets ? normalizeWeekTargets(body?.week_targets) : null;
  const boardDays = normalizeBoardDays(body?.board_days);
  const hasDayLog = body?.day_log !== undefined && body?.day_log !== null;
  const dayLog = hasDayLog ? normalizeDayLog(body?.day_log) : null;
  const settings =
    body?.settings && typeof body.settings === "object" && !Array.isArray(body.settings) ? body.settings : {};

  if (!deviceAuthToken || !currentWeekStart || boardDays === null) {
    return null;
  }

  if (revision === null || revision < 0) {
    return null;
  }

  if (todayRow === null || todayRow < 0 || todayRow > 6) {
    return null;
  }

  if (hasWeekTargets && weekTargets === null) {
    return null;
  }

  // A malformed day log is refused like malformed week targets: the database
  // would refuse the whole snapshot anyway.
  if (hasDayLog && dayLog === null) {
    return null;
  }

  return {
    boardDays,
    currentWeekStart,
    // Only present when the board sent one, so old-shape snapshots produce
    // exactly the call they always did.
    ...(dayLog ? { dayLog } : {}),
    deviceAuthToken,
    generatedAt,
    revision,
    settings,
    todayRow,
    weekTargets,
  };
}
