import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, LinearGradient as SvgLinearGradient, Mask, RadialGradient, Stop, Rect } from "react-native-svg";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import { useMemo, type ReactNode } from "react";
import { requireOptionalNativeModule } from "expo";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { useAccent } from "@/hooks/use-accent";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { SIDE_RAIL_WIDTH } from "@/lib/web-layout";
import { homeText, type MeasureHomeText } from "@/lib/home-type";
import type { SimpleBoardStats } from "@/lib/board-stats";
import type { HomeDesignProps } from "./home-designs";
import { HOME_SMALL_BOARDS_HEIGHT } from "./home-small-boards";

let pen: CanvasRenderingContext2D | null = null;
function measureInBrowser(lines: string[], size: number, spacing: number, title: boolean) {
  pen ??= document.createElement("canvas").getContext("2d");
  if (!pen) return lines.map(() => 0);
  pen.font = `${title ? 600 : 400} ${size}px ${SYSTEM_FONT}`;
  // Room for a pixel of rounding between the canvas and the page.
  return lines.map((line) => pen!.measureText(line).width + spacing * line.length + 2);
}
// The same list react-native-web uses for "System".
const SYSTEM_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

const boardModule = requireOptionalNativeModule<{ measureHomeText?: MeasureHomeText }>("AddOneBoard");
const measure: MeasureHomeText | undefined = boardModule?.measureHomeText
  ? (...args) => boardModule.measureHomeText!(...args)
  : process.env.EXPO_OS === "web" && typeof document !== "undefined"
    ? measureInBrowser
    : undefined;

const white = "#F8F9FA";
const gray = "#ADAFB4";
const s = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center" },
  spread: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  pill: { borderWidth: 1, borderColor: "#FFFFFF16", backgroundColor: "#FFFFFF0B", height: 34, borderRadius: 18, paddingHorizontal: 12 },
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
  const accent = useAccent();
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
                    boxShadow: bar.on ? `0 0 8px ${withAlpha(accent, 0.19)}` : undefined,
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
              style={{ fontSize: small ? 12 : 14, color: gray, fontWeight: "500", letterSpacing: small ? -0.3 : -0.12 }}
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
                      boxShadow: on ? `0 0 8px ${withAlpha(accent, 0.19)}` : undefined,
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
              style={{ fontSize: small ? 12 : 14, color: gray, fontWeight: "500", letterSpacing: small ? -0.3 : -0.12 }}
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
// The upper softbox and lower bounce stay behind the opaque case. Where the page is narrower than
// the screen (an iPhone Duo, a tablet), the light fades out before the page's sides.
function StudioLight({ fadesAtSides }: { fadesAtSides: boolean }) {
  const mask = fadesAtSides ? "url(#sides)" : undefined;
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
          {fadesAtSides ? (
            <>
              <SvgLinearGradient id="fade" x1="0" y1="0" x2="440" y2="0" gradientUnits="userSpaceOnUse">
                <Stop offset="0" stopColor="#FFFFFF" stopOpacity="0" />
                <Stop offset="0.22" stopColor="#FFFFFF" stopOpacity="1" />
                <Stop offset="0.78" stopColor="#FFFFFF" stopOpacity="1" />
                <Stop offset="1" stopColor="#FFFFFF" stopOpacity="0" />
              </SvgLinearGradient>
              <Mask id="sides" x="0" y="0" width="440" height="775" maskUnits="userSpaceOnUse">
                <Rect width="440" height="775" fill="url(#fade)" />
              </Mask>
            </>
          ) : null}
        </Defs>
        <Rect width="440" height="775" fill="url(#key)" mask={mask} />
        <Rect width="440" height="775" fill="url(#return)" mask={mask} />
      </Svg>
    </View>
  );
}

function detailOf(p: HomeDesignProps) {
  if (p.state !== "done") return p.subtitle;
  return !p.simple && p.count >= p.target ? "Checked in · Weekly goal reached" : "Checked in today";
}

