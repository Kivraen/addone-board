import { paletteById } from "@/constants/palettes";
import { getMergedPalette, resolveBoardMode, resolveCurrentWeekTarget } from "@/lib/board";
import { getDeviceTimezoneStatus } from "@/lib/device-timezone";
import { MINIMUM_GOAL_MAX_LENGTH, normalizeHabitNameForSave, normalizeMinimumGoalForSave } from "@/lib/habit-details";
import { AddOneDevice, BoardMode, BoardPalette, DeviceSettingsPatch } from "@/types/addone";

export type EditablePaletteRole = "off" | "on" | "weekSuccess" | "weekFail";

const SUPPORTED_CUSTOM_PALETTE_KEYS: Array<keyof BoardPalette> = [
  "dayOn",
  "socket",
  "socketEdge",
  "weekFail",
  "weekSuccess",
];

export interface DeviceSettingsDraft {
  autoBrightness: boolean;
  /** Simple (no goal) or Goal. In Simple, weeklyTarget is the remembered goal. */
  boardMode: BoardMode;
  brightness: number;
  customPalette: Partial<BoardPalette>;
  habitName: string;
  minimumGoal: string;
  paletteId: string;
  resetTime: string;
  timezone: string;
  weeklyTarget: number;
}

export interface DeviceSettingsDraftValidation {
  brightness?: string;
  habitName?: string;
  minimumGoal?: string;
  resetTime?: string;
  timezone?: string;
  isValid: boolean;
}

export function getPaletteLabel(paletteId: string, overrideLabel?: string | null) {
  const normalizedOverride = overrideLabel?.replace(/\s+/g, " ").trim();
  if (normalizedOverride) {
    return normalizedOverride;
  }

  return paletteById[paletteId]?.name ?? "Classic";
}

function clampByte(value: number) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function componentToHex(value: number) {
  return clampByte(value).toString(16).padStart(2, "0").toUpperCase();
}

function parseHex(hex: string) {
  const normalized = hex.replace("#", "").trim();
  if (!/^[0-9A-Fa-f]{6}$/.test(normalized)) {
    return null;
  }

  return {
    blue: Number.parseInt(normalized.slice(4, 6), 16),
    green: Number.parseInt(normalized.slice(2, 4), 16),
    red: Number.parseInt(normalized.slice(0, 2), 16),
  };
}

export function hexToRgb(hex: string) {
  const parsed = parseHex(hex);
  if (!parsed) {
    return { blue: 0, green: 0, red: 0 };
  }

  return parsed;
}

export function normalizeHexColor(value: string) {
  const parsed = parseHex(value);
  if (!parsed) {
    return null;
  }

  return `#${componentToHex(parsed.red)}${componentToHex(parsed.green)}${componentToHex(parsed.blue)}`;
}

export function deriveBoardSocketColor(socketEdge: string) {
  const parsed = parseHex(socketEdge);
  if (!parsed) {
    return "#090909";
  }

  return `#${componentToHex(parsed.red * 0.62)}${componentToHex(parsed.green * 0.62)}${componentToHex(parsed.blue * 0.62)}`;
}

export function sanitizeCustomPalette(customPalette?: Partial<BoardPalette>) {
  const sanitized: Partial<BoardPalette> = {};
  if (!customPalette) {
    return sanitized;
  }

  for (const key of SUPPORTED_CUSTOM_PALETTE_KEYS) {
    const value = customPalette[key];
    if (typeof value !== "string") {
      continue;
    }

    const normalized = normalizeHexColor(value);
    if (normalized) {
      sanitized[key] = normalized;
    }
  }

  return sanitized;
}

export function createSettingsDraftFromDevice(device: AddOneDevice, minimumGoal = device.dailyMinimum): DeviceSettingsDraft {
  return {
    autoBrightness: device.autoBrightness,
    boardMode: resolveBoardMode(device),
    brightness: device.brightness,
    customPalette: sanitizeCustomPalette(device.customPalette),
    habitName: device.name,
    minimumGoal,
    paletteId: paletteById[device.paletteId] ? device.paletteId : "classic",
    resetTime: device.resetTime,
    timezone: device.timezone,
    weeklyTarget: resolveCurrentWeekTarget(device),
  };
}

