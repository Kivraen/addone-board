// Small building blocks shared by the community screens, in the app's
// black-glass language (constants/theme.ts, Docs/AddOne_UI_Direction.md):
// one obvious action, short lines, quiet helpers.

import { Ionicons } from "@expo/vector-icons";
import { Image as ExpoImage } from "expo-image";
import { Stack, useRouter, type Href } from "expo-router";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Dimensions,
  findNodeHandle,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Pressable,
  type ScrollView,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FriendsRouteHeader } from "@/components/app/friends-route-header";
import { ScreenScrollView, ScreenSection } from "@/components/layout/screen-frame";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { revealDelta } from "@/lib/community/rules";
import type { CommunityProblem } from "@/lib/community/types";

export type IconName = keyof typeof Ionicons.glyphMap;

export function initials(name: string) {
  const letters = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
  return letters || "A";
}

/** A person's picture: the URL the server gave (its own storage path) or initials when there is none or it fails. */
export function Avatar({ name, size = 44, url }: { name: string; size?: number; url?: string | null }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (url && failedUrl !== url) {
    return (
      <ExpoImage
        accessibilityIgnoresInvertColors
        onError={() => setFailedUrl(url)}
        source={{ uri: url }}
        style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: withAlpha(theme.colors.textPrimary, 0.08) }}
      />
    );
  }
  return (
    <View
      style={{
        alignItems: "center",
        justifyContent: "center",
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: withAlpha(theme.colors.textPrimary, 0.08),
      }}
    >
      <Text style={{ color: theme.colors.textPrimary, fontSize: Math.max(13, Math.round(size * 0.36)), fontWeight: "600" }}>
        {initials(name)}
      </Text>
    </View>
  );
}

export function SectionLabel({ children, trailing }: { children: string; trailing?: ReactNode }) {
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 4 }}>
      <Text
        accessibilityRole="header"
        style={{
          color: theme.colors.textTertiary,
          fontFamily: theme.typography.micro.fontFamily,
          fontSize: theme.typography.micro.fontSize,
          lineHeight: theme.typography.micro.lineHeight,
          letterSpacing: theme.typography.micro.letterSpacing,
          textTransform: "uppercase",
        }}
      >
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
              ? theme.colors.accentSuccess
              : tone === "quiet"
                ? theme.colors.textTertiary
                : theme.colors.textSecondary,
        fontFamily: theme.typography.body.fontFamily,
        fontSize: tone === "quiet" ? 13 : 15,
        lineHeight: tone === "quiet" ? 18 : 22,
        textAlign: center ? "center" : undefined,
      }}
    >
      {children}
    </Text>
  );
}

export function Button(props: {
  label: string;
  onPress: () => void;
  tone?: "primary" | "secondary" | "destructive";
  loading?: boolean;
  disabled?: boolean;
  icon?: IconName;
  compact?: boolean;
  accessibilityLabel?: string;
}) {
  const tone = props.tone ?? "primary";
  const blocked = Boolean(props.disabled || props.loading);
  const filled = tone === "primary";
  const color = filled
    ? blocked
      ? theme.colors.textSecondary
      : theme.colors.textInverse
    : tone === "destructive"
      ? theme.colors.statusErrorMuted
      : theme.colors.textPrimary;
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      accessibilityState={{ busy: props.loading, disabled: blocked }}
      disabled={blocked}
      onPress={props.onPress}
      style={({ pressed }) => ({
        minHeight: props.compact ? 36 : 48,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 8,
        paddingHorizontal: props.compact ? 14 : 18,
        borderRadius: props.compact ? 12 : theme.radius.sheet,
        borderCurve: "continuous",
        borderWidth: filled ? 0 : 1,
        borderColor:
          tone === "destructive" ? withAlpha(theme.colors.statusErrorMuted, 0.28) : withAlpha(theme.colors.textPrimary, 0.12),
        backgroundColor: filled
          ? blocked
            ? withAlpha(theme.colors.textPrimary, 0.12)
            : theme.colors.control
          : tone === "destructive"
            ? withAlpha(theme.colors.statusErrorMuted, 0.08)
            : withAlpha(theme.colors.bgElevated, 0.8),
        opacity: pressed ? 0.78 : props.disabled ? 0.6 : 1,
      })}
    >
      {props.loading ? (
        <ActivityIndicator color={color} />
      ) : (
        <>
          {props.icon ? <Ionicons color={color} name={props.icon} size={props.compact ? 15 : 18} /> : null}
          <Text style={{ color, fontSize: props.compact ? 14 : 16, fontWeight: "600", letterSpacing: -0.2 }}>{props.label}</Text>
        </>
      )}
    </Pressable>
  );
}

