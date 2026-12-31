import { LinearGradient } from "expo-linear-gradient";
import { Stack } from "expo-router";
import type { ReactElement, ReactNode } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { BarButton, StudioAction, StudioTitle } from "@/components/app/studio-controls";
import { Shows } from "@/components/ui/shows";
import { iconSymbol } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { withAlpha } from "@/lib/color";
import { type MenuItem, showMenu } from "@/lib/dialog";
import { triggerNavigationHaptic } from "@/lib/haptics";
import { isWideWebLayout } from "@/lib/web-layout";

export type PageBarAction =
  /** The page's own step: Save, Apply. */
  | { accessibilityLabel?: string; busy?: boolean; disabled?: boolean; label: string; onPress: () => void; /** Not the step that finishes the page. */ quiet?: boolean; type: "step" }
  /** The three dots. */
  | { items: MenuItem[]; label: string; title: string; type: "menu" };

/**
 * The bar at the top of a pushed page. It stays while the page scrolls under it, so there is always
 * a way back. On iPhone it is the system's own navigation bar, in Liquid Glass from iOS 26.
 */
export interface PageBar {
  action?: PageBarAction;
  /** Stands in the middle in place of a title, all the time. */
  center?: ReactElement;
  /** Closes the page in place of going back. */
  closes?: boolean;
  /** How far down the page's own heading ends, on a page that shows something else in place of the large title. */
  headingEnd?: number;
  /** Something lies over the whole page: the bar keeps its place, but nothing is in it. */
  hidden?: boolean;
  onBack: () => void;
  /** Large at the top of the page, and small in the bar once that has scrolled away. */
  title: string;
}

/** The height of a drawn bar, without what is above it. */
export const BAR_HEIGHT = 44;
export const WIDE_BAR_HEIGHT = 48;

const FADES_OVER = 22;

function SmallTitle({ atOnce, shown, title }: { atOnce?: boolean; shown: boolean; title: string }) {
  return (
    <Shows atOnce={atOnce} on={shown}>
      {/* The page has the same words as its heading. */}
      <View accessibilityElementsHidden aria-hidden importantForAccessibility="no-hide-descendants">
        <Text maxFontSizeMultiplier={1.3} numberOfLines={1} style={{ color: theme.colors.textPrimary, fontSize: 17, lineHeight: 22, fontWeight: "600", letterSpacing: -0.35, textAlign: "center" }}>
          {title}
        </Text>
      </View>
    </Shows>
  );
}

function rightItems(action: PageBarAction | undefined) {
  if (!action) return [];
  if (action.type === "menu") {
    return [
      {
        type: "menu" as const,
        accessibilityLabel: action.label,
        icon: { type: "sfSymbol" as const, name: iconSymbol("more") },
        label: "",
        menu: { items: action.items.map((item) => ({ type: "action" as const, destructive: item.destructive, label: item.label, onPress: item.onPress })) },
      },
    ];
  }
  if (!action.quiet) {
    // Drawn, not the system's prominent button: that one always writes in white, which can't be read on our light one.
    const { type: _type, ...step } = action;
    return [{ type: "custom" as const, element: <StudioAction {...step} />, hidesSharedBackground: true }];
  }
  return [
    {
      type: "button" as const,
      accessibilityLabel: action.accessibilityLabel ?? action.label,
      disabled: action.disabled || action.busy,
      label: action.label,
      labelStyle: { color: action.disabled || action.busy ? theme.colors.textTertiary : theme.colors.textPrimary, fontSize: 17, fontWeight: "600" },
      onPress: action.onPress,
      tintColor: theme.colors.textPrimary,
      variant: "plain" as const,
    },
  ];
}

/** Gives the page to the system's bar. Nothing is drawn here. */
export function NativePageBar({ bar, titleShown }: { bar: PageBar; titleShown: boolean }) {
  const { action, center, closes, hidden, onBack, title } = bar;
  const { width } = useWindowDimensions();
  return (
    <Stack.Screen
      options={{
        headerShown: true,
        // For a screen reader, which would say the route's own name.
        title,
        headerTitle: () =>
          hidden ? null : (center ?? (
            // As wide as what the buttons leave it.
            <View style={{ maxWidth: Math.max(80, width - 2 * (action?.type === "step" ? 104 : 76)) }}>
              <SmallTitle shown={titleShown} title={title} />
            </View>
          )),
        unstable_headerLeftItems: () =>
          hidden
            ? []
            : [
                {
                  type: "button",
                  accessibilityLabel: closes ? "Close" : "Back",
                  icon: { type: "sfSymbol", name: iconSymbol(closes ? "close" : "back") },
                  label: "",
                  onPress: onBack,
                  tintColor: theme.colors.textPrimary,
                },
              ],
        unstable_headerRightItems: () => (hidden ? [] : rightItems(action)),
      }}
    />
  );
}

