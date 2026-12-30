import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, LinearGradient as SvgLinearGradient, Mask, RadialGradient, Stop, Rect } from "react-native-svg";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, type TextStyle, type ViewStyle, View, useWindowDimensions } from "react-native";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { requireOptionalNativeModule } from "expo";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BarButton } from "@/components/app/studio-controls";
import { Icon } from "@/components/ui/icon";
import { Bars } from "@/components/ui/bars";
import { Button } from "@/components/ui/button";
import { Fold } from "@/components/ui/fold";
import { Press } from "@/components/ui/press";
import { Air, GivesWay, SoftHeight, SoftText, useSoft } from "@/components/ui/soft";
import { Swap } from "@/components/ui/swap";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useAccent } from "@/hooks/use-accent";
import { useGlide } from "@/hooks/use-glide";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { MOTION } from "@/lib/motion";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { SIDE_RAIL_WIDTH } from "@/lib/web-layout";
import { homeText, type MeasureHomeText } from "@/lib/home-type";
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
});

/** "15 / 17": both parts count to their new values. The second one fades where a number has none. */
function Number({ fits, n, size, style, total }: { /** It gets smaller where its place is too narrow. */ fits?: boolean; n: number; size: number; style?: TextStyle; total: number | null }) {
  const lastTotal = useRef(total ?? 0);
  if (total) lastTotal.current = total;
  const [shown, whole, there] = useGlide(
    [n, lastTotal.current, total ? 1 : 0],
    // A number that had no second part doesn't count it up from nothing.
    ([count, before, wasThere]) => [count, wasThere === 0 ? lastTotal.current : before, wasThere],
  );
  // It leaves before the first number has gone past it, and comes once that one is nearly there.
  const seen = Math.max(0, 2 * there - 1);
  return (
    <Text adjustsFontSizeToFit={fits} numberOfLines={1} style={[{ color: white, fontSize: size, fontVariant: ["tabular-nums"], fontWeight: "500" }, style]}>
      {Math.round(shown)}
      {seen > 0 ? <Text style={{ color: withAlpha("#969BA1", seen), fontSize: size === 37 ? 22 : Math.round(size * 0.58), fontWeight: "400", letterSpacing: -0.7 }}>{`\u2009/\u2009${Math.round(whole)}`}</Text> : null}
    </Text>
  );
}

const ofTotal = (t: Total) => t.label + ", " + t.n + (t.total ? " of " + t.total : "");
/**
 * The same places for every kind of board, so that they stay when another one comes. `plot` is as wide as its place;
 * the last text may reach a little into the page's edge ("Last 30 days").
 */
const COLUMNS = [
  { left: 0, plot: 0.27, text: 0.27 },
  { left: 0.35, plot: 0.3, text: 0.3 },
  { left: 0.73, plot: 0.27, text: 0.3 },
];

