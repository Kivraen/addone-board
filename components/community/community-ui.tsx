// Small building blocks shared by the community screens, in the app's
// black-glass language (constants/theme.ts, Docs/AddOne_UI_Direction.md):
// one obvious action, short lines, quiet helpers.

import { Image as ExpoImage } from "expo-image";
import { Stack, useRouter, type Href } from "expo-router";
import { type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, useWindowDimensions, View } from "react-native";
import Animated, { useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AtOnce } from "@/components/ui/at-once";
import { BoardBeside } from "@/components/layout/board-beside";
import type { PageBarAction } from "@/components/layout/page-bar";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { SettingsGroup, SettingsSwitchRow } from "@/components/settings/device-settings-scaffold";
import { Appear } from "@/components/ui/appear";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { Icon, type IconName } from "@/components/ui/icon";
import { Press } from "@/components/ui/press";
import { Said } from "@/components/ui/said";
import { Toggle } from "@/components/ui/toggle";
import { theme } from "@/constants/theme";
import { useAccent } from "@/hooks/use-accent";
import { useAnnounce } from "@/hooks/use-announce";
import { useMeasuredWidth } from "@/hooks/use-measured-width";
import { withAlpha } from "@/lib/color";
import { triggerNavigationHaptic } from "@/lib/haptics";
import type { CommunityProblem } from "@/lib/community/types";
import { HOLDS_A_NAME } from "@/lib/measure";
import { HAS_NATIVE_BAR } from "@/lib/page-bar-options";
import { isWideWebLayout, WIDE_PAGE } from "@/lib/web-layout";
import { SECTION_HEADING } from "@/lib/web-a11y";

export { Button, type IconName };

export function initials(name: string) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  return letters || "A";
}

const INITIALS_AFTER_MS = 1_500;

/** A person's picture: the URL the server gave (its own storage path) or initials when there is none or it fails. */
export function Avatar({ name, onShown, size = 44, url }: { /** Null: not known yet, so an empty circle. */ name: string | null; /** Its picture is on the screen now, or can't be read. */ onShown?: () => void; size?: number; url?: string | null }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [isLate, setIsLate] = useState(false);
  const atOnce = useContext(AtOnce);
  useEffect(() => {
    const timer = setTimeout(() => setIsLate(true), INITIALS_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <View
      // The name stands beside it.
      aria-hidden
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
      }}
    >
      <Text allowFontScaling={false} style={{ color: theme.colors.textPrimary, fontSize: Math.max(13, Math.round(size * 0.36)), fontWeight: "600", opacity: url && failedUrl !== url && !isLate ? 0 : 1 }}>
        {name === null ? "" : initials(name)}
      </Text>
      {/* Over the initials, which stand in only for a missing or slow picture: otherwise every face would change once. */}
      {url && failedUrl !== url ? (
        <ExpoImage
          accessibilityIgnoresInvertColors
          onDisplay={onShown}
          onError={() => {
            setFailedUrl(url);
            onShown?.();
          }}
          source={{ uri: url }}
          style={{ position: "absolute", width: size, height: size, borderRadius: size / 2 }}
          transition={atOnce ? 0 : 160}
        />
      ) : null}
    </View>
  );
}

export function SectionLabel({ children, trailing }: { children: string; trailing?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
      <Text {...SECTION_HEADING} accessibilityRole="header" style={{ color: theme.colors.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.15 }}>
        {children}
      </Text>
      {trailing}
    </View>
  );
}

export function Headline({ children }: { children: string }) {
  return (
    <Text style={{ color: theme.colors.textPrimary, fontSize: 22, lineHeight: 27, fontWeight: "600", letterSpacing: -0.45 }}>
      {children}
    </Text>
  );
}

export function Body({ children, tone = "default", center }: { children: ReactNode; tone?: "default" | "quiet" | "error" | "success"; center?: boolean }) {
  return (
    <Text
      selectable
      style={{
        color:
          tone === "error"
            ? theme.colors.statusErrorMuted
            : tone === "success"
              ? theme.colors.textPrimary
              : tone === "quiet"
                ? theme.colors.textTertiary
                : theme.colors.textSecondary,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: tone === "quiet" ? 14 : 16,
        lineHeight: tone === "quiet" ? 19 : 23,
        textAlign: center ? "center" : undefined,
      }}
    >
      {children}
    </Text>
  );
}

