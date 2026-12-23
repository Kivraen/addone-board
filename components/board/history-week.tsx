import {StudioAction, StudioBack, StudioTitle} from "@/components/app/studio-controls";
import { Ionicons } from "@expo/vector-icons";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { theme } from "@/constants/theme";
import { buildBoardCells, isCellBeforeHabitStart, isSimpleBoard } from "@/lib/board";
import { resolveDeviceWeekTarget } from "@/lib/device-history-view";
import { simpleColumnDates, simpleEditableColumnCount } from "@/lib/simple-history";
import type { AddOneDevice, BoardPalette } from "@/types/addone";

const c = theme.colors;
const web = process.env.EXPO_OS === "web";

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
  const insets = useSafeAreaInsets();
  const { fontScale, width } = useWindowDimensions();
  const narrow = width < 350;
  // Wide enough for "Wed" at every text size, so a weekday never breaks in two.
  const weekdayWidth = Math.round(63 * Math.max(1, fontScale / 1.3));
  const cells = buildBoardCells(device);
  // Simple: a column is 8 days from the anchor, with no goal. Goal: a calendar week.
  const simple = isSimpleBoard(device);
  const rowDates: (string | null)[] = simple ? simpleColumnDates(device, col) : device.dateGrid?.[col] ?? [];
  const dates = rowDates.filter((date): date is string => !!date);
  const fmt = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Date(date + "T12:00:00Z").toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
  const short = (date: string) => fmt(date, { month: "short", day: "numeric" });
  const count = cells.slice(0, simple ? 8 : 7).filter((row) => row[col] === "done").length;
  const target = resolveDeviceWeekTarget(device, col);
  const columnCount = simple ? simpleEditableColumnCount(device) : device.days.length;
  const range =
    dates.length > 0 && (simple || dates.length === 7)
      ? short(dates[0]) + " – " + short(dates[dates.length - 1]) + ", " + dates[dates.length - 1].slice(0, 4)
      : "Dates unavailable";
  return (
    <View style={{ flex: 1, paddingTop: insets.top + (web ? theme.layout.scrollTop : 4), paddingHorizontal: theme.layout.pagePadding, ...(web ? { width: "100%", maxWidth: theme.layout.narrowContentWidth + theme.layout.pagePadding * 2, alignSelf: "center" } : null) }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
        <StudioBack onPress={back}/>
        <StudioAction label="Save" accessibilityLabel="Save history" busy={saving} disabled={saveDisabled} onPress={save}/>
      </View>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 36, paddingTop: 15 }}
      >
        <StudioTitle title="History"/>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            marginTop: 6,
          }}
        >
          <Text numberOfLines={1} style={{ flex: 1, color: c.textSecondary, fontSize: 16 }}>
            {device.name}
          </Text>
          {simple ? (
            <Text style={{ color: c.textSecondary, fontWeight: "500", fontSize: 15 }}>
              {count === 1 ? "1 day logged" : `${count} days logged`}
            </Text>
          ) : (
            <Text
              style={{ color: target > 0 && count >= target ? c.accentSuccess : c.textSecondary, fontWeight: "500", fontSize: 15 }}
            >
              {target > 0 ? `${count} of ${target} ${target === 1 ? "day" : "days"}` : count === 1 ? "1 day" : `${count} days`}
            </Text>
          )}
        </View>
        <View
          accessible
          accessibilityLabel={(simple ? "21 columns of 8 days. Selected " : "21 weeks. Selected week ") + range}
          style={{ marginVertical: 19, gap: 5 }}
        >
          {cells.map((row, r) => (
            <View key={r} style={{ flexDirection: "row", justifyContent: "space-between" }}>
              {row.map((cell, i) => {
                const tint =
                  cell === "done"
                    ? palette.dayOn
                    : cell === "weekSuccess"
                      ? palette.weekSuccess
                      : cell === "weekFail"
                        ? palette.weekFail
                        : null;
                return (
                  <View key={i} style={{ flex: 1, alignItems: "center" }}>
                    <View
                      style={{
                        width: "58%",
                        aspectRatio: 1,
                        borderRadius: 2.2,
                        backgroundColor: tint || (i === col ? "#495C50" : "#252629"),
                        boxShadow: tint ? "0 0 6px " + tint + "44" : undefined,
                      }}
                    />
                  </View>
                );
              })}
            </View>
          ))}
          <View
            style={{
              position: "absolute",
              left: `${(col * 100) / 21}%`,
              width: "4.7619%",
              top: -5,
              bottom: -5,
              backgroundColor: "#ABF7C416",
              borderRadius: 7,
              borderWidth: 1,
              borderColor: "#B9FAD180",
            }}
          />
        </View>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            backgroundColor: c.bgElevated,
            borderRadius: 15, borderCurve:"continuous",borderWidth:1,borderColor: c.borderSoft,
            marginBottom: 10,
          }}
        >
          {([1, 0, -1] as const).map((d) => {
            if (!d)
              return (
                <Text
                  key={d}
                  style={{
                    fontSize: narrow ? 15 : 16,
                    fontWeight: "500",
                    letterSpacing: narrow ? -0.3 : 0,
                    color: c.textPrimary,
                    flexShrink: 1,
                    textAlign: "center",
                  }}
                >
                  {range}
                </Text>
              );
            const disabled = col + d < (simple ? 0 : device.today.weekIndex) || col + d >= columnCount;
            return (
              <Pressable
                key={d}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityLabel={simple ? (d > 0 ? "Earlier days" : "Later days") : d > 0 ? "Previous week" : "Next week"}
                onPress={() => select(col + d)}
                style={{
                  width: 50,
                  height: 46,
                  alignItems: "center",
                  justifyContent: "center",
                  opacity: disabled ? 0.25 : 1,
                }}
              >
                <Ionicons name={d > 0 ? "chevron-back" : "chevron-forward"} size={19} color={c.textPrimary} />
              </Pressable>
            );
          })}
        </View>
        {!online && (
          <Pressable
            disabled={refreshing}
            onPress={refresh}
            accessibilityRole="button"
            style={{ paddingVertical: 13 }}
          >
            <Text style={{ fontSize: 15, color: c.accentSuccess }}>
              {refreshing ? "Checking connection…" : "Read only · Tap to check connection"}
            </Text>
          </Pressable>
        )}
        {rowDates.map((date, row) => {
          if (!date) return null;
          const isToday = date === device.logicalToday;
          const future = date > device.logicalToday;
          const checked = cells[row][col] === "done";
          const earlier = isCellBeforeHabitStart(device, row, col);
          const disabled = future || !online || saving;
          return (
            <Pressable
              key={date}
              accessibilityRole="checkbox"
              accessibilityState={{ checked, disabled }}
              accessibilityLabel={
                fmt(date, { weekday: "long", month: "long", day: "numeric" }) +
                (isToday ? ", today" : "") +
                (earlier ? ", before habit started" : "")
              }
              disabled={disabled}
              onPress={() => toggle(row, col)}
              style={({ pressed }) => ({
                minHeight: 55,
                paddingVertical: 8,
                flexDirection: "row",
                alignItems: "center",
                paddingHorizontal: 13,
                gap: 12,
                borderBottomWidth: isToday ? 0 : 0.5,
                borderColor: c.strokeSubtle,
                borderRadius: isToday ? 14 : 0,
                backgroundColor: isToday ? "#16261E" : pressed ? c.bgSurface : "transparent",
                opacity: future ? 0.42 : 1,
              })}
            >
              <Text numberOfLines={1} style={{ width: weekdayWidth, fontSize: 17, fontWeight: "600", color: c.textPrimary }}>
                {fmt(date, { weekday: "short" })}
              </Text>
              <Text style={{ color: c.textSecondary, fontSize: 16, flex: 1 }}>{short(date)}</Text>
              {isToday && <Text style={{ fontSize: 13, color: c.accentSuccess }}>Today</Text>}
              <View
                style={{
                  width: 23,
                  height: 23,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: 7,
                  borderWidth: 1,
                  borderColor: checked || isToday ? c.accentSuccess : "#55565B",
                  backgroundColor: checked ? c.accentSuccess : "transparent",
                }}
              >
                {checked && <Ionicons name="checkmark" size={17} color={c.bgBase} />}
                {earlier && !checked && <Ionicons name="add" size={15} color={c.textSecondary} />}
              </View>
            </Pressable>
          );
        })}
        <Text style={{ color: c.textTertiary, marginTop: 16, lineHeight: 19, fontSize: 14 }}>
          {simple
            ? "Rotate to edit all 21 columns."
            : dates.some((_, row) => isCellBeforeHabitStart(device, row, col))
              ? "Tap + to move the habit start date earlier."
              : "Rotate to edit the full 21-week grid."}
        </Text>
      </ScrollView>
    </View>
  );
}
