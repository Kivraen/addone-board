import { LinearGradient } from "expo-linear-gradient";
import Svg, { Defs, LinearGradient as SvgLinearGradient, Mask, RadialGradient, Stop, Rect } from "react-native-svg";
import { ActivityIndicator, Image, Pressable, StyleSheet, Text, type TextStyle, type ViewInstance, type ViewStyle, View, useWindowDimensions } from "react-native";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { requireOptionalNativeModule } from "expo";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { BarButton } from "@/components/app/studio-controls";
import { dockHeight, dockInset } from "@/components/app/ios-dock";
import { UpdateButton, useWaitingUpdate } from "@/components/app/update-button";
import { Icon } from "@/components/ui/icon";
import { Bars } from "@/components/ui/bars";
import { Button } from "@/components/ui/button";
import { FadeInPlace } from "@/components/ui/fade-in-place";
import { Fold } from "@/components/ui/fold";
import { Press } from "@/components/ui/press";
import { Air, GivesWay, SoftHeight, SoftText, useSoft } from "@/components/ui/soft";
import { Swap } from "@/components/ui/swap";
import Animated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";
import { useAccent } from "@/hooks/use-accent";
import { useGlide } from "@/hooks/use-glide";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { MOTION } from "@/lib/motion";
import { BOARD_PHOTO_HEIGHT, BOARD_PHOTO_WIDTH } from "@/lib/board-photo";
import { SIDE_RAIL_WIDTH, usesDock } from "@/lib/web-layout";
import { detailOf, detailsOf } from "@/lib/home-words";
import { homeRest } from "@/lib/home-rest";
import { homeText, type MeasureHomeText } from "@/lib/home-type";
import { TAB_TOP } from "@/components/layout/page-bar";
import { homeBackground } from "@/constants/home-background";
import type { HomeDesignProps } from "./home-designs";
import { type Note, NoteInAir, NoteRoom, NoteText, roomOf, useNotePlace } from "./home-note";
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

/** So far Home's three numbers grow with the text size. Each has a third of the page: beyond it they would come out unequal. */
const REGISTER_GROWS = 1.2;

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
    <Text adjustsFontSizeToFit={fits} maxFontSizeMultiplier={fits ? REGISTER_GROWS : undefined} numberOfLines={1} style={[{ color: white, fontSize: size, fontVariant: ["tabular-nums"], fontWeight: "500" }, style]}>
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
              <Bars bars={t.bars} color={accent} dim="#373A3E" fromBottom gap={t.gap} glows height={24} radius={t.radius} width={available * plot} />
            </View>
            <Number fits n={t.n} size={small ? 33 : 37} style={{ letterSpacing: -1.4 }} total={t.total} />
            <Swap id={t.label} soft>
              <Text adjustsFontSizeToFit maxFontSizeMultiplier={REGISTER_GROWS} numberOfLines={1} style={{ fontSize: small ? 12 : 14, color: gray, fontWeight: "500", letterSpacing: small ? -0.3 : -0.12 }}>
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

/** The light behind the board begins softly below the status bar, not with an edge. */
function TopShade() {
  return <LinearGradient colors={[homeBackground, withAlpha(homeBackground, 0.55), withAlpha(homeBackground, 0)]} pointerEvents="none" style={{ position: "absolute", top: -TAB_TOP, left: 0, right: 0, height: 48 }} />;
}

