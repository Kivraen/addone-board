import { type Href, useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { type ReactNode, useEffect, useRef } from "react";
import { Pressable, Text, View, useWindowDimensions } from "react-native";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useBoardToday } from "@/hooks/use-board-today";
import { HOLDS_A_NAME } from "@/lib/measure";
import { boardLabels, showsHomePageDots } from "@/lib/owned-boards";
import { usesDock } from "@/lib/web-layout";
import type { AddOneDevice } from "@/types/addone";
import { HomePagerDots, TodayLight } from "./home-board-pager";
import type { HomePagerNavProps } from "./home-pager-nav";

export type { HomePagerNavProps } from "./home-pager-nav";

/** Height the nav takes in the page flow when it is shown. */
export const HOME_PAGER_NAV_HEIGHT = 52;

function isTypingTarget(target: EventTarget | null) {
  const element = target as HTMLElement | null;
  if (!element || typeof element.tagName !== "string") {
    return false;
  }

  return element.isContentEditable || ["INPUT", "SELECT", "TEXTAREA"].includes(element.tagName);
}

/** A dialog, a sheet or a menu lies over Home: the keys belong to it. */
function isCovered() {
  return document.querySelector('[aria-modal="true"]') !== null;
}

function Tab({ children, label, onPress, selected = false }: { children: ReactNode; label: string; onPress: () => void; selected?: boolean }) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      aria-current={selected ? "page" : undefined}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        flexShrink: 1,
        gap: 10,
        minWidth: 40,
        height: 40,
        paddingHorizontal: 14,
        borderRadius: 20,
        borderWidth: 1,
        borderColor: selected ? "#FFFFFF2E" : "transparent",
        backgroundColor: selected ? "#FFFFFF14" : pressed ? "#FFFFFF19" : hovered ? "#FFFFFF0D" : "transparent",
      })}
    >
      {children}
    </Pressable>
  );
}

function BoardTab({ device, label, onPress, selected }: { device: AddOneDevice; label: string; onPress: () => void; selected: boolean }) {
  const { done } = useBoardToday(device);
  return (
    <Tab label={`${label}, ${done ? "checked in today" : "not yet today"}`} onPress={onPress} selected={selected}>
      <TodayLight device={device} size={11} />
      <Text {...HOLDS_A_NAME} numberOfLines={1} style={{ flexShrink: 1, maxWidth: 210, color: selected ? theme.colors.textPrimary : theme.colors.textSecondary, fontSize: 15, lineHeight: 20, fontWeight: "500", letterSpacing: -0.2 }}>
        {label}
      </Text>
    </Tab>
  );
}

/**
 * Web: every board by name, and the left and right arrow keys, for a mouse or a keyboard.
 * Trackpad swipes scroll the pager itself. With one board the row stays hidden (the screen
 * looks as it did); the arrow keys still reach "Add a board".
 */
export function HomePagerNav({ devices, pages, index, onGo }: HomePagerNavProps) {
  const router = useRouter();
  const { width } = useWindowDimensions();
  const focused = useIsFocused();
  const latest = useRef({ index, onGo, pageCount: pages.length });
  latest.current = { index, onGo, pageCount: pages.length };

  useEffect(() => {
    if (!focused || typeof window === "undefined") {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || isTypingTarget(event.target) || isCovered()) {
        return;
      }

      const { index: current, onGo: go, pageCount } = latest.current;
      const next = event.key === "ArrowRight" ? current + 1 : event.key === "ArrowLeft" ? current - 1 : current;
      if (next !== current && next >= 0 && next < pageCount) {
        event.preventDefault();
        go(next);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [focused]);

  if (!showsHomePageDots(pages)) {
    return null;
  }

  // A finger swipes, so a phone gets the dots alone, as in the iPhone app.
  if (usesDock(width)) {
    return <HomePagerDots devices={devices} pages={pages} index={index} onGo={onGo} />;
  }

  const labels = boardLabels(devices);
  return (
    <View
      aria-label="Your boards"
      role="navigation"
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        height: HOME_PAGER_NAV_HEIGHT,
        paddingTop: 12,
        paddingHorizontal: 32,
      }}
    >
      {pages.map((page, pageIndex) => {
        if (page.kind === "add") {
          return (
            <Tab key={page.key} label={page.finishes ? "Finish your setup" : "Add a board"} onPress={() => onGo(pageIndex)} selected={pageIndex === index}>
              <Icon color={theme.colors.textSecondary} name="add" size={16} />
            </Tab>
          );
        }
        const device = devices.find((candidate) => candidate.id === page.deviceId);
        return device ? <BoardTab device={device} key={page.key} label={labels[device.id]} onPress={() => onGo(pageIndex)} selected={pageIndex === index} /> : null;
      })}
      <Tab label="All your boards" onPress={() => router.push("/boards" as Href)}>
        <Icon color={theme.colors.textSecondary} name="sort" size={16} />
      </Tab>
    </View>
  );
}