/** One line about what happened or what is off, without a box of its own. */
export function Notice({ tone, text }: { tone: "success" | "error" | "info"; text: string }) {
  useAnnounce(tone === "info" ? null : text);
  const color = tone === "error" ? theme.colors.statusErrorMuted : tone === "success" ? theme.colors.textPrimary : theme.colors.textSecondary;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
      <View style={{ marginTop: 1 }}>
        <Icon color={color} name={tone === "error" ? "alert" : tone === "success" ? "checkCircle" : "info"} size={17} />
      </View>
      <Text selectable style={{ flex: 1, color, fontSize: 15, lineHeight: 21 }}>
        {text}
      </Text>
    </View>
  );
}

const PROBLEM_ICONS: Record<CommunityProblem["kind"], IconName> = {
  offline: "offline",
  rate_limited: "wait",
  suspended: "pause",
  join_required: "people",
  not_found: "search",
  request_gone: "mail",
  signed_out: "person",
  error: "alert",
};

/** What every community page shows while the server's community switch is off. */
export function CommunityClosedCard() {
  return <StateCard body="The community isn't open on this server yet." icon="wait" title="Not available yet" />;
}

/** One centred message with at most one action, for empty, offline, limited and failed states. It stands on the page itself, not in a box. */
export function StateCard(props: {
  icon: IconName;
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
  actionLoading?: boolean;
}) {
  return (
    <View style={{ alignItems: "center", gap: 20, paddingHorizontal: 12, paddingVertical: 56 }}>
      <Icon color={theme.colors.textTertiary} name={props.icon} size={34} weight="regular" />
      <View style={{ alignItems: "center", gap: 6, maxWidth: 300 }}>
        <Text style={{ color: theme.colors.textPrimary, fontSize: 20, lineHeight: 25, fontWeight: "600", letterSpacing: -0.45, textAlign: "center" }}>{props.title}</Text>
        {props.body ? <Body center>{props.body}</Body> : null}
      </View>
      {props.actionLabel && props.onAction ? (
        <Button compact label={props.actionLabel} loading={props.actionLoading} onPress={props.onAction} tone="secondary" />
      ) : null}
    </View>
  );
}

export function ProblemCard({ problem, onRetry }: { problem: CommunityProblem; onRetry?: () => void }) {
  return (
    <StateCard
      actionLabel={problem.canRetry && onRetry ? "Try again" : undefined}
      body={problem.body}
      icon={PROBLEM_ICONS[problem.kind]}
      onAction={onRetry}
      title={problem.title}
    />
  );
}

export function LoadingCard({ label }: { label: string }) {
  return (
    <View accessibilityLabel={label} accessibilityLiveRegion="polite" accessibilityRole="progressbar" accessible style={{ alignItems: "center", paddingVertical: 72 }}>
      {/* A quick answer shows no spinner at all. */}
      <Appear delay={250}>
        <ActivityIndicator color={theme.colors.textSecondary} />
      </Appear>
    </View>
  );
}

const SEGMENT_INSET = 3;
const segmentStyle = (prominent: boolean) => ({ flex: 1, minWidth: 0, minHeight: prominent ? 44 : 38, paddingHorizontal: 10, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 }) as const;

