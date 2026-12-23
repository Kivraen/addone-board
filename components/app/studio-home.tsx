import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, RadialGradient, Stop, Rect } from "react-native-svg";
import { SymbolView } from "expo-symbols";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useMemo, type ReactNode } from "react";
import { requireOptionalNativeModule } from "expo";
import { homeText, type MeasureHomeText } from "@/lib/home-type";
import type { SimpleBoardStats } from "@/lib/board-stats";
import type { HomeDesignProps } from "./home-designs";

const boardModule = requireOptionalNativeModule<{ measureHomeText?: MeasureHomeText }>("AddOneBoard");
const measure: MeasureHomeText | undefined = boardModule?.measureHomeText
  ? (...args) => boardModule.measureHomeText!(...args)
  : undefined;

const accent = "#A5F6CE";
const white = "#F8F9FA";
const gray = "#ADAFB4";
const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  spread: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  center: { justifyContent: "center", alignItems: "center" },
  press: { transform: [{ scale: 0.972 }], opacity: 0.82 },
  circle: {
    borderRadius: 24,
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#FFFFFF1D",
  },
});

// Simple boards: Streak (the last 7 days lit as a run), Days logged (the
// column trend, as in Goal) and Last 30 days (one thin bar per day).
function simpleTotals(p: HomeDesignProps, stats: SimpleBoardStats) {
  const recent = stats.last30Days;
  return [
    {
      label: "Streak",
      n: stats.streak,
      total: null,
      plot: Array.from({ length: 7 }, (_, j) => ({ on: j >= 7 - Math.min(7, stats.streak), height: 7 })),
      radius: 4,
      gap: 4,
      align: "center" as const,
      width: "27%" as const,
    },
    {
      label: "Days logged",
      n: stats.daysLogged,
      total: null,
      plot: p.trend.map((value) => ({ on: value > 0, height: 3 + value * 2.6 })),
      radius: 1.5,
      gap: 2,
      align: "flex-end" as const,
      width: "30%" as const,
    },
    {
      label: "Last 30 days",
      n: stats.last30,
      total: 30,
      plot: recent.map((on) => ({ on, height: 16 })),
      radius: 1,
      gap: 1,
      align: "center" as const,
      width: "30%" as const,
    },
  ];
}