/** How the board is doing. With `onPress` something is wrong, and it is a button in the warning color that explains it. */
/** Opens something when tapped: a warning in orange, anything else as a quiet pill. */
export function StatusLabel(p: { color: string; glow?: boolean; onPress?: () => void; refreshing: boolean; status: string; warns?: boolean }) {
  const content = (
    <>
      {p.refreshing ? (
        <ActivityIndicator size="small" />
      ) : p.warns ? (
        <Icon color={theme.colors.statusWarning} name="offline" size={16} weight="semibold" />
      ) : (
        <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: p.color, boxShadow: p.glow ? `0 0 10px ${withAlpha(p.color, 0.6)}` : undefined }} />
      )}
      <Text maxFontSizeMultiplier={1.15} style={{ color: p.warns ? white : p.onPress ? "#E5E6E8" : "#C6CACB", fontSize: 14, fontWeight: p.warns ? "600" : "500" }}>
        {p.status}
      </Text>
    </>
  );
  if (!p.onPress) return <View style={[s.row, { gap: 8 }]}>{content}</View>;
  return (
    <Press
      accessibilityHint="Shows what to do"
      accessibilityLabel={p.warns ? `${p.status}, board` : p.status}
      accessibilityRole="button"
      onPress={p.onPress}
      feedback="push"
      style={[s.center, { minHeight: 44 }]}
    >
      <View style={[s.row, s.pill, { gap: p.warns ? 6 : 8 }, p.warns && { backgroundColor: withAlpha(theme.colors.statusWarning, 0.16), borderColor: withAlpha(theme.colors.statusWarning, 0.5) }]}>{content}</View>
    </Press>
  );
}

function StatusRow({ data: p }: { data: HomeDesignProps }) {
  const accent = useAccent();
  const online = p.status === "Connected" || p.status === "In the app";
  return (
    <View style={[s.row, { gap: p.onStatus ? 10 : 16 }]}>
      <StatusLabel color={online ? accent : p.statusColor} glow={online} onPress={p.onStatus} refreshing={p.refreshing} status={p.status} warns={p.statusWarns} />
      <Press
        accessibilityRole="button"
        accessibilityLabel={p.status === "In the app" ? "Habit settings" : "Board settings"}
        onPress={p.onSettings}
        feedback="push"
      >
        <LinearGradient colors={["#2A2C2F", "#17181A"]} style={s.circle}>
          <Icon color={white} name="settings" size={21} />
        </LinearGradient>
      </Press>
    </View>
  );
}

function DateText({ data: p }: { data: HomeDesignProps }) {
  const accent = useAccent();
  return <Text style={{ fontSize: 15, color: accent, letterSpacing: -0.1, fontWeight: "500", flexShrink: 1 }}>{p.date}</Text>;
}

function HistoryButton({ data: p }: { data: HomeDesignProps }) {
  return (
    <Press
      onPress={p.onHistory}
      accessibilityRole="button"
      accessibilityLabel="History"
      feedback="push"
      style={[s.center, { minHeight: 44 }]}
    >
      <View
        style={[
          s.row,
          s.pill,
          { gap: 6 },
        ]}
      >
        <Icon color="#E5E6E8" name="history" size={15} />
        <Text maxFontSizeMultiplier={1.2} style={{ color: "#E5E6E8", fontSize: 14, fontWeight: "500" }}>
          History
        </Text>
      </View>
    </Press>
  );
}

function DateRow({ data: p }: { data: HomeDesignProps }) {
  return (
    // As high with cheers as without. History opens with a tap on the board, and from its settings.
    <View style={[s.spread, { minHeight: 44, gap: 12 }]}>
      <DateText data={p} />
      {p.cheersBadge}
    </View>
  );
}

// The same softbox as behind the phone's board, faded out on every side: a window has no edge to hide behind.
function StageLight() {
  return (
    <View pointerEvents="none" style={{ position: "absolute", left: "-18%", right: "-18%", top: "-34%", height: "175%" }}>
      <Svg height="100%" preserveAspectRatio="none" viewBox="0 0 100 100" width="100%">
        <Defs>
          <RadialGradient cx="50" cy="50" gradientUnits="userSpaceOnUse" id="stage" rx="50" ry="50">
            <Stop offset="0" stopColor="#454A52" stopOpacity="0.62" />
            <Stop offset="0.55" stopColor="#2B2E33" stopOpacity="0.34" />
            <Stop offset="1" stopColor="#18191C" stopOpacity="0" />
          </RadialGradient>
        </Defs>
        <Rect fill="url(#stage)" height="100" width="100" />
      </Svg>
    </View>
  );
}

type Total = { label: string; n: number; total: number | null; bars: { on: boolean; height: number }[]; fromBottom: boolean; gap: number };

