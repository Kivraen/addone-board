// The board's days as the signed-in account has them, drawn by the app's own
// rules (lib/board.ts). The serial link does not report days; the account gets
// them from the board itself, so a press of the button shows up here too.

import { getMergedPalette, buildBoardCells } from "../../../lib/board";
import { modeForRecipeId, readSnapshotBoardMode } from "../../../lib/board-recipe";
import type { CloudBackend } from "../../../lib/setup/cloud";
import { buildRuntimeBoardProjection, normalizeWeekStart } from "../../../lib/runtime-board-projection";
import type { AddOneDevice, PixelCellState, WeekStart } from "../../../types/addone";
import type { BoardPixel } from "./page-rules";

type Row = Record<string, unknown>;

const DEVICE_COLUMNS =
  "id,timezone,day_reset_time,week_start,weekly_target,palette_preset,palette_custom,recipe_id,recipe_engine,recovery_state,last_factory_reset_at";
const SNAPSHOT_COLUMNS = "board_days,current_week_start,today_row,week_targets,settings,day_log,generated_at,created_at";

const text = (value: unknown) => (typeof value === "string" ? value : null);
const time = (value: unknown) => Date.parse(text(value) ?? "") || 0;

// One light for each lit cell, in the board's own colours. A dark colour is an
// unlit light ("Sky" uses black for a missed week).
export function pixelsFromCells(cells: PixelCellState[][], colors: { done: string; weekFail: string; weekSuccess: string }): BoardPixel[] {
  const pixels: BoardPixel[] = [];
  cells.forEach((cellsInRow, row) =>
    cellsInRow.forEach((state, col) => {
      const color = state === "done" || state === "weekFail" || state === "weekSuccess" ? colors[state] : null;
      if (color && /^#[0-9a-f]{6}$/i.test(color) && Math.max(...[1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16))) >= 24) {
        pixels.push({ col, color: color as `#${string}`, row });
      }
    }),
  );
  return pixels;
}

// null: the board is not in this account, or has not reported since it was set up.
export async function readLiveBoard(backend: Pick<CloudBackend, "rpc" | "select">, hardwareUid: string): Promise<BoardPixel[] | null> {
  const device = (await backend.select("devices", { hardware_uid: `eq.${hardwareUid}`, limit: "1", select: DEVICE_COLUMNS }))[0] as Row | undefined;
  const deviceId = text(device?.id);
  if (!device || !deviceId || device.recovery_state === "recovering") return null;
  const [snapshots, allMetrics] = await Promise.all([
    backend.select("device_runtime_snapshots", { device_id: `eq.${deviceId}`, limit: "1", order: "generated_at.desc,created_at.desc", select: SNAPSHOT_COLUMNS }),
    backend.rpc("list_device_history_metrics_for_user", {}),
  ]);
  const snapshot = snapshots[0] as Row | undefined;
  const metrics = (Array.isArray(allMetrics) ? (allMetrics as Row[]) : []).find((row) => row.device_id === deviceId);
  // Without the habit's start, weeks from before it would be drawn as missed.
  if (!snapshot || !metrics) return null;
  // As the app: days from before a reset or an earlier habit are not this board's.
  if (Math.max(time(snapshot.created_at), time(snapshot.generated_at)) < Math.max(time(device.last_factory_reset_at), time(metrics.history_era_started_at))) return null;

  const timezone = text(device.timezone) ?? "UTC";
  const resetTime = text(device.day_reset_time) ?? "00:00";
  const weeklyTarget = Number(metrics.current_weekly_target ?? device.weekly_target);
  const projection = buildRuntimeBoardProjection({
    fallbackWeeklyTarget: weeklyTarget,
    resetTime,
    snapshot: {
      boardDays: snapshot.board_days,
      currentWeekStart: String(snapshot.current_week_start),
      todayRow: Number(snapshot.today_row),
      weekTargets: snapshot.week_targets,
    },
    timezone,
    visibleWeekTargets: metrics.visible_week_targets ?? null,
    weekStart: normalizeWeekStart((text(device.week_start) ?? "monday") as WeekStart),
  });
  const settings = (snapshot.settings ?? {}) as Row;
  const mode = readSnapshotBoardMode({ dayLog: snapshot.day_log ?? null, settings });
  const cells = buildBoardCells({
    anchorDate: mode.anchorDate,
    boardMode: settings.recipe != null ? mode.mode : (modeForRecipeId(device.recipe_id) ?? mode.mode),
    dateGrid: projection.dateGrid,
    dayLog: mode.dayLog,
    days: projection.days,
    habitStartedOnLocal: text(metrics.current_habit_started_on_local),
    historyEraStartedAt: text(metrics.history_era_started_at),
    logicalToday: projection.logicalToday,
    recipeCaps: Math.max(mode.recipeCaps, Number(device.recipe_engine) || 0),
    resetTime,
    timezone,
    today: projection.today,
    weekTargets: projection.weekTargets,
    weeklyTarget,
  } as unknown as AddOneDevice);
  const custom = typeof device.palette_custom === "object" && device.palette_custom !== null ? device.palette_custom : {};
  const palette = getMergedPalette(text(device.palette_preset) ?? "classic", custom);
  return pixelsFromCells(cells, { done: palette.dayOn, weekFail: palette.weekFail, weekSuccess: palette.weekSuccess });
}