/** Home's three numbers. They never leave: with another board they count to its values and their plots change shape. */
function Register({ available, data: p }: { available: number; data: HomeDesignProps }) {
  const accent = useAccent();
  const { width } = useWindowDimensions();
  const small = width < 390;
  return (
    <View style={{ flexDirection: "row" }}>
      {totalsOf(p).map((t, index) => {
        const { left, plot, text } = COLUMNS[index];
        const before = index > 0 ? COLUMNS[index - 1].left + COLUMNS[index - 1].text : 0;
        return (
          <View key={index} accessible accessibilityLabel={ofTotal(t)} style={{ width: available * text, marginLeft: available * (left - before), flexShrink: 0, gap: 5 }}>
            <View style={{ marginBottom: 7 }}>
              <Bars bars={t.bars} color={accent} dim="#373A3E" fromBottom={t.fromBottom} gap={t.gap} glows height={24} radius={t.radius} width={available * plot} />
            </View>
            <Number fits n={t.n} size={small ? 33 : 37} style={{ letterSpacing: -1.4 }} total={t.total} />
            <Swap id={t.label} soft>
              <Text adjustsFontSizeToFit numberOfLines={1} style={{ fontSize: small ? 12 : 14, color: gray, fontWeight: "500", letterSpacing: small ? -0.3 : -0.12 }}>
                {t.label}
              </Text>
            </Swap>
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

const CHECKED_IN = "Checked in today";
const GOAL_REACHED = "Checked in · Weekly goal reached";

function detailOf(p: HomeDesignProps) {
  if (p.state !== "done") return p.subtitle;
  return !p.simple && p.count >= p.target ? GOAL_REACHED : CHECKED_IN;
}

const WIDE_DETAIL = { fontSize: 17, lineHeight: 24, letterSpacing: -0.2 } as const;

/** All that can stand there today, before and after a check-in. */
export function detailsOf(p: HomeDesignProps) {
  const reaches = !p.simple && p.count + (p.state === "done" ? 0 : 1) >= p.target;
  return [p.subtitle, CHECKED_IN, ...(reaches ? [GOAL_REACHED] : [])].filter(Boolean);
}

/** What all my boards can say on Home. */
const wordsOf = (p: HomeDesignProps) => p.words ?? [{ details: detailsOf(p), name: p.name }];

/** A name and what can stand under it, each with its style. */
type Words = { details: { style: TextStyle; text: string }[]; name: { style: TextStyle; text: string } };
/** All in one place, one over the other: the row is as high as the highest. */
const OVER: ViewStyle = { width: "100%", marginRight: "-100%", flexShrink: 0 };

/**
 * The name and the line under it, for all my boards as high as the highest of them. So neither a check-in nor another
 * board moves anything around them. A short name has its line right below it, and the room that is left comes after.
 */
function Lines({ all, children, lines, room }: { all: Words[]; children: ReactNode; /** No name takes more. */ lines?: number; room: number }) {
  const { fontScale } = useWindowDimensions();
  return (
    // Made anew with another text size: its height would be that of the old one.
    <SoftHeight key={fontScale}>
      <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants" pointerEvents="none" style={{ flexDirection: "row", opacity: 0 }}>
        {all.map(({ details, name }, index) => (
          <View key={index} style={[OVER, { gap: LINES_GAP }]}>
            <Text numberOfLines={lines} style={[name.style, { minHeight: room }]}>{name.text}</Text>
            <View style={{ flexDirection: "row" }}>
              {details.map(({ style, text }) => (
                <Text key={text} style={[style, OVER as TextStyle]}>{text}</Text>
              ))}
            </View>
          </View>
        ))}
      </View>
      <View style={{ position: "absolute", top: 0, left: 0, right: 0, gap: LINES_GAP }}>{children}</View>
    </SoftHeight>
  );
}
const LINES_GAP = 6;

/** Always this large, whatever it shows, so nothing beside it moves. */
const STATUS_BOX = { width: 32, height: 44, alignItems: "center", justifyContent: "center" } as const;

/**
 * How the board is doing: one symbol, always in the same place. Wi-Fi: connected. Crossed out: it can't be reached, in
 * orange when it is the board, and then a tap explains it. A spinner while something is under way. A habit without a
 * board says so in words, which open the way to one.
 */
export function StatusLabel(p: { onPress?: () => void; refreshing: boolean; status: string; warns?: boolean }) {
  const isBusy = p.refreshing || BUSY_STATUS.includes(p.status);
  // What takes only a moment shows no spinner.
  const [spins, setSpins] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSpins(isBusy), isBusy ? MOTION.spinnerAfter : 0);
    return () => clearTimeout(timer);
  }, [isBusy]);
  if (p.status === IN_APP && p.onPress) {
    return (
      <Press accessibilityHint="Shows what to do" accessibilityLabel={p.status} accessibilityRole="button" feedback="push" onPress={p.onPress} style={[s.center, { minHeight: 44 }]}>
        <View style={[s.row, s.pill]}>
          <Text maxFontSizeMultiplier={1.15} style={{ color: "#E5E6E8", fontSize: 14, fontWeight: "500" }}>{p.status}</Text>
        </View>
      </Press>
    );
  }
  const isAway = p.warns || AWAY_STATUS.includes(p.status);
  const shown = spins ? "busy" : isAway ? (p.status === "No connection" ? "none" : "away") : "on";
  const symbol = (
    <Swap id={shown}>
      <View style={STATUS_BOX}>
        {shown === "busy" ? (
          <ActivityIndicator color="#C6CACB" size="small" />
        ) : (
          <Icon color={shown === "away" ? theme.colors.statusWarning : shown === "none" ? theme.colors.textMuted : "#C6CACB"} name={shown === "on" ? "wifi" : "offline"} size={18} />
        )}
      </View>
    </Swap>
  );
  if (!p.onPress) return <View accessibilityLabel={`Board: ${p.status}`} accessibilityRole="image" accessible>{symbol}</View>;
  return (
    <Press accessibilityHint="Shows what to do" accessibilityLabel={`Board: ${p.status}`} accessibilityRole="button" feedback="push" hitSlop={6} onPress={p.onPress}>
      {symbol}
    </Press>
  );
}

const IN_APP = "In the app";
const BUSY_STATUS = ["Refreshing", "Connecting", "Verifying", "Restoring", "Removing"];
const AWAY_STATUS = ["Offline", "No connection", "Recovery"];

function StatusRow({ data: p }: { data: HomeDesignProps }) {
  return (
    <View style={[s.row, { gap: p.status === IN_APP ? 10 : 8 }]}>
      <StatusLabel onPress={p.onStatus} refreshing={p.refreshing} status={p.status} warns={p.statusWarns} />
      <BarButton icon="settings" label={p.status === IN_APP ? "Habit settings" : "Board settings"} onPress={p.onSettings} />
    </View>
  );
}

function DateText({ data: p }: { data: HomeDesignProps }) {
  const accent = useAccent();
  const { fontScale, width } = useWindowDimensions();
  // Beside a bubble with two numbers: a second line would move the page. Large text takes it, and stops growing before "December" breaks inside the word.
  const isOneLine = fontScale <= 1.2;
  return <SoftText adjustsFontSizeToFit={isOneLine} color={accent} maxFontSizeMultiplier={1.9} minimumFontScale={0.8} numberOfLines={isOneLine ? 1 : undefined} style={{ fontSize: width < 350 ? 13 : 15, letterSpacing: -0.1, fontWeight: "500", flexShrink: 1 }}>{p.date}</SoftText>;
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

type Total = { bars: { height: number; on: boolean }[]; fromBottom: boolean; gap: number; label: string; n: number; radius: number; total: number | null };

/**
 * Home's three numbers, each with its small plot. A weekly goal: this week, weeks at goal and days logged. A simple
 * board: the streak (the last 7 days lit as a run), days logged and the last 30 days, one thin bar for each.
 */
function totalsOf(p: HomeDesignProps): Total[] {
  const share = (bars: number, n: number, total: number, height: number) =>
    Array.from({ length: bars }, (_, j) => ({ height, on: j < Math.round((bars * n) / Math.max(1, total)) }));
  // The weeks there are, the oldest on the left.
  const weeks = (step: number) => ({ bars: p.trend.map((value) => ({ height: 3 + value * step, on: value > 0 })), fromBottom: true, gap: 2, radius: 1.5 });
  if (p.simple) {
    const { daysLogged, last30, last30Days, streak } = p.simple;
    return [
      { bars: Array.from({ length: 7 }, (_, j) => ({ height: 7, on: j >= 7 - Math.min(7, streak) })), fromBottom: false, gap: 4, label: "Streak", n: streak, radius: 4, total: null },
      { ...weeks(2.6), label: "Days logged", n: daysLogged, total: null },
      { bars: last30Days.map((on) => ({ height: 16, on })), fromBottom: false, gap: 1, label: "Last 30 days", n: last30, radius: 1, total: 30 },
    ];
  }
  return [
    { bars: share(Math.max(1, Math.min(p.target, 7)), p.count, p.target, 7), fromBottom: false, gap: 4, label: "This week", n: p.count, radius: 4, total: p.target },
    { bars: share(24, p.successful, p.weeks ?? 1, 16), fromBottom: false, gap: 2, label: "Weeks at goal", n: p.successful, radius: 1.5, total: p.weeks },
    { ...weeks(3), label: "Days logged", n: p.days, total: null },
  ];
}

const tile = { borderColor: "#FFFFFF0D", borderCurve: "continuous", borderRadius: 28, borderWidth: 1 } as const;

function TotalTile({ compact, data: t, isAway, width }: { compact: boolean; data: Total; isAway: boolean; width: number }) {
  const accent = useAccent();
  const size = compact ? 32 : 44;
  const inset = compact ? 16 : 24;
  return (
    <GivesWay isAway={isAway} style={{ flex: 1 }}>
      <View accessible accessibilityLabel={ofTotal(t)} style={{ ...tile, backgroundColor: "#131417", flex: 1, padding: inset, justifyContent: "space-between", gap: 6 }}>
        <Swap id={t.label} soft>
          <Text style={{ color: gray, fontSize: compact ? 14 : 15, fontWeight: "500" }}>{t.label}</Text>
        </Swap>
        <Number n={t.n} size={size} style={{ letterSpacing: -size * 0.037 }} total={t.total} />
        <Bars bars={t.bars} color={accent} dim="#34373B" fromBottom={t.fromBottom} gap={t.gap} height={26} radius={t.radius} width={width - 2 * inset - 2} />
      </View>
    </GivesWay>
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
  const nameStyle = (name: string): TextStyle => {
    const small = compact || name.length > 24;
    return { color: white, fontSize: small ? 34 : 48, lineHeight: small ? 40 : 55, fontWeight: "600", letterSpacing: small ? -1.1 : -1.6 };
  };
  const words = wordsOf(p);
  return (
    <View style={{ minHeight: p.minHeight, justifyContent: "center", paddingVertical: 12 }}>
      <View style={{ alignSelf: "center", gap: compact ? 20 : 32, width: page }}>
        <View style={{ alignItems: "flex-end", flexDirection: "row", gap: 40 }}>
          <View style={{ flex: 1, gap: 6, minWidth: 0 }}>
            <View style={[s.row, { gap: 14, minHeight: 44 }]}>
              <DateText data={p} />
              <GivesWay isAway={!!p.add}>{p.cheersBadge}</GivesWay>
            </View>
            <Lines all={words.map(({ details, name }) => ({ details: details.map((text) => ({ style: WIDE_DETAIL, text })), name: { style: nameStyle(name), text: name } }))} lines={2} room={0}>
              <Swap id={p.name} soft>
                <View style={{ gap: LINES_GAP }}>
                  <Text accessibilityRole="header" numberOfLines={2} style={nameStyle(p.name)}>
                    {p.name}
                  </Text>
                  <Swap id={detail} soft>
                    <Text style={[WIDE_DETAIL, { color: p.state === "done" ? accent : gray }]}>{detail}</Text>
                  </Swap>
                </View>
              </Swap>
            </Lines>
            {p.cheers?.({ hasPlace: false, top: 14 })}
          </View>
          <View style={{ gap: 12, width: compact ? 260 : numbers }}>
            {notice}
            <Swap id={p.add ? "add" : recovery ? "recovery" : "action"} soft>
              {p.add ? <Button label={p.add.label} onPress={p.add.onPress} /> : (recovery ?? action)}
            </Swap>
          </View>
        </View>
        <View style={{ flexDirection: "row", gap: 20 }}>
          <LinearGradient colors={["#1A1C1F", "#111214"]} style={{ ...tile, flex: 1, overflow: "hidden", padding: compact ? 16 : 24 }}>
            <View style={[s.spread, { zIndex: 1 }]}>
              <GivesWay isAway={!!p.add}><StatusRow data={p} /></GivesWay>
              <GivesWay isAway={!!p.add}><HistoryButton data={p} /></GivesWay>
            </View>
            <View style={{ flex: 1, justifyContent: "center", paddingBottom: compact ? 16 : 40, paddingHorizontal: inset - (compact ? 16 : 24), paddingTop: compact ? 8 : 20 }}>
              <Pressable accessibilityLabel={p.add?.label ?? "Open history"} accessibilityRole="button" onPress={p.add?.onPress ?? p.onHistory}>
                <StageLight />
                {p.board}
              </Pressable>
              {p.boards ? <View style={{ marginTop: compact ? 6 : 14 }}>{p.boards}</View> : null}
            </View>
          </LinearGradient>
          <View style={{ gap: compact ? 12 : 20, width: numbers }}>
            {totalsOf(p).map((total, index) => (
              <TotalTile compact={compact} data={total} isAway={!!p.add} key={index} width={numbers} />
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

/** Between the board and the small ones: it tilts with the phone, and must not touch them. */
const SMALL_BOARDS_AIR = 12;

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
  const { height: windowHeight, width, fontScale } = useWindowDimensions();
  const { left, right } = useSafeAreaInsets();
  const pageWidth = Math.min(width - left - right, 520);
  const side = Math.round(pageWidth * 0.062);
  const done = p.state === "done";
  const available = pageWidth - 2 * side;
  const detail = detailOf(p);
  // What all my boards can say here. The page has room for each of them, so it is the same for all. In large text a long
  // name would leave more than an empty screen under a short one: there each board takes only what it needs.
  const words = JSON.stringify(wordsOf(fontScale > 1.2 ? { ...p, words: undefined } : p));
  // A long name on one line is a little smaller. It stands on the same line, and what is around it stays.
  const headingRoom = useMemo(() => homeText("A", available, fontScale, true, measure).lineHeight, [available, fontScale]);
  const { all, heading, summary } = useMemo(() => {
    const sized = (value: string, isName: boolean) => {
      const { text, ...style } = homeText(value, available, fontScale, isName, measure);
      return { style, text };
    };
    return {
      all: (JSON.parse(words) as { details: string[]; name: string }[]).map(({ details, name }): Words => ({
        details: details.map((text) => sized(text, false)),
        name: { ...sized(name, true), style: { ...sized(name, true).style, fontWeight: "600" } },
      })),
      heading: sized(p.name, true),
      summary: sized(detail, false),
    };
  }, [available, detail, fontScale, p.name, words]);
  const hasTwoLines = all.some(({ name }) => name.text.includes("\n"));
  // The case starts about 17.5% of the board width below the top of
  // its image. Count that breathing room once, even on tall screens.
  // A name of two lines with the reconnect button below it needs all of it, or the button ends under the tab bar.
  // Larger text breaks its lines by itself (homeText), so there it counts as such a name.
  const crowded = !!recovery && (hasTwoLines || fontScale > 1.2);
  // Below the board, the small ones take their height from the same air.
  const height = p.minHeight - (p.boards ? HOME_SMALL_BOARDS_HEIGHT + SMALL_BOARDS_AIR : 0);
  const room = crowded ? 0 : Math.max(0, Math.min(1, (height - 535) / 240));
  const tight = height < 580 && hasTwoLines && all.some(({ details }) => details.some(({ text }) => text.includes("\n")));
  // An iPhone SE has no room to give: there the button takes the place of the note, which only repeats "Offline".
  const short = !!recovery && height < 540;
  // The line of friends to cheer comes and goes by itself. Its place is always kept free, so nothing moves. Where that
  // makes the page too high, the gaps give what is missing. Only where they can't, the page makes room for the line.
  const layoutKey = [p.minHeight, !!p.boards, !!recovery, available, fontScale, words].join();
  const [tooHigh, setTooHigh] = useState<Record<string, number>>({});
  const missing = tooHigh[layoutKey] ?? 0;
  // With another board the heights are on their way for a moment. What they come to counts, not what they pass.
  const ending = useRef(0);
  const looked = useRef({ at: 0, layoutKey });
  if (looked.current.layoutKey !== layoutKey) looked.current = { at: Date.now() + MOTION.reshape + 100, layoutKey };
  const look = () => {
    // Where the gaps have nothing left to give, measuring again would go on for ever.
    if (recovery || !keepsPlace || Date.now() < looked.current.at) return;
    const over = ending.current - p.minHeight;
    if (over <= 0.5) return;
    // The gaps give it softly. Until they have, the same height would count twice.
    looked.current.at = Date.now() + MOTION.reshape + 100;
    setTooHigh((before) => ({ ...before, [layoutKey]: (before[layoutKey] ?? 0) + Math.ceil(over) }));
  };
  // Only once the heights stand still: what is still on its way to the gaps would count twice.
  const resting = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lookAtRest = () => {
    clearTimeout(resting.current);
    resting.current = setTimeout(() => latestLook.current(), 150);
  };
  const latestLook = useRef(look);
  latestLook.current = look;
  useEffect(() => {
    const timer = setTimeout(lookAtRest, MOTION.reshape + 140);
    return () => {
      clearTimeout(timer);
      clearTimeout(resting.current);
    };
  }, [layoutKey, missing]);
  // The button stays for the moment in which it gives way.
  const [adding, setAdding] = useState(p.add);
  if (p.add && p.add !== adding) setAdding(p.add);
  const gaps = [
    { least: 0, most: 14 }, // below the line; the bar has 20 of its own above it
    { least: 16, most: windowHeight < 700 ? 18 : 30 }, // above the line
    { least: 0, most: 8 + 10 * room }, // above the date
    { least: 10, most: tight ? 15 : Math.round(18 + 20 * room) }, // above the numbers
    { least: 0, most: 8 }, // above the board
  ];
  const keepsPlace = !recovery && missing <= gaps.reduce((sum, { least, most }) => sum + most - least, 0);
  let toGive = missing;
  const [belowLine, aboveLine, aboveDate, aboveNumbers, aboveBoard] = gaps.map(({ least, most }) => {
    const gives = Math.min(toGive, most - least);
    toGive -= gives;
    return most - gives;
  });
  const cheerPlace = aboveLine + (fontScale > 1.1 ? 16 + 40 * Math.min(fontScale, 1.6) : 54) + belowLine;
  const boardOffset = Math.round(38 + 42 * room - pageWidth * 0.175) - (short ? 12 : tight ? 6 : 0) - (8 - aboveBoard);
  // Little of what is left over goes to the line's place: it is empty on a day without a line.
  const lineGrow = useSoft(keepsPlace ? 0.32 : 1);
  const linePlace = useSoft(keepsPlace ? cheerPlace : (short ? 12 : 16) + 16 * room);
  const underNumbers = useAnimatedStyle(() => ({ flexGrow: lineGrow.value, flexBasis: linePlace.value, minHeight: linePlace.value }));
  const pageHeight = useSoft(p.minHeight);
  const page = useAnimatedStyle(() => ({ minHeight: pageHeight.value }));
  const boardMargin = useSoft(boardOffset);
  const boardPlace = useAnimatedStyle(() => ({ marginTop: boardMargin.value }));
  const board = (
    <Animated.View style={[{ marginBottom: -Math.round(pageWidth * 0.12) }, boardPlace]}>
    <Pressable
      accessibilityLabel={p.add?.label ?? "Open history"}
      accessibilityRole="button"
      onPress={p.add?.onPress ?? p.onHistory}
    >
      <StudioLight fadesAtSides={pageWidth < width} />
      {p.board}
    </Pressable>
    </Animated.View>
  );
  const habit = (
    <View style={{ marginHorizontal: side, gap: 6 }}>
      <GivesWay isAway={!!p.add}><DateRow data={p} /></GivesWay>
      <Lines all={all} room={headingRoom}>
        {/* Both as one, so the line never stands at the height of another name. */}
        <Swap id={p.name} soft>
          <View style={{ gap: LINES_GAP }}>
            <View style={{ minHeight: headingRoom, justifyContent: "flex-end" }}>
              <Text accessibilityRole="header" accessibilityLabel={p.name} style={{ ...heading.style, color: white, fontWeight: "600" }}>
                {heading.text}
              </Text>
            </View>
            <Swap id={detail} soft>
              {detail ? (
                <Text accessibilityLabel={detail} style={{ ...summary.style, color: done ? accent : gray }}>
                  {summary.text}
                </Text>
              ) : null}
            </Swap>
          </View>
        </Swap>
      </Lines>
    </View>
  );
  return (
    <Animated.View style={page}>
      <View>
        <View style={[s.spread, { marginHorizontal: side, zIndex: 1 }]}>
          <View accessible accessibilityRole="image" accessibilityLabel="AddOne" style={[s.row, { minHeight: 44 }]}>
            <Image
              source={require("../../assets/branding/logos/ao_white_h.png")}
              style={{ width: Math.min(width * 0.29, 122), height: 31 }}
              resizeMode="contain"
            />
          </View>
          <GivesWay isAway={!!p.add}><StatusRow data={p} /></GivesWay>
        </View>
        {board}
        {p.boards ? <View style={{ marginTop: SMALL_BOARDS_AIR - Math.round(pageWidth * 0.04) }}>{p.boards}</View> : null}
      </View>
      <Air grow={1.28} least={short ? 4 : aboveDate} />
      {habit}
      <View
        style={{
          marginHorizontal: side,
        }}
      >
        <Air least={short ? 12 : aboveNumbers} />
        <View>
          <GivesWay isAway={!!p.add}><Register available={available} data={p} /></GivesWay>
          {/* On "Add a board", in the place of the numbers. */}
          {adding ? <GivesWay arrives isAway={!p.add} style={{ position: "absolute", top: 8, left: 0, right: 0 }}><Button label={adding.label} onPress={adding.onPress} /></GivesWay> : null}
        </View>
        {keepsPlace ? null : p.cheers?.({ hasPlace: false, top: aboveLine })}
      </View>
      <Animated.View
        onLayout={({ nativeEvent: { layout } }) => {
          // Where it ends, without the note that can stand below it for a moment.
          ending.current = layout.y + layout.height;
          if (looked.current.at === 0) look();
          else lookAtRest();
        }}
        style={[{ marginHorizontal: side }, underNumbers]}
      >
        {keepsPlace ? <GivesWay isAway={!!p.add}>{p.cheers?.({ hasPlace: true, top: aboveLine })}</GivesWay> : null}
      </Animated.View>
      {short && !p.error ? null : notice}
      <Fold calm>{recovery ? <View style={{ paddingBottom: 4 + 8 * room }}>{recovery}</View> : null}</Fold>
    </Animated.View>
  );
}