// Home's three numbers, each with its small plot, for the tiles beside the board.
function totalsOf(p: HomeDesignProps): Total[] {
  if (p.simple) {
    return simpleTotals(p, p.simple).map(({ align, gap, label, n, plot, total }) => ({ bars: plot, fromBottom: align === "flex-end", gap, label, n, total }));
  }
  const share = (bars: number, n: number, total: number, height: number) =>
    Array.from({ length: bars }, (_, j) => ({ height, on: j < Math.round((bars * n) / Math.max(1, total)) }));
  return [
    { label: "This week", n: p.count, total: p.target, bars: share(Math.max(1, Math.min(p.target, 7)), p.count, p.target, 7), fromBottom: false, gap: 4 },
    { label: "Weeks at goal", n: p.successful, total: p.weeks, bars: share(24, p.successful, p.weeks ?? 1, 16), fromBottom: false, gap: 2 },
    { label: "Days logged", n: p.days, total: null, bars: p.trend.map((v) => ({ height: 3 + v * 3, on: v > 0 })), fromBottom: true, gap: 2 },
  ];
}

const tile = { borderColor: "#FFFFFF0D", borderCurve: "continuous", borderRadius: 28, borderWidth: 1 } as const;

function TotalTile({ compact, data: t }: { compact: boolean; data: Total }) {
  const accent = useAccent();
  const size = compact ? 32 : 44;
  return (
    <View
      accessible
      accessibilityLabel={t.label + ", " + t.n + (t.total ? " of " + t.total : "")}
      style={{ ...tile, backgroundColor: "#131417", flex: 1, justifyContent: "space-between", gap: 6, padding: compact ? 16 : 24 }}
    >
      <Text style={{ color: gray, fontSize: compact ? 14 : 15, fontWeight: "500" }}>{t.label}</Text>
      <Text numberOfLines={1} style={{ color: white, fontSize: size, fontVariant: ["tabular-nums"], fontWeight: "500", letterSpacing: -size * 0.037 }}>
        {t.n}
        {t.total ? <Text style={{ color: "#969BA1", fontSize: Math.round(size * 0.58), fontWeight: "400", letterSpacing: -0.5 }}>{" / " + t.total}</Text> : null}
      </Text>
      <View accessible={false} style={{ alignItems: t.fromBottom ? "flex-end" : "center", flexDirection: "row", gap: t.gap, height: 26 }}>
        {t.bars.map((bar, j) => (
          <View key={j} style={{ backgroundColor: bar.on ? accent : "#34373B", borderRadius: t.gap === 4 ? 4 : 1.5, flex: 1, height: bar.height }} />
        ))}
      </View>
    </View>
  );
}

// The heading, the air under it and the tile's own row, without the board: what the window's height has to hold besides it.
const WIDE_LINES = 330;
const WIDE_LINES_COMPACT = 274;

/**
 * Home on a computer: the habit and its check-in on top, the board in a large tile, and a tile
 * for each of Home's three numbers beside it. On a usual laptop all of it stands in the window without scrolling.
 */