const WIDE_DETAIL = { fontSize: 17, lineHeight: 24, letterSpacing: -0.2 } as const;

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
function StatusLabel(p: { onPress?: () => void; refreshing: boolean; status: string; warns?: boolean }) {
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

const ROW_GAP = 8;

/** Top of Home: how the board is doing, only a sign, then the buttons: a waiting update and the settings. */
export function StatusRow({ data: p }: { data: Pick<HomeDesignProps, "onSettings" | "onStatus" | "refreshing" | "status" | "statusWarns"> }) {
  const { width } = useWindowDimensions();
  const inApp = p.status === IN_APP;
  const update = useWaitingUpdate({ gap: ROW_GAP, small: inApp && width < 430 });
  return (
    <View style={s.row}>
      {/* A board and a habit in the app have signs and buttons of different widths. Both change together, each where it stands. */}
      <Swap end id={inApp ? "app" : "board"}>
        <View style={s.row}>
          <View style={{ marginRight: ROW_GAP }}>
            <StatusLabel onPress={p.onStatus} refreshing={p.refreshing} status={p.status} warns={p.statusWarns} />
          </View>
          <UpdateButton update={update} />
        </View>
      </Swap>
      <BarButton icon="settings" label={inApp ? "Habit settings" : "Board settings"} onPress={p.onSettings} />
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
    <View style={[s.spread, { minHeight: ROW, gap: 12 }]}>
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

type Total = { bars: { height: number; on: boolean }[]; gap: number; label: string; n: number; radius: number; total: number | null };

/**
 * Home's three numbers, each with its small plot. A weekly goal: this week, weeks at goal and days logged. A simple
 * board: the streak (the last 7 days lit as a run), days logged and the last 30 days, one thin bar for each.
 * All plots stand on one line, equally far from their numbers.
 */
function totalsOf(p: HomeDesignProps): Total[] {
  const share = (bars: number, n: number, total: number, height: number) =>
    Array.from({ length: bars }, (_, j) => ({ height, on: j < Math.round((bars * n) / Math.max(1, total)) }));
  // The weeks there are, the oldest on the left.
  const weeks = (step: number) => ({ bars: p.trend.map((value) => ({ height: 3 + value * step, on: value > 0 })), gap: 2, radius: 1.5 });
  if (p.simple) {
    const { daysLogged, last30, last30Days, streak } = p.simple;
    return [
      { bars: Array.from({ length: 7 }, (_, j) => ({ height: 7, on: j >= 7 - Math.min(7, streak) })), gap: 4, label: "Streak", n: streak, radius: 4, total: null },
      { ...weeks(2.6), label: "Days logged", n: daysLogged, total: null },
      { bars: last30Days.map((on) => ({ height: 16, on })), gap: 1, label: "Last 30 days", n: last30, radius: 1, total: 30 },
    ];
  }
  return [
    { bars: share(Math.max(1, Math.min(p.target, 7)), p.count, p.target, 7), gap: 4, label: "This week", n: p.count, radius: 4, total: p.target },
    { bars: share(24, p.successful, p.weeks ?? 1, 16), gap: 2, label: "Weeks at goal", n: p.successful, radius: 1.5, total: p.weeks },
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
        <Bars bars={t.bars} color={accent} dim="#34373B" fromBottom gap={t.gap} height={26} radius={t.radius} width={width - 2 * inset - 2} />
      </View>
    </GivesWay>
  );
}

/**
 * So much of the window my own page leaves free at its end at least, also without anybody to show there: "Friends this
 * week" begins in it, with its first row, so it is clear that there is more below.
 */
const FRIENDS_ROOM = 96;

// The heading, the air under it and the tile's own row, without the board: what the window's height has to hold besides it.
const WIDE_LINES = 330;
const WIDE_LINES_COMPACT = 274;

function wideHome(width: number, minHeight: number, hasBoards: boolean) {
  const room = width - SIDE_RAIL_WIDTH;
  const compact = room < 1080 || minHeight < 660;
  const side = compact ? 32 : 48;
  const numbers = compact ? 220 : 320;
  const inset = compact ? 20 : 52;
  const beside = numbers + 20 + 2 * inset;
  const boardHeight = minHeight - FRIENDS_ROOM - (compact ? WIDE_LINES_COMPACT : WIDE_LINES) - (hasBoards ? HOME_SMALL_BOARDS_HEIGHT + 6 : 0);
  const page = Math.round(
    Math.min(room - 2 * side, 1640, Math.max(640, (boardHeight * BOARD_PHOTO_WIDTH) / BOARD_PHOTO_HEIGHT + beside)),
  );
  return { compact, inset, numbers, page };
}

/** How wide Home is on a computer. */
export const homeWidePage = (width: number, minHeight: number, hasBoards: boolean) => wideHome(width, minHeight, hasBoards).page;

/**
 * Home on a computer: the habit and its check-in on top, the board in a large tile, and a tile
 * for each of Home's three numbers beside it. On a usual laptop all of it stands in the window without scrolling.
 */
export function StudioHomeWide({ action, data: p, note, recovery }: { action: ReactNode; data: HomeDesignProps; note: Note | null; recovery: ReactNode }) {
  const accent = useAccent();
  const { width } = useWindowDimensions();
  const detail = detailOf(p);
  const { compact, inset, numbers, page } = wideHome(width, p.minHeight, !!p.boards);
  const nameStyle = (name: string): TextStyle => {
    const small = compact || name.length > 24;
    return { color: white, fontSize: small ? 34 : 48, lineHeight: small ? 40 : 55, fontWeight: "600", letterSpacing: small ? -1.1 : -1.6 };
  };
  const words = wordsOf(p);
  return (
    <View style={{ minHeight: p.minHeight - FRIENDS_ROOM, justifyContent: "center", paddingVertical: 12 }}>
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
          </View>
          <View style={{ width: compact ? 260 : numbers }}>
            {/* In the free place above the button: nothing makes room for it. */}
            <View pointerEvents="none" style={{ position: "absolute", bottom: "100%", left: 0, right: 0, paddingBottom: 12 }}>
              <FadeInPlace>{note ? <NoteText note={note} /> : null}</FadeInPlace>
            </View>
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

/** In the picture of the board (4:3), as parts of its width: where the case itself begins and ends. */
const CASE_TOP = 0.176;
const CASE_BOTTOM = 0.553;
/** Home's top row, and the row with the date. */
const ROW = 44;
/** The three numbers without the number itself: the plot, the label and the air between them. */
const REGISTER_LINES = 24 + 7 + 5 + 5 + 17;

/**
 * The air between Home's groups, measured from what is seen: `most` on every phone that has the room, `least` where
 * "Friends this week" would else begin under the tabs. All give the same share, so the page keeps its rhythm. What a
 * tall phone has left over goes to the friends and never into the gaps.
 *
 * On an iPhone the board tilts with the phone. At its furthest the case then reaches 3.4% of the width higher (15 points
 * on the largest) and 2.7% lower. It never touches the row above it or the small boards.
 */
const AIR = {
  aboveBoard: { least: 16, most: 42 },
  aboveSmallBoards: { least: 18, most: 30 },
  /** The case has its light on the table below it. */
  belowBoard: { least: 24, most: 54 },
  belowSmallBoards: { least: 8, most: 30 },
  aboveNumbers: { least: 10, most: 44 },
  belowNumbers: { least: 22, most: 56 },
};

/**
 * Where the page is shorter than the screen (`homeRest`), its gaps share what is free, in these parts. More goes between
 * the groups than above them, and the rest stays below the numbers: a message has its place there, so it moves nothing.
 */
const REST = {
  one: { aboveBoard: 0.2, aboveSmallBoards: 0, belowBoard: 0.27, aboveNumbers: 0.23 },
  several: { aboveBoard: 0.16, aboveSmallBoards: 0.08, belowBoard: 0.23, aboveNumbers: 0.23 },
};
/** The button to reconnect, with its air. */
const RECOVERY_ROOM = 80;
/** On a phone "Friends this week" begins so far above the tabs at least: its heading, and the first of them comes into sight. */
const FRIENDS_BEGIN = 64;

export function StudioHome({
  data: p,
  note,
  recovery,
}: {
  data: HomeDesignProps;
  /** It stands below my numbers. */
  note: Note | null;
  recovery: ReactNode;
}) {
  const accent = useAccent();
  const { height: windowHeight, width, fontScale } = useWindowDimensions();
  const { bottom, left, right } = useSafeAreaInsets();
  const pageWidth = Math.min(width - left - right, 520);
  const side = Math.round(pageWidth * 0.062);
  const done = p.state === "done";
  const available = pageWidth - 2 * side;
  const detail = detailOf(p);
  const several = !!p.boards;
  // An iPhone SE has no room to give: there the button stands right under the name, or it would end under the tabs. The
  // note only repeats "Offline" and stays away.
  const short = !!recovery && p.minHeight - (several ? HOME_SMALL_BOARDS_HEIGHT : 0) < 596;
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
  const gaps = several
    ? [AIR.aboveBoard, AIR.aboveSmallBoards, AIR.belowSmallBoards, AIR.aboveNumbers, AIR.belowNumbers]
    : [AIR.aboveBoard, AIR.belowBoard, AIR.aboveNumbers, AIR.belowNumbers];
  const least = gaps.reduce((sum, gap) => sum + gap.least, 0);
  const canGive = gaps.reduce((sum, gap) => sum + gap.most, 0) - least;
  // "Friends this week" begins here at the latest. Where my page would be higher, the gaps give what is missing. What can
  // be known before anything is drawn is counted here, so that the page doesn't move after it.
  // Without anybody there my page has all of the screen.
  const hasFriends = (p.friends ?? 0) > 0;
  const ends = p.minHeight - (hasFriends ? FRIENDS_BEGIN : 0);
  const linesOf = ({ style, text }: Words["name"]) => (style.lineHeight ?? 0) * text.split("\n").length;
  const wordsHeight = Math.max(...all.map(({ details, name }) => Math.max(headingRoom, linesOf(name)) + LINES_GAP + Math.max(0, ...details.map(linesOf))));
  const numberHeight = Math.ceil((width < 390 ? 33 : 37) * 1.2 * Math.min(fontScale, REGISTER_GROWS));
  const content = 2 * ROW + (CASE_BOTTOM - CASE_TOP) * pageWidth + (several ? HOME_SMALL_BOARDS_HEIGHT : 0) + wordsHeight + REGISTER_LINES + numberHeight;
  // The button to reconnect ends above the tabs too.
  const wanted = content + least + canGive;
  const lacking = Math.max(0, Math.min(canGive, Math.max(wanted - ends, recovery ? wanted + RECOVERY_ROOM - p.minHeight : 0)));
  // Large text has no room to share, and its lines can't be counted before they are drawn.
  const rest = fontScale > 1.2 ? 0 : homeRest({ below: p.friends ?? 0, page: wanted + (recovery ? RECOVERY_ROOM : 0), room: p.minHeight });
  const parts = several ? REST.several : REST.one;
  const restAt = (gap: keyof typeof parts) => Math.round(rest * parts[gap]);
  const restAbove = restAt("aboveBoard") + restAt("aboveSmallBoards") + restAt("belowBoard") + restAt("aboveNumbers");
  const layoutKey = [p.minHeight, hasFriends, !!p.boards, !!recovery, available, fontScale, words].join();
  const [tooHigh, setTooHigh] = useState<Record<string, number>>({});
  const missing = tooHigh[layoutKey] ?? 0;
  // With another board the heights are on their way for a moment. What they come to counts, not what they pass.
  const airBelow = useRef<ViewInstance>(null);
  const myPage = useRef<ViewInstance>(null);
  const looked = useRef({ at: 0, layoutKey });
  if (looked.current.layoutKey !== layoutKey) looked.current = { at: Date.now() + MOTION.reshape + 100, layoutKey };
  const look = () => {
    // Where the gaps have nothing left to give, measuring again would go on for ever.
    if (recovery || !keepsPlace || Date.now() < looked.current.at) return;
    // A busy phone can take longer: on their way to another height, the gaps would count for good.
    if (Math.abs(boardMargin.value - boardAt) > 0.01) {
      lookAtRest();
      return;
    }
    const air = airBelow.current;
    if (!air || !myPage.current) return;
    // Measured now: a browser says nothing when only the place of something changes.
    air.measureLayout(myPage.current, (_x, y, _width, height) => {
      // A message makes room below itself, for as long as it is there. My page doesn't go up for it.
      const over = y + Math.min(height, airOf(AIR.belowNumbers)) - restAbove - ends;
      // A few points are not worth another movement.
      if (over <= 6) return;
      // The gaps give it softly. Until they have, the same height would count twice.
      looked.current.at = Date.now() + MOTION.reshape + 100;
      setTooHigh((before) => ({ ...before, [layoutKey]: (before[layoutKey] ?? 0) + Math.ceil(over) }));
    });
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
  const keepsPlace = !recovery && lacking + missing <= canGive;
  const share = 1 - Math.min(1, (lacking + missing) / canGive);
  const airOf = (gap: { least: number; most: number }) => Math.round(gap.least + (gap.most - gap.least) * share);
  const underPlace = useSoft(airOf(AIR.belowNumbers));
  const shownNote = short && !p.error ? null : note;
  const notePlace = useNotePlace(!!shownNote);
  const air = useSharedValue(0);
  // The button to reconnect comes right after it: there the air itself makes room for the note.
  // It keeps doing so until the button is gone, or the button would jump up over the note that leaves with it.
  const [isRecovering, setIsRecovering] = useState(!!recovery);
  if (recovery && !isRecovering) setIsRecovering(true);
  const { at: noteAt, height: noteHeight } = notePlace;
  const underNumbers = useAnimatedStyle(() => {
    const least = isRecovering ? Math.max(underPlace.value, noteAt.value * roomOf(noteHeight.value)) : underPlace.value;
    return { minHeight: least };
  }, [isRecovering]);
  // Its picture has air of its own around the case. What lies over the rows above and below shows nothing there.
  const boardAt = airOf(AIR.aboveBoard) + restAt("aboveBoard") - Math.round(pageWidth * CASE_TOP);
  const boardMargin = useSoft(boardAt);
  const boardPlace = useAnimatedStyle(() => ({ marginTop: boardMargin.value }));
  const board = (
    <Animated.View style={[{ marginBottom: -Math.round(pageWidth * (0.75 - CASE_BOTTOM)) }, boardPlace]}>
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
    <View style={{ marginHorizontal: side }}>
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
    <View>
    <View ref={myPage}>
      <View>
        <View style={[s.spread, { gap: 8, marginHorizontal: side, zIndex: 1 }]}>
          <View accessible accessibilityRole="image" accessibilityLabel="AddOne" style={[s.row, { minHeight: ROW, flexShrink: 1 }]}>
            <Image
              source={require("../../assets/branding/logos/ao_white_h.png")}
              style={{ width: Math.min(width * 0.29, 122), height: 31, flexShrink: 1 }}
              resizeMode="contain"
            />
          </View>
          <GivesWay isAway={!!p.add}><StatusRow data={p} /></GivesWay>
        </View>
        {board}
        <TopShade />
        {p.boards ? <><Air least={airOf(AIR.aboveSmallBoards) + restAt("aboveSmallBoards")} />{p.boards}</> : null}
      </View>
      <Air least={airOf(several ? AIR.belowSmallBoards : AIR.belowBoard) + restAt("belowBoard")} />
      {habit}
      {/* It closes where it stood: without it the page has room again. */}
      <Fold calm onClosed={() => setIsRecovering(false)}>{recovery && short ? <View style={{ paddingTop: 16, paddingBottom: 6 }}>{recovery}</View> : null}</Fold>
      <View
        style={{
          marginHorizontal: side,
        }}
      >
        <Air least={airOf(AIR.aboveNumbers) + restAt("aboveNumbers")} />
        <View>
          <GivesWay isAway={!!p.add}><Register available={available} data={p} /></GivesWay>
          {/* On "Add a board", in the place of the numbers. */}
          {adding ? <GivesWay arrives isAway={!p.add} style={{ position: "absolute", top: 8, left: 0, right: 0 }}><Button label={adding.label} onPress={adding.onPress} /></GivesWay> : null}
        </View>
      </View>
      <Animated.View
        ref={airBelow}
        onLayout={({ nativeEvent: { layout } }) => {
          air.value = layout.height;
          if (looked.current.at === 0) look();
          else lookAtRest();
        }}
        style={underNumbers}
      >
        <NoteInAir covered={usesDock(width) ? dockHeight + dockInset(bottom) : 0} note={shownNote} place={notePlace} side={side} />
      </Animated.View>
      <Fold calm onClosed={() => setIsRecovering(false)}>{recovery && !short ? <View style={{ paddingBottom: Math.round(16 + 8 * share) }}>{recovery}</View> : null}</Fold>
    </View>
    <NoteRoom air={air} isOff={isRecovering} place={notePlace} />
    </View>
  );
}