function Register({ data: p }: { data: HomeDesignProps }) {
  const { width } = useWindowDimensions();
  const small = width < 390;
  if (p.simple) {
    return (
      <View style={s.spread}>
        {simpleTotals(p, p.simple).map(({ label, n, total, plot, radius, gap, align, width: itemWidth }) => (
          <View
            key={label}
            accessible
            accessibilityLabel={label + ", " + n + (total ? " of " + total : "")}
            style={{ width: itemWidth, gap: 5 }}
          >
            <View style={{ height: 24, flexDirection: "row", alignItems: align, gap, marginBottom: 7 }} accessible={false}>
              {plot.map((bar, j) => (
                <View
                  key={j}
                  style={{
                    flex: 1,
                    height: bar.height,
                    backgroundColor: bar.on ? accent : "#373A3E",
                    borderRadius: radius,
                    boxShadow: bar.on ? "0 0 8px #85FFBB30" : undefined,
                  }}
                />
              ))}
            </View>
            <Text
              adjustsFontSizeToFit
              numberOfLines={1}
              style={{
                fontSize: small ? 33 : 37,
                letterSpacing: -1.4,
                fontWeight: "500",
                color: white,
                fontVariant: ["tabular-nums"],
              }}
            >
              {n}
              {!!total && (
                <Text style={{ color: "#969BA1", fontSize: small ? 19 : 22, fontWeight: "400", letterSpacing: -0.7 }}>
                  {" / " + total}
                </Text>
              )}
            </Text>
            <Text
              adjustsFontSizeToFit
              numberOfLines={1}
              style={{ fontSize: 14, color: gray, fontWeight: "500", letterSpacing: -0.12 }}
            >
              {label}
            </Text>
          </View>
        ))}
      </View>
    );
  }
  const totals = [
    [p.count, p.target, "This week"],
    [p.successful, p.weeks, "Weeks at goal"],
    [p.days, null, "Days logged"],
  ] as const;
  return (
    <View style={s.spread}>
      {totals.map(([n, total, label], i) => {
        // The final plot is the available history, oldest week on the left.
        const count = i === 0 ? Math.max(1, Math.min(total ?? 1, 7)) : i === 1 ? 24 : p.trend.length;
        const filled = Math.round((count * n) / Math.max(1, total ?? 1));
        return (
          <View
            key={label}
            accessible
            accessibilityLabel={label + ", " + n + (total ? " of " + total : "")}
            style={{ width: i === 1 ? "30%" : "27%", gap: 5 }}
          >
            <View
              style={{
                height: 24,
                flexDirection: "row",
                alignItems: i === 2 ? "flex-end" : "center",
                gap: i === 0 ? 4 : 2,
                marginBottom: 7,
              }}
              accessible={false}
            >
              {Array.from({ length: count }, (_, j) => {
                const on = i === 2 ? p.trend[j] > 0 : j < filled;
                return (
                  <View
                    key={j}
                    style={{
                      flex: 1,
                      height: i === 2 ? 3 + p.trend[j] * 3 : i === 1 ? 16 : 7,
                      backgroundColor: on ? accent : "#373A3E",
                      borderRadius: i === 0 ? 4 : 1.5,
                      boxShadow: on ? "0 0 8px #85FFBB30" : undefined,
                    }}
                  />
                );
              })}
            </View>
            <Text
              adjustsFontSizeToFit
              numberOfLines={1}
              style={{
                fontSize: small ? 33 : 37,
                letterSpacing: -1.4,
                fontWeight: "500",
                color: white,
                fontVariant: ["tabular-nums"],
              }}
            >
              {n}
              {!!total && (
                <Text style={{ color: "#969BA1", fontSize: small ? 19 : 22, fontWeight: "400", letterSpacing: -0.7 }}>
                  {" / " + total}
                </Text>
              )}
            </Text>
            <Text
              adjustsFontSizeToFit
              numberOfLines={1}
              style={{ fontSize: 14, color: gray, fontWeight: "500", letterSpacing: -0.12 }}
            >
              {label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

// Align the ambient light to the Metal view, including when the page scrolls.
// The upper softbox and lower bounce stay behind the opaque case.
function StudioLight() {
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: 0, right: 0, top: "-65%", height: "235%" }}>
      <Svg width="100%" height="100%" viewBox="0 0 440 775" preserveAspectRatio="none">
        <Defs>
          <RadialGradient id="key" cx="18" cy="270" rx="325" ry="114" gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#525861" stopOpacity="0.74" />
            <Stop offset="0.43" stopColor="#555960" stopOpacity="0.42" />
            <Stop offset="1" stopColor="#393D42" stopOpacity="0" />
          </RadialGradient>
          <RadialGradient id="return" cx="126" cy="506" rx="390" ry="245" gradientUnits="userSpaceOnUse">
            <Stop offset="0" stopColor="#25272B" />
            <Stop offset="0.54" stopColor="#1C1E22" stopOpacity="0.58" />
            <Stop offset="1" stopColor="#18191C" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect width="440" height="775" fill="url(#key)" />
        <Rect width="440" height="775" fill="url(#return)" />
      </Svg>
    </View>
  );
}

export function StudioHome({
  data: p,
  notice,
  recovery,
}: {
  data: HomeDesignProps;
  notice: ReactNode;
  recovery: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  const side = Math.round(Math.min(width, 520) * 0.062);
  const done = p.state === "done";
  const online = p.status === "Connected";
  const available = Math.min(width, 520) - 2 * side;
  const detail = done
    ? !p.simple && p.count >= p.target
      ? "Checked in · Weekly goal reached"
      : "Checked in today"
    : p.subtitle;
  const { text: heading, ...headingStyle } = useMemo(
    () => homeText(p.name, available, fontScale, true, measure),
    [p.name, available, fontScale],
  );
  const { text: summary, ...summaryStyle } = useMemo(
    () => homeText(detail, available, fontScale, false, measure),
    [detail, available, fontScale],
  );
  // The case starts about 17.5% of the board width below the top of
  // its image. Count that breathing room once, even on tall screens.
  const boardWidth = Math.min(width, 520);
  const room = Math.max(0, Math.min(1, (p.minHeight - 535) / 240));
  const tight = p.minHeight < 580 && heading.includes("\n") && summary.includes("\n");
  const boardOffset = Math.round(38 + 42 * room - boardWidth * 0.175) - (tight ? 6 : 0);
  const board = (
    <Pressable
      accessibilityLabel="Open board history"
      accessibilityRole="button"
      onPress={p.onHistory}
      style={{
        marginTop: boardOffset,
        marginBottom: -Math.round(boardWidth * 0.12),
      }}
    >
      <StudioLight />
      {p.board}
    </Pressable>
  );
  const date = (
    <View style={s.spread}>
      <Text
        style={{
          fontSize: 15,
          color: accent,
          letterSpacing: -0.1,
          fontWeight: "500",
          flexShrink: 1,
        }}
      >
        {p.date}
      </Text>
      <Pressable
        onPress={p.onHistory}
        accessibilityRole="button"
        accessibilityLabel="History"
        style={({ pressed }) => [s.center, { minHeight: 44 }, pressed && s.press]}
      >
        <View
          style={[
            s.row,
            {
              borderWidth: 1,
              borderColor: "#FFFFFF16",
              backgroundColor: "#FFFFFF0B",
              height: 34,
              borderRadius: 18,
              paddingHorizontal: 12,
              gap: 6,
            },
          ]}
        >
          <SymbolView
            name="clock.arrow.circlepath"
            size={15}
            weight="medium"
            tintColor="#E5E6E8"
            style={{ width: 18, height: 18 }}
          />
          <Text maxFontSizeMultiplier={1.2} style={{ color: "#E5E6E8", fontSize: 14, fontWeight: "500" }}>
            History
          </Text>
        </View>
      </Pressable>
    </View>
  );
  const habit = (
    <View style={{ marginHorizontal: side, gap: 3 }}>
      {date}
      <Text
        accessibilityRole="header"
        accessibilityLabel={p.name}
        style={{ ...headingStyle, color: white, fontWeight: "600", marginTop: 3 }}
      >
        {heading}
      </Text>
      {detail ? (
        <Text
          accessibilityLiveRegion="polite"
          accessibilityLabel={detail}
          style={{ ...summaryStyle, color: done ? accent : gray, marginTop: 3 }}
        >
          {summary}
        </Text>
      ) : null}
    </View>
  );
  return (
    <View
      style={{
        minHeight: p.minHeight,
        justifyContent: "flex-start",
      }}
    >
      <View>
        <View style={[s.spread, { marginHorizontal: side, zIndex: 1 }]}>
          <View accessible accessibilityRole="image" accessibilityLabel="AddOne" style={[s.row, { minHeight: 44 }]}>
            <Image
              source={require("../../assets/branding/logos/ao_white_h.png")}
              style={{ width: Math.min(width * 0.29, 122), height: 31 }}
              resizeMode="contain"
            />
          </View>
          <View style={[s.row, { gap: 16 }]}>
            <View style={[s.row, { gap: 8 }]}>
              {p.refreshing ? (
                <ActivityIndicator size="small" />
              ) : (
                <View
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 4,
                    backgroundColor: online ? accent : p.statusColor,
                    boxShadow: online ? "0 0 10px #6FFFBFBA" : undefined,
                  }}
                />
              )}
              <Text maxFontSizeMultiplier={1.15} style={{ color: "#C6CACB", fontSize: 14, fontWeight: "500" }}>
                {p.status}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Board settings"
              onPress={p.onSettings}
              style={({ pressed }) => pressed && s.press}
            >
              <LinearGradient colors={["#2A2C2F", "#17181A"]} style={s.circle}>
                <SymbolView
                  name="gearshape"
                  size={21}
                  weight="medium"
                  tintColor={white}
                  style={{ width: 24, height: 24 }}
                />
              </LinearGradient>
            </Pressable>
          </View>
        </View>
        {board}
      </View>
      <View style={{ flexGrow: 1.28, minHeight: 8 + 10 * room }} />
      {habit}
      <View
        style={{
          marginHorizontal: side,
          marginTop: tight ? 15 : Math.round(18 + 20 * room),
        }}
      >
        <Register data={p} />
      </View>
      <View style={{ flexGrow: 1, minHeight: 16 + 16 * room }} />
      {notice}
      {recovery}
    </View>
  );
}