function DrawnAction({ action }: { action: PageBarAction }) {
  if (action.type === "menu") {
    return (
      <BarButton
        icon="more"
        label={action.label}
        onPress={() => {
          triggerNavigationHaptic();
          showMenu(action.title, action.items);
        }}
      />
    );
  }
  const { type: _type, ...step } = action;
  return <StudioAction {...step} />;
}

/** The same bar where the system has none for us: in a browser. The page scrolls under it. */
export function DrawnPageBar({ bar, inset, maxWidth, titleShown, top }: { bar: PageBar; /** The page's own sides. */ inset: number; maxWidth: number; titleShown: boolean; top: number }) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { action, center, closes, hidden, onBack, title } = bar;
  // Opened from the Home Screen, a browser's page begins under the status bar.
  const { top: statusBar } = useSafeAreaInsets();
  if (hidden) return null;
  const height = wide ? WIDE_BAR_HEIGHT : BAR_HEIGHT;
  const base = theme.colors.bgBase;
  const end = statusBar + top + height;
  const solid = end / (end + FADES_OVER);
  return (
    // It takes every tap on its height: what lies under it can't be seen.
    <View style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 10, paddingHorizontal: inset, paddingTop: statusBar + top }}>
      <LinearGradient
        colors={[base, withAlpha(base, 0.94), withAlpha(base, 0)]}
        locations={[0, solid, 1]}
        pointerEvents="none"
        style={[StyleSheet.absoluteFill, { bottom: -FADES_OVER }]}
      />
      <View style={{ width: "100%", maxWidth, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: wide ? 18 : 12, minHeight: height }}>
        {/* Both sides take the same room on a phone, so that the title is in the middle. */}
        <View pointerEvents="box-none" style={wide ? undefined : { flex: 1, alignItems: "flex-start" }}>
          <BarButton icon={closes ? "close" : "back"} label={closes ? "Close" : "Back"} onPress={onBack} />
        </View>
        {wide ? (
          <View pointerEvents="box-none" style={{ flex: 1, minWidth: 0 }}>{center ?? (title && bar.headingEnd === undefined ? <StudioTitle title={title} /> : null)}</View>
        ) : (
          <View pointerEvents="none" style={{ flexShrink: 1, minWidth: 0 }}>{center ?? <SmallTitle shown={titleShown} title={title} />}</View>
        )}
        <View pointerEvents="box-none" style={wide ? undefined : { flex: 1, alignItems: "flex-end" }}>{action ? <DrawnAction action={action} /> : null}</View>
      </View>
    </View>
  );
}

/** What scrolls under a bar gets dark towards the screen's top, so that the bar can be read over lights too. */
export function TopEdge({ atOnce, height, on, top = 0 }: { atOnce?: boolean; /** Of the bar, with the status bar. */ height: number; on: boolean; top?: number }) {
  const base = theme.colors.bgBase;
  const full = height + FADES_OVER;
  return (
    <Shows atOnce={atOnce} on={on} style={{ position: "absolute", top, left: 0, right: 0, height: full }}>
      <LinearGradient colors={[base, withAlpha(base, 0.88), withAlpha(base, 0)]} locations={[0, (height - BAR_HEIGHT / 4) / full, 1]} style={{ flex: 1 }} />
    </Shows>
  );
}

/** From the safe area to the top row of Home, People and Profile: on all three it stands at the same height. */
export const TAB_TOP = 4;

/** As high as the large title beside it, also with large text. */
export function useTabRow() {
  return Math.max(BAR_HEIGHT, Math.floor(37 * 1.19 * Math.min(useWindowDimensions().fontScale, 1.6)));
}

export interface TabTop {
  /** Top right. It stays while the page scrolls. */
  action?: ReactNode;
  title: string;
}

/** The top of a page that has a tab of its own. Its large title is part of the page, on the same line. */
export function TabTopBar({ atOnce, puts, scrolled, titleShown, top: { action, title } }: { /** The page was put there, not scrolled. */ atOnce: boolean; /** Counts that: drawn anew, title and edge are right in the page's first picture. */ puts: number; scrolled: boolean; titleShown: boolean; top: TabTop }) {
  const { top: statusBar } = useSafeAreaInsets();
  const row = useTabRow();
  return (
    <View pointerEvents={scrolled ? "auto" : "box-none"} style={{ position: "absolute", top: 0, left: 0, right: 0, zIndex: 10, paddingHorizontal: theme.layout.pagePadding, paddingTop: TAB_TOP }}>
      <TopEdge key={`edge ${puts}`} atOnce={atOnce} height={statusBar + TAB_TOP + row} on={scrolled} top={-statusBar} />
      <View pointerEvents="box-none" style={{ width: "100%", maxWidth: 520, alignSelf: "center", flexDirection: "row", alignItems: "center", gap: 12, minHeight: row }}>
        {/* On the left, where the large one was: a button with a word leaves no room in the middle. */}
        <View pointerEvents="none" style={{ flex: 1, minWidth: 0, alignItems: "flex-start" }}>
          <SmallTitle key={`title ${puts}`} atOnce={atOnce} shown={titleShown} title={title} />
        </View>
        {action}
      </View>
    </View>
  );
}