export function normalizeDraft(draft: DeviceSettingsDraft): DeviceSettingsDraft {
  return {
    ...draft,
    boardMode: draft.boardMode === "simple" ? "simple" : "goal",
    brightness: Math.max(0, Math.min(100, Math.round(draft.brightness))),
    customPalette: sanitizeCustomPalette(draft.customPalette),
    habitName: draft.habitName,
    minimumGoal: draft.minimumGoal,
    paletteId: paletteById[draft.paletteId] ? draft.paletteId : "classic",
    resetTime: draft.resetTime,
    timezone: draft.timezone,
    weeklyTarget: Math.max(1, Math.min(7, Math.round(draft.weeklyTarget))),
  };
}

export function validateSettingsDraft(draft: DeviceSettingsDraft): DeviceSettingsDraftValidation {
  const errors: Omit<DeviceSettingsDraftValidation, "isValid"> = {};
  if (!draft.habitName.trim()) {
    errors.habitName = "Enter a habit name.";
  }

  if (draft.minimumGoal.length > MINIMUM_GOAL_MAX_LENGTH) {
    errors.minimumGoal = `Use up to ${MINIMUM_GOAL_MAX_LENGTH} characters for the daily minimum.`;
  }

  const timezoneStatus = getDeviceTimezoneStatus(draft.timezone);
  if (timezoneStatus.kind === "unknown") {
    errors.timezone = "Choose a supported regional timezone or a fixed UTC offset.";
  }

  if (!/^\d{2}:\d{2}$/.test(draft.resetTime)) {
    errors.resetTime = "Use 24-hour format like 00:00.";
  } else {
    const [hours, minutes] = draft.resetTime.split(":").map(Number);
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
      errors.resetTime = "Use 24-hour format like 00:00.";
    }
  }

  if (!Number.isFinite(draft.brightness) || draft.brightness < 0 || draft.brightness > 100) {
    errors.brightness = "Choose a brightness between 0 and 100.";
  }

  return {
    ...errors,
    isValid: Object.keys(errors).length === 0,
  };
}

export function areCustomPalettesEqual(left?: Partial<BoardPalette>, right?: Partial<BoardPalette>) {
  const normalizedLeft = sanitizeCustomPalette(left);
  const normalizedRight = sanitizeCustomPalette(right);
  return SUPPORTED_CUSTOM_PALETTE_KEYS.every((key) => normalizedLeft[key] === normalizedRight[key]);
}

export function areSettingsDraftsEqual(left: DeviceSettingsDraft, right: DeviceSettingsDraft) {
  return (
    left.autoBrightness === right.autoBrightness &&
    (left.boardMode ?? "goal") === (right.boardMode ?? "goal") &&
    left.brightness === right.brightness &&
    left.habitName === right.habitName &&
    normalizeMinimumGoalForSave(left.minimumGoal) === normalizeMinimumGoalForSave(right.minimumGoal) &&
    left.paletteId === right.paletteId &&
    left.resetTime === right.resetTime &&
    left.timezone === right.timezone &&
    left.weeklyTarget === right.weeklyTarget &&
    areCustomPalettesEqual(left.customPalette, right.customPalette)
  );
}

