// What the Home Screen widgets show, and when. Pure: tested in tests/home-widget.test.mjs.
//
// A widget can't ask the board: iOS shows what the app left behind, also days later, and the button
// on the board may have been pressed since. So a widget only shows what the board confirmed, says
// from when that is once it is over an hour old, and never calls a day missed that it heard nothing about.

import { accentOf } from "@/lib/accent";
import { buildBoardCells, getMergedPalette, isSimpleBoard, buildDayLookup, resolveCurrentWeekTarget, resolveSimpleAnchor, simpleCellDate } from "@/lib/board";
import { addLocalDays, daysBetween } from "@/lib/board-layout";
import { boardStatsForMode, simpleBoardStats } from "@/lib/board-stats";
import { latestConnectionActivityAt } from "@/lib/device-connection";
import { sanitizeCustomPalette } from "@/lib/device-settings";
import { buildRuntimeBoardProjection, getLogicalToday } from "@/lib/runtime-board-projection";
import type { AddOneDevice, PixelCellState } from "@/types/addone";

/**
 * One light: d a logged day, g a week at its goal, m a missed week, t today while it is open,
 * u a day the app heard nothing about, o an unlit light, . a light that has no day yet.
 */
export type WidgetLight = "d" | "g" | "m" | "t" | "u" | "o" | ".";

/** iOS keeps this in a store that can't hold null, so what is missing is left out. */
export interface WidgetBoard {
  id: string;
  name: string;
  /** Light colors: a logged day, a week at its goal, a missed week. */
  colors: [day: string, goal: string, missed: string];
  /** For the progress line and "Done today". */
  accent: string;
  /** What the case was printed in; left out for speckled white. */
  caseColor?: string;
  /** Eight rows of 21 lights (WidgetLight), as on the board. */
  rows: string[];
  /** Eight large lights: the week and its goal, or the last eight days of a board without a goal. */
  week: { labels: string[]; lights: string; today: number };
  /** This week and its goal, or the streak of a board without a goal. */
  count: number;
  goal?: number;
  doneToday: boolean;
  /** From when this is, once that matters: long for a line of its own, short for a corner. */
  asOf?: { long: string; short: string };
}

export interface WidgetContent {
  boards: WidgetBoard[];
  /** The app's own address, for a tap. */
  link: string;
}

export interface WidgetMoment {
  date: Date;
  content: WidgetContent;
}

/** This long after the last word from the board, an open day says from when it is. */
export const WIDGET_FRESH_MS = 60 * 60_000;
/** A widget moves on to the new day this many times without the app; after that it keeps its date. */
export const WIDGET_DAYS_AHEAD = 7;

const DAY_LETTERS = ["S", "M", "T", "W", "T", "F", "S"];

function weekday(localDate: string) {
  return new Date(`${localDate}T00:00:00.000Z`).getUTCDay();
}

/** The last moment the app knows this board's state for, and the board's day at that moment. */
function lastWord(device: AddOneDevice, now: Date) {
  if (device.isProjectedBeyondSnapshot) {
    // The board has a new day the app has not seen yet. Before it, only the snapshot counts.
    const at = device.lastSnapshotAt ? new Date(device.lastSnapshotAt) : null;
    const yesterday = addLocalDays(device.logicalToday, -1);
    const day = at ? getLogicalToday(device.timezone, device.resetTime, at) : yesterday;
    return { at, day: day < yesterday ? day : yesterday };
  }

  // Not "now" for a connected board: without a connection, the app keeps an old list that still says so.
  const heard = latestConnectionActivityAt(device);
  return { at: heard === null ? null : new Date(Math.min(heard, now.getTime())), day: device.logicalToday };
}

/** The board as it looks at a later moment if nothing else happens. */
function deviceAt(device: AddOneDevice, at: Date): AddOneDevice {
  if (getLogicalToday(device.timezone, device.resetTime, at) === device.logicalToday || !device.dateGrid) {
    return device;
  }

  const { dateGrid, days, logicalToday, today, weekTargets } = buildRuntimeBoardProjection({
    fallbackWeeklyTarget: resolveCurrentWeekTarget(device),
    now: at,
    resetTime: device.resetTime,
    snapshot: {
      boardDays: device.days,
      currentWeekStart: device.dateGrid[device.today.weekIndex][0],
      todayRow: device.today.dayIndex,
      weekTargets: device.weekTargets,
    },
    timezone: device.timezone,
    weekStart: device.weekStart,
  });
  return { ...device, dateGrid, days, logicalToday, today, weekTargets };
}

