import Ionicons from "@expo/vector-icons/Ionicons";
import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef } from "react";
import { Pressable, View, useWindowDimensions } from "react-native";

import { usesDock } from "@/lib/web-layout";
import { showsHomePageDots } from "@/lib/owned-boards";
import { HomePagerDots } from "./home-board-pager";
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

function Arrow({ direction, disabled, onPress }: { direction: "back" | "forward"; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={direction === "back" ? "Previous board" : "Next board"}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
        borderColor: "#FFFFFF1D",
        backgroundColor: pressed ? "#FFFFFF19" : hovered ? "#FFFFFF10" : "#FFFFFF0B",
        opacity: disabled ? 0.3 : 1,
      })}
    >
      <Ionicons name={direction === "back" ? "chevron-back" : "chevron-forward"} size={18} color="#E5E6E8" />
    </Pressable>
  );
}

/**
 * Web: the dots with previous / next buttons beside them, and the left and right arrow keys,
 * for a mouse or a keyboard. Trackpad swipes scroll the pager itself. With one board the row
 * stays hidden (the screen looks as it did); the arrow keys still reach "Add a board".
 */
export function HomePagerNav({ pages, index, onGo }: HomePagerNavProps) {
  const { width } = useWindowDimensions();
  const focused = useIsFocused();
  const latest = useRef({ index, onGo, pageCount: pages.length });
  latest.current = { index, onGo, pageCount: pages.length };

  useEffect(() => {
    if (!focused || typeof window === "undefined") {
      return;
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey || isTypingTarget(event.target)) {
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
    return <HomePagerDots pages={pages} index={index} onGo={onGo} />;
  }

  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        height: HOME_PAGER_NAV_HEIGHT,
        paddingTop: 12,
      }}
    >
      <Arrow direction="back" disabled={index <= 0} onPress={() => onGo(index - 1)} />
      <HomePagerDots pages={pages} index={index} onGo={onGo} />
      <Arrow direction="forward" disabled={index >= pages.length - 1} onPress={() => onGo(index + 1)} />
    </View>
  );
}