/** Apple's segmented control in the app's own dark: the thumb slides, the text only gets brighter. */
export function Segmented<Value extends string>(props: {
  options: { value: Value; label: string; badge?: number; /** How many it holds, once known. */ count?: number | null; /** The label is something a person typed. */ holdsName?: boolean; /** Pressed again it opens a list, which is open or not. */ list?: "closed" | "open" }[];
  value: Value;
  onChange: (value: Value) => void;
  /** Two parts of a page, on top of it: taller, with a light thumb that nobody overlooks. */
  prominent?: boolean;
}) {
  const { width, ...measured } = useMeasuredWidth();
  const accent = useAccent();
  const { prominent = false } = props;
  const reduced = useReducedMotion();
  const count = props.options.length;
  const index = Math.max(0, props.options.findIndex((option) => option.value === props.value));
  const step = width > 0 ? (width - SEGMENT_INSET * 2) / count : 0;
  const x = useSharedValue(0);
  const placedAt = useRef(0);
  // It slides only when another option is chosen, not when the page appears or changes its width.
  useLayoutEffect(() => {
    x.value = step > 0 && placedAt.current === step && !reduced ? withTiming(index * step, { duration: 220 }) : index * step;
    placedAt.current = step;
  }, [index, reduced, step, x]);
  const thumb = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  // The light thumb carries dark copies of the labels, which stay where they are: at its edge a word is dark on
  // the thumb and light beside it. Colors that change at once can't be read until the thumb has arrived.
  const held = useAnimatedStyle(() => ({ transform: [{ translateX: -x.value }] }));
  const carriesLabels = prominent && step > 0;
  const labelOf = (option: (typeof props.options)[number], isOn: boolean) => {
    const color = prominent ? (isOn ? theme.colors.bgBase : theme.colors.textPrimary) : isOn ? theme.colors.textPrimary : theme.colors.textSecondary;
    return (
      <>
        <Text maxFontSizeMultiplier={1.6} numberOfLines={1} style={{ flexShrink: 1, color, fontSize: prominent ? 16 : 15, fontWeight: isOn || prominent ? "600" : "500", letterSpacing: -0.2 }}>
          {option.label}
          {option.count ? <Text style={{ color: theme.colors.textTertiary, fontWeight: "500", fontVariant: ["tabular-nums"] }}>{`  ${option.count}`}</Text> : null}
        </Text>
        {option.list ? <Icon color={color} name={option.list === "open" ? "chevronUp" : "chevronDown"} size={12} weight="semibold" /> : null}
        {option.badge ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: prominent && isOn ? color : accent }} /> : null}
      </>
    );
  };
  const moving = (
    <Animated.View
      pointerEvents="none"
      style={[
        {
          position: "absolute",
          top: SEGMENT_INSET,
          bottom: SEGMENT_INSET,
          left: SEGMENT_INSET,
          width: step,
          borderRadius: 11,
          borderCurve: "continuous",
          backgroundColor: prominent ? theme.colors.control : "#383B40",
          boxShadow: "0px 2px 8px rgba(0,0,0,0.28)",
        },
        thumb,
      ]}
    >
      {carriesLabels ? (
        <View aria-hidden importantForAccessibility="no-hide-descendants" style={{ flex: 1, overflow: "hidden", borderRadius: 11, borderCurve: "continuous" }}>
          <Animated.View style={[{ flex: 1, width: step * count, flexDirection: "row" }, held]}>
            {props.options.map((option) => (
              <View key={option.value} style={segmentStyle(prominent)}>
                {labelOf(option, true)}
              </View>
            ))}
          </Animated.View>
        </View>
      ) : null}
    </Animated.View>
  );
  return (
    <View
      accessibilityRole="tablist"
      {...measured}
      style={{ flexDirection: "row", padding: SEGMENT_INSET, borderRadius: 14, borderCurve: "continuous", backgroundColor: withAlpha(theme.colors.textPrimary, prominent ? 0.13 : 0.07) }}
    >
      {step > 0 && !carriesLabels ? moving : null}
      {props.options.map((option) => {
        const selected = option.value === props.value;
        return (
          <Pressable
            {...(option.holdsName ? HOLDS_A_NAME : null)}
            accessibilityHint={option.list && selected ? "Shows your boards" : undefined}
            accessibilityLabel={option.badge ? `${option.label}, ${option.badge} new` : option.count ? `${option.label}, ${option.count}` : option.label}
            accessibilityRole="tab"
            accessibilityState={{ expanded: option.list ? option.list === "open" : undefined, selected }}
            aria-expanded={option.list ? option.list === "open" : undefined}
            aria-selected={selected}
            key={option.value}
            onPress={() => {
              if (!selected || option.list) {
                triggerNavigationHaptic();
                props.onChange(option.value);
              }
            }}
            style={segmentStyle(prominent)}
          >
            {labelOf(option, selected && !carriesLabels)}
          </Pressable>
        );
      })}
      {carriesLabels ? moving : null}
    </View>
  );
}

export function PersonRow(props: {
  displayName: string;
  handle: string | null;
  avatarUrl?: string | null;
  subtitle?: string | null;
  onPress?: () => void;
  trailing?: ReactNode;
}) {
  const details = [props.handle ? `@${props.handle}` : null, props.subtitle].filter(Boolean);
  const content = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 }}>
      <Avatar name={props.displayName} size={42} url={props.avatarUrl} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 16, fontWeight: "600", letterSpacing: -0.2 }}>
          {props.displayName}
        </Text>
        {details.map((line) => (
          <Text key={line} numberOfLines={1} style={{ color: theme.colors.textTertiary, fontSize: 13 }}>
            {line}
          </Text>
        ))}
      </View>
      {props.trailing}
      {props.onPress && !props.trailing ? <Icon color={theme.colors.textTertiary} name="chevron" size={14} /> : null}
    </View>
  );
  if (!props.onPress) return content;
  return (
    <Press
      {...HOLDS_A_NAME}
      accessibilityHint="Opens their page"
      // A browser reads the name and @username it shows.
      accessibilityLabel={process.env.EXPO_OS === "web" ? undefined : [props.displayName, ...details].filter(Boolean).join(", ")}
      accessibilityRole="button"
      onPress={() => {
        triggerNavigationHaptic();
        props.onPress?.();
      }}
    >
      {content}
    </Press>
  );
}