export function buildSettingsPatchFromDraft(base: DeviceSettingsDraft, draft: DeviceSettingsDraft): DeviceSettingsPatch | null {
  const patch: DeviceSettingsPatch = {};

  if (draft.timezone.trim() !== base.timezone.trim()) {
    patch.timezone = draft.timezone.trim();
  }

  if (draft.resetTime !== base.resetTime) {
    patch.day_reset_time = `${draft.resetTime}:00`;
  }

  if (draft.paletteId !== base.paletteId) {
    patch.palette_preset = draft.paletteId;
  }

  if (draft.paletteId !== base.paletteId || !areCustomPalettesEqual(base.customPalette, draft.customPalette)) {
    patch.palette_custom = buildResolvedPaletteCustom(draft.paletteId, draft.customPalette);
    if (patch.palette_preset === undefined) {
      patch.palette_preset = draft.paletteId;
    }
  }

  if (draft.autoBrightness !== base.autoBrightness) {
    patch.ambient_auto = draft.autoBrightness;
  }

  if (draft.brightness !== base.brightness) {
    patch.brightness = draft.brightness;
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/** Everything a save has to send for this draft, the habit as well as the board's settings. Null when there is nothing to send. */
export function buildSettingsSave(base: DeviceSettingsDraft, draft: DeviceSettingsDraft) {
  const habitName = normalizeHabitNameForSave(draft.habitName);
  const dailyMinimum = normalizeMinimumGoalForSave(draft.minimumGoal);
  const settingsPatch = buildSettingsPatchFromDraft(base, draft);
  const modeChanged = (base.boardMode ?? "goal") !== (draft.boardMode ?? "goal");
  // In Simple the goal number is only remembered; changing it alone sends nothing the board shows.
  const goalChanged = base.weeklyTarget !== draft.weeklyTarget && (draft.boardMode !== "simple" || modeChanged);
  const minimumChanged = normalizeMinimumGoalForSave(base.minimumGoal) !== dailyMinimum;
  /** The board has to confirm it. The smallest version of the habit is only in the cloud. */
  const needsBoard = !!settingsPatch || modeChanged || goalChanged || normalizeHabitNameForSave(base.habitName) !== habitName;
  if (!needsBoard && !minimumChanged) return null;
  return { needsBoard, values: { boardMode: draft.boardMode, dailyMinimum, habitName, settingsPatch, weeklyTarget: draft.weeklyTarget } };
}

export function buildDraftSummary(draft: DeviceSettingsDraft, paletteLabelOverride?: string | null) {
  const palette = getMergedPalette(draft.paletteId, draft.customPalette);
  const trimmedHabitName = draft.habitName.trim() || "Untitled";
  const trimmedMinimumGoal = normalizeMinimumGoalForSave(draft.minimumGoal);
  const weeklyTargetLabel =
    draft.boardMode === "simple"
      ? "No goal"
      : draft.weeklyTarget === 1
        ? "1 day each week"
        : `${draft.weeklyTarget} days each week`;
  const timezoneStatus = getDeviceTimezoneStatus(draft.timezone);

  return {
    appearance: {
      brightness: draft.autoBrightness ? "Auto brightness" : `Brightness ${draft.brightness}%`,
      colors: [palette.dayOn, palette.weekSuccess, palette.weekFail],
      paletteLabel: getPaletteLabel(draft.paletteId, paletteLabelOverride),
    },
    habit: trimmedMinimumGoal ? `${trimmedHabitName} · ${trimmedMinimumGoal}` : draft.boardMode === "simple" ? trimmedHabitName : `${trimmedHabitName} · ${draft.weeklyTarget} days`,
    routine: [trimmedHabitName, weeklyTargetLabel, trimmedMinimumGoal].filter(Boolean).join(" · "),
    time: `${timezoneStatus.label} · ${draft.resetTime}`,
  };
}

export function getDraftPalette(draft: DeviceSettingsDraft) {
  return getMergedPalette(draft.paletteId, draft.customPalette);
}

export function buildResolvedPaletteCustom(paletteId: string, customPalette?: Partial<BoardPalette>) {
  const palette = getMergedPalette(paletteId, customPalette);
  return sanitizeCustomPalette({
    dayOn: palette.dayOn,
    socket: palette.socket,
    socketEdge: palette.socketEdge,
    weekFail: palette.weekFail,
    weekSuccess: palette.weekSuccess,
  });
}

export function getEditablePaletteRoleColor(draft: DeviceSettingsDraft, role: EditablePaletteRole) {
  const palette = getDraftPalette(draft);
  switch (role) {
    case "off":
      return palette.socketEdge;
    case "on":
      return palette.dayOn;
    case "weekSuccess":
      return palette.weekSuccess;
    case "weekFail":
      return palette.weekFail;
  }
}

export function setEditablePaletteRoleColor(draft: DeviceSettingsDraft, role: EditablePaletteRole, value: string): DeviceSettingsDraft {
  const normalized = normalizeHexColor(value);
  if (!normalized) {
    return draft;
  }

  const nextDraft = normalizeDraft(draft);
  const preset = paletteById[nextDraft.paletteId] ?? paletteById.classic;
  const nextCustom = sanitizeCustomPalette(nextDraft.customPalette);

  if (role === "off") {
    const nextSocket = deriveBoardSocketColor(normalized);
    if (normalized === preset.socketEdge) {
      delete nextCustom.socketEdge;
    } else {
      nextCustom.socketEdge = normalized;
    }

    if (nextSocket === preset.socket) {
      delete nextCustom.socket;
    } else {
      nextCustom.socket = nextSocket;
    }
  }

  if (role === "on") {
    if (normalized === preset.dayOn) {
      delete nextCustom.dayOn;
    } else {
      nextCustom.dayOn = normalized;
    }
  }

  if (role === "weekSuccess") {
    if (normalized === preset.weekSuccess) {
      delete nextCustom.weekSuccess;
    } else {
      nextCustom.weekSuccess = normalized;
    }
  }

  if (role === "weekFail") {
    if (normalized === preset.weekFail) {
      delete nextCustom.weekFail;
    } else {
      nextCustom.weekFail = normalized;
    }
  }

  return {
    ...nextDraft,
    customPalette: nextCustom,
  };
}

export function resetEditablePaletteRoleToPreset(draft: DeviceSettingsDraft, role: EditablePaletteRole): DeviceSettingsDraft {
  return setEditablePaletteRoleColor(draft, role, getEditablePaletteRoleColor({ ...draft, customPalette: {} }, role));
}

export function resetPaletteToPreset(draft: DeviceSettingsDraft): DeviceSettingsDraft {
  return {
    ...normalizeDraft(draft),
    customPalette: buildResolvedPaletteCustom(draft.paletteId),
  };
}

export function rgbToHex(red: number, green: number, blue: number) {
  return `#${componentToHex(red)}${componentToHex(green)}${componentToHex(blue)}`;
}

export function hexToHsv(hex: string) {
  const parsed = parseHex(hex);
  if (!parsed) {
    return { h: 0, s: 0, v: 1 };
  }

  const red = parsed.red / 255;
  const green = parsed.green / 255;
  const blue = parsed.blue / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const delta = max - min;

  let h = 0;
  if (delta !== 0) {
    if (max === red) {
      h = 60 * (((green - blue) / delta) % 6);
    } else if (max === green) {
      h = 60 * ((blue - red) / delta + 2);
    } else {
      h = 60 * ((red - green) / delta + 4);
    }
  }

  if (h < 0) {
    h += 360;
  }

  return {
    h,
    s: max === 0 ? 0 : delta / max,
    v: max,
  };
}

export function hsvToHex(h: number, s: number, v: number) {
  const hue = ((h % 360) + 360) % 360;
  const chroma = v * s;
  const segment = hue / 60;
  const x = chroma * (1 - Math.abs((segment % 2) - 1));
  let red = 0;
  let green = 0;
  let blue = 0;

  if (segment >= 0 && segment < 1) {
    red = chroma;
    green = x;
  } else if (segment < 2) {
    red = x;
    green = chroma;
  } else if (segment < 3) {
    green = chroma;
    blue = x;
  } else if (segment < 4) {
    green = x;
    blue = chroma;
  } else if (segment < 5) {
    red = x;
    blue = chroma;
  } else {
    red = chroma;
    blue = x;
  }

  const match = v - chroma;
  return rgbToHex((red + match) * 255, (green + match) * 255, (blue + match) * 255);
}
