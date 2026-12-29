import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef } from "react";

import type { HomeArrowKeysProps } from "./home-arrow-keys";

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

/** The left and right arrow keys go from board to board. Trackpad swipes scroll the pager itself. */
export function HomeArrowKeys(props: HomeArrowKeysProps) {
  const focused = useIsFocused();
  const latest = useRef(props);
  latest.current = props;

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

  return null;
}