export function ListCard({ children }: { children: ReactNode }) {
  return <GlassCard style={{ paddingHorizontal: 18, paddingVertical: 4 }}>{children}</GlassCard>;
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.06) }} />;
}

export function RowAction(props: { icon: IconName; label: string; onPress: () => void; destructive?: boolean; detail?: string }) {
  const color = props.destructive ? theme.colors.statusErrorMuted : theme.colors.textPrimary;
  return (
    <Press
      accessibilityRole="button"
      onPress={props.onPress}
      style={{ flexDirection: "row", alignItems: "center", gap: 14, minHeight: 56, paddingVertical: 10 }}
    >
      <View style={{ width: 26, alignItems: "center" }}>
        <Icon color={props.destructive ? color : theme.colors.textSecondary} name={props.icon} size={19} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color, fontSize: 17, letterSpacing: -0.3 }}>{props.label}</Text>
        {props.detail ? <Text numberOfLines={1} style={{ color: theme.colors.textTertiary, fontSize: 14, lineHeight: 19 }}>{props.detail}</Text> : null}
      </View>
    </Press>
  );
}

/** One setting that is on or off, with a line on what it does. */
export function SwitchRow(props: {
  accessibilityLabel?: string;
  body?: string;
  disabled?: boolean;
  onChange: (value: boolean) => void;
  /** The place where `say` puts what became of a tap on it. */
  said?: string;
  title: string;
  value: boolean;
}) {
  return (
    <SettingsGroup footer={props.body}>
      <SettingsSwitchRow accessibilityLabel={props.accessibilityLabel} disabled={props.disabled} onChange={props.onChange} said={props.said} title={props.title} value={props.value} />
    </SettingsGroup>
  );
}

/** A pushed community screen: the bar with back, then content. */
export function CommunityScreen(props: { title: string; children: ReactNode; fallbackHref?: Href; action?: PageBarAction; /** For a page with a heading of its own: where it ends, and `title` is only for the bar. */ headingEnd?: number; /** Stands beside the page on a computer. */ board?: ReactNode; boardOnPhone?: boolean; /** The page lays out the whole width of a computer itself. */ fill?: boolean; /** What the page waits for, in words for a screen reader. Then its content fades in. */ loading?: string | false }) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // What is there at once is just there.
  const [hasWaited, setHasWaited] = useState(Boolean(props.loading));
  if (props.loading && !hasWaited) setHasWaited(true);
  const content = props.loading ? <LoadingCard label={props.loading} /> : hasWaited ? <Appear gap={theme.layout.groupGap}>{props.children}</Appear> : props.children;
  return (
    <>
      {HAS_NATIVE_BAR ? null : <Stack.Screen options={{ headerShown: false }} />}
      <ScreenScrollView
        bar={{
          action: props.action,
          headingEnd: props.headingEnd,
          onBack: () => (router.canGoBack() ? router.back() : router.replace(props.fallbackHref ?? "/friends")),
          title: props.title,
        }}
        // The page runs to the bottom edge, under the home indicator, and ends above it. iOS adds that by itself.
        bottomInset={theme.layout.scrollBottom + (HAS_NATIVE_BAR ? 0 : insets.bottom)}
        contentContainerStyle={{ paddingTop: 8 }}
        contentMaxWidth={560}
        {...(wide ? WIDE_PAGE : null)}
        safeAreaEdges={["top", "left", "right"]}
      >
        {props.board ? (
          <BoardBeside board={props.board} gap={theme.layout.groupGap} onPhone={props.boardOnPhone}>
            {content}
          </BoardBeside>
        ) : (
          <ScreenSection style={{ gap: theme.layout.groupGap, maxWidth: wide && !props.fill ? 600 : undefined }}>{content}</ScreenSection>
        )}
      </ScreenScrollView>
    </>
  );
}