function isBlack(hex: string) {
  const value = parseInt(hex.replace("#", ""), 16);
  return Number.isNaN(value) || Math.max(value >> 16, (value >> 8) & 255, value & 255) < 24;
}

function lights(device: AddOneDevice, knownDay: string, blackMissed: boolean): string[] {
  const simple = isSimpleBoard(device);
  const dateOf = (row: number, col: number) => (simple ? simpleCellDate(device, row, col) : device.dateGrid?.[col]?.[row]) ?? null;
  const unheard = (localDate: string | null) => localDate !== null && localDate > knownDay && localDate <= device.logicalToday;

  const light = (state: PixelCellState, row: number, col: number): WidgetLight => {
    if (state === "done") return "d";
    if (state === "weekSuccess") return "g";
    if (state === "weekFail") {
      // The goal may have been reached on a day the app heard nothing about.
      const open = Array.from({ length: 7 }, (_, day) => dateOf(day, col)).some(unheard);
      return open || blackMissed ? "o" : "m";
    }
    if (state === "future") return ".";
    if (!simple && row === 7) return "o";
    const localDate = dateOf(row, col);
    if (localDate === device.logicalToday) return "t";
    return unheard(localDate) ? "u" : "o";
  };

  return buildBoardCells(device).map((cells, row) => cells.map((state, col) => light(state, row, col)).join(""));
}

function weekOf(device: AddOneDevice, rows: string[], knownDay: string): WidgetBoard["week"] {
  if (!isSimpleBoard(device)) {
    const col = device.today.weekIndex;
    const dates = device.dateGrid?.[col] ?? [];
    return {
      labels: [...Array.from({ length: 7 }, (_, day) => DAY_LETTERS[dates[day] ? weekday(dates[day]) : (day + 1) % 7]), "Goal"],
      lights: rows.map((row) => row[col]).join(""),
      today: device.today.dayIndex,
    };
  }

  const lookup = buildDayLookup(device);
  const start = resolveSimpleAnchor(device);
  const dates = Array.from({ length: 8 }, (_, index) => addLocalDays(device.logicalToday, index - 7));
  return {
    labels: dates.map((date) => DAY_LETTERS[weekday(date)]),
    lights: dates
      .map((date) => (date < start ? "." : lookup(date) ? "d" : date === device.logicalToday ? "t" : date > knownDay ? "u" : "o"))
      .join(""),
    today: 7,
  };
}

function asOf(input: { at: Date | null; day: string; doneToday: boolean; now: Date; today: string }): WidgetBoard["asOf"] {
  const { at, day, doneToday, now, today } = input;
  if (!at) {
    return { long: "Open AddOne to update", short: "Not updated" };
  }

  const age = daysBetween(day, today);
  if (age <= 0) {
    // A day that is done stays done. An open one may have been logged on the board since.
    if (doneToday || now.getTime() - at.getTime() < WIDGET_FRESH_MS) {
      return undefined;
    }
    const time = at.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return { long: `Updated ${time}`, short: time };
  }

  if (age === 1) {
    return { long: "Updated yesterday", short: "Yesterday" };
  }

  const date = new Date(`${day}T00:00:00.000Z`);
  const format = (options: Intl.DateTimeFormatOptions) => date.toLocaleDateString("en-US", { timeZone: "UTC", ...options });
  return age < WIDGET_DAYS_AHEAD
    ? { long: `Updated ${format({ weekday: "long" })}`, short: format({ weekday: "short" }) }
    : { long: `Updated ${format({ day: "numeric", month: "short" })}`, short: format({ day: "numeric", month: "short" }) };
}

