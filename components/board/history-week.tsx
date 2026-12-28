import { useState } from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";

import { StudioAction, StudioBack, StudioHeader } from "@/components/app/studio-controls";
import { BoardPhoto } from "@/components/board/board-photo";
import { ScreenScrollView } from "@/components/layout/screen-frame";
import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { accentOf } from "@/lib/accent";
import { buildBoardCells, isCellBeforeHabitStart, isSimpleBoard } from "@/lib/board";
import { columnAt } from "@/lib/board-photo";
import { withAlpha } from "@/lib/color";
import { resolveDeviceWeekTarget } from "@/lib/device-history-view";
import { columnRange, shortDate, spokenDate } from "@/lib/history-dates";
import { simpleColumnDates, simpleEditableColumnCount } from "@/lib/simple-history";
import type { AddOneDevice, BoardPalette } from "@/types/addone";

const c = theme.colors;

export function HistoryWeek({
  device,
  palette,
  col,
  select,
  toggle,
  back,
  save,
  saving,
  saveDisabled,
  online,
  refresh,
  refreshing,
}: {
  device: AddOneDevice;
  palette: BoardPalette;
  col: number;
  select: (col: number) => void;
  toggle: (row: number, col: number) => void;
  back: () => void;
  save: () => void;
  saving: boolean;
  saveDisabled: boolean;
  online: boolean;
  refresh: () => void;
  refreshing: boolean;
}) {
  const { fontScale, width: windowWidth } = useWindowDimensions();
  // A computer or a tablet with a tall window comes here too, and has nothing to turn.
  const widen = process.env.EXPO_OS === "web" && windowWidth >= 600 ? "Make the window wider" : "Turn the phone sideways";
  const [boardWidth, setBoardWidth] = useState(0);
  // Wide enough for "Wed" at every text size, so a weekday never breaks in two.
  const weekdayWidth = Math.round(63 * Math.max(1, fontScale / 1.3));
  const cells = buildBoardCells(device);
  // Simple: a column is 8 days from the anchor, with no goal. Goal: a calendar week.
  const simple = isSimpleBoard(device);
  const rowDates: (string | null)[] = simple ? simpleColumnDates(device, col) : device.dateGrid?.[col] ?? [];
  const dates = rowDates.filter((date): date is string => !!date);
  const count = cells.slice(0, simple ? 8 : 7).filter((row) => row[col] === "done").length;
  const target = resolveDeviceWeekTarget(device, col);
  const columnCount = simple ? simpleEditableColumnCount(device) : device.days.length;
  const range = (simple || dates.length === 7 ? columnRange(dates) : null) ?? "Dates unavailable";
  const isThisWeek = !simple && col === device.today.weekIndex;
  const logged = count === 1 ? "1 day" : `${count} days`;
  const summary = simple || target === 0 ? logged : `${count} of ${target} ${target === 1 ? "day" : "days"}`;
  const reached = !simple && target > 0 && count >= target;
  const canSelect = (next: number) => next >= (simple ? 0 : device.today.weekIndex) && next < columnCount;
  // An arrow points the way the selected column moves: the board has its newest week at the left.
  const step = (d: 1 | -1) => (
    <Pressable
      accessibilityLabel={simple ? (d > 0 ? "Earlier days" : "Later days") : d > 0 ? "Previous week" : "Next week"}
      accessibilityRole="button"
      disabled={!canSelect(col + d)}
      hitSlop={6}
      onPress={() => select(col + d)}
      style={({ pressed }) => ({ width: 38, height: 38, alignItems: "center", justifyContent: "center", borderRadius: 19, backgroundColor: withAlpha(c.textPrimary, 0.08), opacity: !canSelect(col + d) ? 0.3 : pressed ? 0.6 : 1 })}
    >
      <Icon color={c.textPrimary} name={d > 0 ? "chevron" : "back"} size={15} weight="semibold" />
    </Pressable>
  );
  return (
    <ScreenScrollView
      contentContainerStyle={{ paddingTop: 8 }}
      contentMaxWidth={theme.layout.narrowContentWidth}
      header={
        <StudioHeader
          action={<StudioAction accessibilityLabel="Save history" busy={saving} disabled={saveDisabled} label="Save" onPress={save} />}
          left={<StudioBack onPress={back} />}
          title="History"
        />
      }
    >
      <View style={{ gap: 24, paddingTop: 8 }}>
        <Pressable
          accessibilityLabel={(simple ? "21 columns of 8 days. Selected " : "21 weeks. Selected week ") + range + (isThisWeek ? ", this week" : "")}
          onLayout={(event) => setBoardWidth(event.nativeEvent.layout.width)}
          // With keys the two arrows below do the same.
          {...(process.env.EXPO_OS === "web" ? { role: "img" as const, tabIndex: -1 as const } : null)}
          onPress={(event) => {
            const next = columnAt(event.nativeEvent.locationX / Math.max(1, boardWidth));
            if (canSelect(next)) select(next);
          }}
        >
          <BoardPhoto cells={cells} column={col} palette={palette} />
        </Pressable>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          {step(-1)}
          <View accessibilityLiveRegion="polite" style={{ flex: 1, alignItems: "center", gap: 2 }}>
            <Text style={{ color: c.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.35, textAlign: "center" }}>{range}</Text>
            <Text style={{ color: reached ? accentOf(palette) : c.textSecondary, fontSize: 15, lineHeight: 20, letterSpacing: -0.15, textAlign: "center" }}>{isThisWeek ? `This week · ${summary}` : summary}</Text>
          </View>
          {step(1)}
        </View>
        {online ? null : (
          <SettingsGroup>
            <SettingsRow busy={refreshing} detail="You can look, but not change days until it is back." onPress={refreshing ? undefined : refresh} plain title="The board is offline" value={refreshing ? undefined : "Check again"} />
          </SettingsGroup>
        )}
        <SettingsGroup
          footer={
            simple
              ? `${widen} to edit all 21 columns.`
              : dates.some((_, row) => isCellBeforeHabitStart(device, row, col))
                ? "Dimmed days are before your habit started. Tap one to start earlier."
                : `${widen} to edit all 21 weeks.`
          }
        >
          {rowDates.map((date, row) => {
            if (!date) return null;
            const isToday = date === device.logicalToday;
            const future = date > device.logicalToday;
            const checked = cells[row][col] === "done";
            const earlier = isCellBeforeHabitStart(device, row, col);
            const disabled = future || !online || saving;
            return (
              <Pressable
                accessibilityLabel={
                  spokenDate(date) + (isToday ? ", today" : "") + (earlier ? ", before habit started" : "")
                }
                accessibilityRole="checkbox"
                accessibilityState={{ checked, disabled }}
                aria-checked={checked}
                disabled={disabled}
                key={date}
                onPress={() => toggle(row, col)}
                style={({ pressed }) => ({ minHeight: 54, flexDirection: "row", alignItems: "center", gap: 12, opacity: future ? 0.35 : pressed ? 0.6 : 1 })}
              >
                <Text numberOfLines={1} style={{ width: weekdayWidth, color: earlier ? c.textTertiary : c.textPrimary, fontSize: 17, fontWeight: "500", letterSpacing: -0.3 }}>
                  {spokenDate(date).slice(0, 3)}
                </Text>
                <Text style={{ flex: 1, color: c.textTertiary, fontSize: 17, letterSpacing: -0.3 }}>{isToday ? "Today" : shortDate(date)}</Text>
                <DayLight color={palette.dayOn} lit={checked} />
              </Pressable>
            );
          })}
        </SettingsGroup>
      </View>
    </ScreenScrollView>
  );
}

/** A day drawn as the light it is on the board. */
function DayLight({ color, lit }: { color: string; lit: boolean }) {
  return (
    <View
      style={{
        width: 26,
        height: 26,
        borderRadius: 7,
        borderCurve: "continuous",
        borderWidth: lit ? 0 : 1.5,
        borderColor: withAlpha(c.textPrimary, 0.2),
        backgroundColor: lit ? color : withAlpha(c.textPrimary, 0.04),
        boxShadow: lit ? `0 0 14px ${withAlpha(color, 0.45)}` : undefined,
      }}
    />
  );
}