export function Notice({ tone, text }: { tone: "success" | "error" | "info"; text: string }) {
  const color = tone === "error" ? theme.colors.statusErrorMuted : tone === "success" ? theme.colors.accentSuccess : theme.colors.textSecondary;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        borderRadius: theme.radius.sheet,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: withAlpha(color, 0.22),
        backgroundColor: withAlpha(color, 0.08),
        paddingHorizontal: 14,
        paddingVertical: 12,
      }}
    >
      <Ionicons
        color={color}
        name={tone === "error" ? "alert-circle-outline" : tone === "success" ? "checkmark-circle-outline" : "information-circle-outline"}
        size={18}
        style={{ marginTop: 2 }}
      />
      <Text selectable style={{ flex: 1, color, fontSize: 14, lineHeight: 20 }}>
        {text}
      </Text>
    </View>
  );
}

const PROBLEM_ICONS: Record<CommunityProblem["kind"], IconName> = {
  offline: "cloud-offline-outline",
  rate_limited: "hourglass-outline",
  suspended: "pause-circle-outline",
  join_required: "people-outline",
  not_found: "search-outline",
  request_gone: "mail-open-outline",
  signed_out: "log-in-outline",
  error: "alert-circle-outline",
};

/** One centred message with at most one action. Used for empty, offline, limited and failed states. */
/** What every community page shows while the server's community switch is off. */
export function CommunityClosedCard() {
  return <StateCard body="The community isn't open on this server yet." icon="time-outline" title="Not available yet" />;
}

export function StateCard(props: {
  icon: IconName;
  title: string;
  body?: string;
  actionLabel?: string;
  onAction?: () => void;
  actionLoading?: boolean;
}) {
  return (
    <GlassCard style={{ alignItems: "center", gap: 12, paddingHorizontal: 22, paddingVertical: 26 }}>
      <View
        style={{
          alignItems: "center",
          alignSelf: "center",
          justifyContent: "center",
          width: 48,
          height: 48,
          borderRadius: 24,
          backgroundColor: withAlpha(theme.colors.accentSuccess, 0.1),
        }}
      >
        <Ionicons color={theme.colors.accentSuccess} name={props.icon} size={22} />
      </View>
      <Text style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600", textAlign: "center" }}>{props.title}</Text>
      {props.body ? <Body center>{props.body}</Body> : null}
      {props.actionLabel && props.onAction ? (
        <View style={{ alignSelf: "stretch", paddingTop: 4 }}>
          <Button label={props.actionLabel} loading={props.actionLoading} onPress={props.onAction} tone="secondary" />
        </View>
      ) : null}
    </GlassCard>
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
    <GlassCard style={{ paddingHorizontal: 18, paddingVertical: 18 }}>
      <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 12 }}>
        <ActivityIndicator color={theme.colors.accentSuccess} />
        <Body>{label}</Body>
      </View>
    </GlassCard>
  );
}