export function StudioHomeWide({ action, data: p, notice, recovery }: { action: ReactNode; data: HomeDesignProps; notice: ReactNode; recovery: ReactNode }) {
  const accent = useAccent();
  const { width } = useWindowDimensions();
  const detail = detailOf(p);
  const room = width - SIDE_RAIL_WIDTH;
  const compact = room < 1080 || p.minHeight < 660;
  const side = compact ? 32 : 48;
  const numbers = compact ? 220 : 320;
  const inset = compact ? 20 : 52;
  const beside = numbers + 20 + 2 * inset;
  const boardHeight = p.minHeight - (compact ? WIDE_LINES_COMPACT : WIDE_LINES) - (p.boards ? HOME_SMALL_BOARDS_HEIGHT + 6 : 0);
  const page = Math.round(
    Math.min(room - 2 * side, 1640, Math.max(640, (boardHeight * BOARD_PHOTO_WIDTH) / BOARD_PHOTO_HEIGHT + beside)),
  );
  const small = compact || p.name.length > 24;
  return (
    <View style={{ minHeight: p.minHeight, justifyContent: "center", paddingVertical: 12 }}>
      <View style={{ alignSelf: "center", gap: compact ? 20 : 32, width: page }}>
        <View style={{ alignItems: "flex-end", flexDirection: "row", gap: 40 }}>
          <View style={{ flex: 1, gap: 6, minWidth: 0 }}>
            <View style={[s.row, { gap: 14, minHeight: 44 }]}>
              <DateText data={p} />
              {p.cheersBadge}
            </View>
            <Text
              accessibilityRole="header"
              numberOfLines={2}
              style={{ color: white, fontSize: small ? 34 : 48, lineHeight: small ? 40 : 55, fontWeight: "600", letterSpacing: small ? -1.1 : -1.6 }}
            >
              {p.name}
            </Text>
            {detail ? (
              <Text style={{ color: p.state === "done" ? accent : gray, fontSize: 17, lineHeight: 24, letterSpacing: -0.2 }}>
                {detail}
              </Text>
            ) : null}
            {p.cheers}
          </View>
          <View style={{ gap: 12, width: compact ? 260 : numbers }}>
            {notice}
            {recovery ?? action}
          </View>
        </View>
        <View style={{ flexDirection: "row", gap: 20 }}>
          <LinearGradient colors={["#1A1C1F", "#111214"]} style={{ ...tile, flex: 1, overflow: "hidden", padding: compact ? 16 : 24 }}>
            <View style={[s.spread, { zIndex: 1 }]}>
              <StatusRow data={p} />
              <HistoryButton data={p} />
            </View>
            <View style={{ flex: 1, justifyContent: "center", paddingBottom: compact ? 16 : 40, paddingHorizontal: inset - (compact ? 16 : 24), paddingTop: compact ? 8 : 20 }}>
              <Pressable accessibilityLabel="Open history" accessibilityRole="button" onPress={p.onHistory}>
                <StageLight />
                {p.board}
              </Pressable>
              {p.boards ? <View style={{ marginTop: compact ? 6 : 14 }}>{p.boards}</View> : null}
            </View>
          </LinearGradient>
          <View style={{ gap: compact ? 12 : 20, width: numbers }}>
            {totalsOf(p).map((total) => (
              <TotalTile compact={compact} data={total} key={total.label} />
            ))}
          </View>
        </View>
      </View>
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
  const accent = useAccent();
  const { width, fontScale } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const pageWidth = Math.min(width - left - right, 520);
  const side = Math.round(pageWidth * 0.062);
  const done = p.state === "done";
  const available = pageWidth - 2 * side;
  const detail = detailOf(p);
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
  // A name of two lines with the reconnect button below it needs all of it, or the button ends under the tab bar.
  // Larger text breaks its lines by itself (homeText), so there it counts as such a name.
  const crowded = !!recovery && (heading.includes("\n") || fontScale > 1.2);
  // Below the board, the small ones take their height from the same air.
  const height = p.minHeight - (p.boards ? HOME_SMALL_BOARDS_HEIGHT : 0);
  const room = crowded ? 0 : Math.max(0, Math.min(1, (height - 535) / 240));
  const tight = height < 580 && heading.includes("\n") && summary.includes("\n");
  // An iPhone SE has no room to give: there the button takes the place of the note, which only repeats "Offline".
  const short = !!recovery && height < 540;
  const boardOffset = Math.round(38 + 42 * room - pageWidth * 0.175) - (short ? 12 : tight ? 6 : 0);
  const board = (
    <Pressable
      accessibilityLabel="Open history"
      accessibilityRole="button"
      onPress={p.onHistory}
      style={{
        marginTop: boardOffset,
        marginBottom: -Math.round(pageWidth * 0.12),
      }}
    >
      <StudioLight fadesAtSides={pageWidth < width} />
      {p.board}
    </Pressable>
  );
  const habit = (
    <View style={{ marginHorizontal: side, gap: 3 }}>
      <DateRow data={p} />
      <Text
        accessibilityRole="header"
        accessibilityLabel={p.name}
        style={{ ...headingStyle, color: white, fontWeight: "600", marginTop: 3 }}
      >
        {heading}
      </Text>
      {detail ? (
        <Text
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
          <StatusRow data={p} />
        </View>
        {board}
        {p.boards ? <View style={{ marginTop: -Math.round(pageWidth * 0.04) }}>{p.boards}</View> : null}
      </View>
      <View style={{ flexGrow: 1.28, minHeight: (short ? 4 : 8) + 10 * room }} />
      {habit}
      <View
        style={{
          marginHorizontal: side,
          marginTop: short ? 12 : tight ? 15 : Math.round(18 + 20 * room),
        }}
      >
        <Register data={p} />
        {p.cheers}
      </View>
      <View style={{ flexGrow: 1, minHeight: (short ? 12 : 16) + 16 * room }} />
      {short && !p.error ? null : notice}
      {recovery ? <View style={{ paddingBottom: 4 + 8 * room }}>{recovery}</View> : null}
    </View>
  );
}