/** One board as the widgets show it at `at`, from what the app knows at `now`. Without `at`, on the board's own day. */
export function widgetBoard(device: AddOneDevice, now: Date, at: Date | null = now): WidgetBoard {
  const heard = lastWord(device, now);
  const shown = at ? deviceAt(device, at) : device;
  // A board's settings can hold a color that is null, and iOS can't store that.
  const palette = getMergedPalette(device.paletteId, sanitizeCustomPalette(device.customPalette));
  const rows = lights(shown, heard.day, isBlack(palette.weekFail));
  const week = weekOf(shown, rows, heard.day);
  const doneToday = week.lights[week.today] === "d";
  const stats = boardStatsForMode(shown);
  const lastKnownDay = heard.day < shown.logicalToday ? heard.day : shown.logicalToday;

  // The sample boards (no `at`) live in their own fixed week, so a date would say nothing.
  const from = at ? asOf({ at: heard.at, day: heard.day, doneToday, now: at, today: shown.logicalToday }) : undefined;

  return {
    ...(from ? { asOf: from } : {}),
    accent: accentOf(palette),
    ...(device.caseColor ? { caseColor: device.caseColor } : {}),
    colors: [palette.dayOn, palette.weekSuccess, palette.weekFail],
    // A streak doesn't end on days the app heard nothing about.
    count: stats.mode === "goal" ? stats.thisWeek : simpleBoardStats({ ...shown, logicalToday: lastKnownDay }).streak,
    doneToday,
    ...(stats.mode === "goal" ? { goal: stats.thisWeekTarget } : {}),
    id: device.id,
    name: device.name,
    rows,
    week,
  };
}

/** The moments this board starts its next days. */
function nextDays(device: AddOneDevice, now: Date): number[] {
  const dayAt = (minute: number) => getLogicalToday(device.timezone, device.resetTime, new Date(minute * 60_000));
  /** The first minute of `day`, somewhere after `before` and up to `after`. */
  const startOf = (day: string, before: number, after: number) => {
    while (after - before > 1) {
      const middle = Math.floor((before + after) / 2);
      if (dayAt(middle) < day) before = middle;
      else after = middle;
    }
    return after;
  };

  const minute = Math.floor(now.getTime() / 60_000);
  const today = dayAt(minute);
  const starts: number[] = [];
  for (let index = 1; index <= WIDGET_DAYS_AHEAD; index += 1) {
    const day = addLocalDays(today, index);
    const last = starts[starts.length - 1];
    const usual = last + 24 * 60;
    if (last === undefined) starts.push(startOf(day, minute, minute + 26 * 60));
    else if (dayAt(usual) === day && dayAt(usual - 1) < day) starts.push(usual);
    // A change to or from summer time moves the start of the day, by less than an hour if it falls into the change.
    else starts.push(startOf(day, usual - 120, usual + 120));
  }
  return starts.map((start) => start * 60_000);
}

/**
 * What to do with the widgets now: show the boards, empty them, or leave them until the list is here.
 * After someone else signed in, the last person's boards go at once. `keptOwner`: whose boards they hold, if known.
 */
export function widgetsNext(input: { hasLoaded: boolean; keptOwner?: string; mode: string; owner: string; status: string }): "boards" | "empty" | "leave" {
  const { hasLoaded, keptOwner, mode, owner, status } = input;
  if (mode === "cloud" && status === "signedOut") return "empty";
  if (hasLoaded) return "boards";
  return status === "signedIn" && keptOwner !== undefined && keptOwner !== owner ? "empty" : "leave";
}

/** Everything the widgets show from now on, until the app runs again. */
export function widgetTimeline(
  devices: readonly AddOneDevice[],
  options: { link: string; now: Date; sample?: boolean },
): WidgetMoment[] {
  const { link, now, sample = false } = options;
  if (sample) {
    // The sample boards live in their own fixed week and never move on.
    const boards = devices.map((device) => widgetBoard(device, now, null));
    return [{ content: { boards, link }, date: now }];
  }

  // Each board changes only at its own times, so it is worked out only then.
  const changes = devices.map((device) => {
    const { at } = lastWord(device, now);
    const stale = at ? at.getTime() + WIDGET_FRESH_MS : 0;
    const times = [now.getTime(), ...(stale > now.getTime() ? [stale] : []), ...nextDays(device, now)].sort((left, right) => left - right);
    return times.map((time) => ({ board: widgetBoard(device, now, new Date(time)), time }));
  });
  const content = (time: number): WidgetContent => ({
    boards: changes.map((states) => states.filter((state) => state.time <= time)).map((states) => states[states.length - 1].board),
    link,
  });

  const moments: WidgetMoment[] = [{ content: content(now.getTime()), date: now }];
  const times = new Set(changes.flat().map(({ time }) => time));
  for (const time of [...times].sort((left, right) => left - right).slice(1)) {
    const next = content(time);
    if (JSON.stringify(next) !== JSON.stringify(moments[moments.length - 1].content)) {
      moments.push({ content: next, date: new Date(time) });
    }
  }
  return moments;
}