export function Segmented<Value extends string>(props: {
  options: { value: Value; label: string; badge?: number }[];
  value: Value;
  onChange: (value: Value) => void;
}) {
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        gap: 2,
        padding: 4,
        borderRadius: 16,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: withAlpha(theme.colors.textPrimary, 0.08),
        backgroundColor: withAlpha(theme.colors.bgElevated, 0.7),
      }}
    >
      {props.options.map((option) => {
        const selected = option.value === props.value;
        return (
          <Pressable
            accessibilityLabel={option.badge ? `${option.label}, ${option.badge} new` : option.label}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            key={option.value}
            onPress={() => {
              if (!selected) {
                triggerNavigationHaptic();
                props.onChange(option.value);
              }
            }}
            style={{
              flexGrow: 1,
              flexShrink: 1,
              flexBasis: "auto",
              minHeight: 38,
              paddingHorizontal: 6,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 4,
              borderRadius: 12,
              borderCurve: "continuous",
              backgroundColor: selected ? theme.colors.control : "transparent",
            }}
          >
            <Text
              numberOfLines={1}
              style={{ color: selected ? theme.colors.textInverse : theme.colors.textSecondary, fontSize: 13.5, fontWeight: selected ? "600" : "500" }}
            >
              {option.label}
            </Text>
            {option.badge ? (
              <View
                style={{
                  minWidth: 18,
                  height: 18,
                  borderRadius: 9,
                  alignItems: "center",
                  justifyContent: "center",
                  paddingHorizontal: 5,
                  backgroundColor: theme.colors.statusErrorMuted,
                }}
              >
                <Text style={{ color: theme.colors.textInverse, fontSize: 11, fontWeight: "700", fontVariant: ["tabular-nums"] }}>
                  {option.badge > 9 ? "9+" : String(option.badge)}
                </Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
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
  const details = [props.handle ? `@${props.handle}` : null, props.subtitle].filter(Boolean).join(" · ");
  const content = (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10 }}>
      <Avatar name={props.displayName} size={42} url={props.avatarUrl} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 16, fontWeight: "600", letterSpacing: -0.2 }}>
          {props.displayName}
        </Text>
        {details ? (
          <Text numberOfLines={1} style={{ color: theme.colors.textTertiary, fontSize: 13 }}>
            {details}
          </Text>
        ) : null}
      </View>
      {props.trailing}
      {props.onPress && !props.trailing ? <Ionicons color={theme.colors.textTertiary} name="chevron-forward" size={17} /> : null}
    </View>
  );
  if (!props.onPress) return content;
  return (
    <Pressable
      accessibilityHint="Opens their page"
      accessibilityLabel={props.displayName}
      accessibilityRole="button"
      onPress={() => {
        triggerNavigationHaptic();
        props.onPress?.();
      }}
      style={({ pressed }) => ({ opacity: pressed ? 0.6 : 1 })}
    >
      {content}
    </Pressable>
  );
}

export function ListCard({ children }: { children: ReactNode }) {
  return <GlassCard style={{ paddingHorizontal: 16, paddingVertical: 6 }}>{children}</GlassCard>;
}

export function Divider() {
  return <View style={{ height: 1, backgroundColor: withAlpha(theme.colors.textPrimary, 0.06) }} />;
}

/**
 * An inline "are you sure" panel. Works the same on iPhone and web, and keeps
 * the choice on the page. When it opens, screen readers move to its title and
 * hear the question.
 */
// ---------------------------------------------------------------------------
// Inline confirms scroll themselves into view
// ---------------------------------------------------------------------------

interface RevealScroll {
  /** Scroll the page by dy points (positive: down). */
  scrollBy: (dy: number) => void;
  /** Window points covered at the top (header, safe area) and bottom (dock, home indicator). */
  topObstruction: number;
  bottomObstruction: number;
}

const RevealScrollContext = createContext<RevealScroll | null>(null);

/**
 * For the screen that owns the scroll view: pass `ref` and `onScroll` to it
 * and wrap its content in `<RevealScrollProvider value={value}>`. Every
 * ConfirmPanel inside then scrolls itself fully into view when it opens.
 */
export function useRevealScrollHost(options: { topObstruction: number; bottomObstruction: number }) {
  const ref = useRef<ScrollView>(null);
  const offset = useRef(0);
  const onScroll = useCallback((event: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = event.nativeEvent.contentOffset.y;
  }, []);
  const { topObstruction, bottomObstruction } = options;
  const value = useMemo<RevealScroll>(
    () => ({
      scrollBy: (dy) => ref.current?.scrollTo({ y: Math.max(0, offset.current + dy), animated: true }),
      topObstruction,
      bottomObstruction,
    }),
    [bottomObstruction, topObstruction],
  );
  return { ref, onScroll, value };
}

export const RevealScrollProvider = RevealScrollContext.Provider;

export function ConfirmPanel(props: {
  title: string;
  body: string;
  confirmLabel: string;
  destructive?: boolean;
  busy?: boolean;
  /** The confirm button can't be pressed yet (something it needs hasn't loaded). */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleRef = useRef<Text>(null);
  const boxRef = useRef<View>(null);
  const reveal = useContext(RevealScrollContext);
  const pendingReveal = useRef(true);
  const revealNow = () => {
    const box = boxRef.current;
    if (!box) return;
    if (!reveal) {
      // No host (a screen that doesn't provide one): the browser can still do it.
      if (process.env.EXPO_OS === "web") {
        (box as unknown as { scrollIntoView?: (options: object) => void }).scrollIntoView?.({ block: "nearest", behavior: "smooth" });
      }
      return;
    }
    box.measureInWindow((_x, top, _width, height) => {
      const dy = revealDelta(
        { top, height },
        { windowHeight: Dimensions.get("window").height, topObstruction: reveal.topObstruction, bottomObstruction: reveal.bottomObstruction },
      );
      if (dy !== 0) reveal.scrollBy(dy);
    });
  };
  useEffect(() => {
    pendingReveal.current = true;
  }, [props.title]);
  useEffect(() => {
    const node = titleRef.current as unknown as { focus?: () => void } | null;
    if (process.env.EXPO_OS === "web") {
      node?.focus?.();
    } else {
      const handle = titleRef.current ? findNodeHandle(titleRef.current) : null;
      if (handle) AccessibilityInfo.setAccessibilityFocus(handle);
    }
    AccessibilityInfo.announceForAccessibility(`${props.title} ${props.body}`);
    // Only when the panel opens or its question changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.title]);
  return (
    <View
      collapsable={false}
      onLayout={() => {
        // Once per opening (or new question), after it has its place.
        if (!pendingReveal.current) return;
        pendingReveal.current = false;
        requestAnimationFrame(revealNow);
      }}
      ref={boxRef}
    >
    <GlassCard
      style={{
        gap: 12,
        paddingHorizontal: 18,
        paddingVertical: 18,
        borderColor: props.destructive ? withAlpha(theme.colors.statusErrorMuted, 0.3) : undefined,
      }}
    >
      <Text
        accessibilityRole="header"
        ref={titleRef}
        style={{ color: theme.colors.textPrimary, fontSize: 17, fontWeight: "600" }}
        {...(process.env.EXPO_OS === "web" ? ({ tabIndex: -1 } as object) : {})}
      >
        {props.title}
      </Text>
      <Body>{props.body}</Body>
      <View style={{ flexDirection: "row", gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Button disabled={props.busy} label="Cancel" onPress={props.onCancel} tone="secondary" />
        </View>
        <View style={{ flex: 1 }}>
          <Button
            disabled={props.confirmDisabled}
            label={props.confirmLabel}
            loading={props.busy}
            onPress={props.onConfirm}
            tone={props.destructive ? "destructive" : "primary"}
          />
        </View>
      </View>
    </GlassCard>
    </View>
  );
}

export function RowAction(props: { icon: IconName; label: string; onPress: () => void; destructive?: boolean; detail?: string }) {
  const color = props.destructive ? theme.colors.statusErrorMuted : theme.colors.textPrimary;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={props.onPress}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 13, opacity: pressed ? 0.6 : 1 })}
    >
      <View
        style={{
          alignItems: "center",
          justifyContent: "center",
          width: 32,
          height: 32,
          borderRadius: 10,
          backgroundColor: props.destructive ? withAlpha(theme.colors.statusErrorMuted, 0.08) : withAlpha(theme.colors.accentSuccess, 0.06),
        }}
      >
        <Ionicons color={props.destructive ? theme.colors.statusErrorMuted : theme.colors.accentSuccess} name={props.icon} size={18} />
      </View>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={{ color, fontSize: 16, fontWeight: "500" }}>{props.label}</Text>
        {props.detail ? <Text style={{ color: theme.colors.textTertiary, fontSize: 13 }}>{props.detail}</Text> : null}
      </View>
      <Ionicons color={props.destructive ? theme.colors.statusErrorMuted : theme.colors.textTertiary} name="chevron-forward" size={16} />
    </Pressable>
  );
}

/** A pushed community screen: header with back, then content. */
export function CommunityScreen(props: { title: string; children: ReactNode; fallbackHref?: Href }) {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // The header scrolls with the page; only the safe areas cover it.
  const reveal = useRevealScrollHost({ topObstruction: insets.top, bottomObstruction: insets.bottom });
  return (
    <RevealScrollProvider value={reveal.value}>
      <Stack.Screen options={{ headerShown: false }} />
      <ScreenScrollView
        onScroll={reveal.onScroll}
        ref={reveal.ref}
        scrollEventThrottle={16}
        // The page runs to the bottom edge, under the home indicator, and ends above it.
        bottomInset={theme.layout.scrollBottom + insets.bottom}
        contentContainerStyle={{ gap: 18, paddingTop: 8 }}
        contentInsetAdjustmentBehavior="never"
        contentMaxWidth={560}
        header={
          <FriendsRouteHeader
            onBack={() => {
              if (router.canGoBack()) {
                router.back();
                return;
              }
              router.replace(props.fallbackHref ?? "/friends");
            }}
            title={props.title}
          />
        }
        safeAreaEdges={["top", "left", "right"]}
      >
        <ScreenSection style={{ gap: 18 }}>{props.children}</ScreenSection>
      </ScreenScrollView>
    </RevealScrollProvider>
  );
}
