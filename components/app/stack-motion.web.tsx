import { type PropsWithChildren, useEffect, useRef } from "react";
import { View, type ViewInstance } from "react-native";

import { theme } from "@/constants/theme";
import { returnFocus } from "@/lib/web-focus.web";
import { isWideWebLayout } from "@/lib/web-layout";

// In a browser the stack swaps screens from one frame to the next. This wraps a stack
// and moves its screens the way the iPhone does: a new one slides in over the old one
// and slides away again on the way back. On a computer they fade.
//
// It watches the screens in the page rather than the navigation, because a change is
// reported after React is done and before the browser paints, and because a screen that
// was closed can then be put back for as long as it takes to leave.

const PHONE_MS = 360;
const FADE_MS = 200;
const PHONE_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const FADE_EASE = "cubic-bezier(0.2, 0, 0, 1)";
/** Safari already moved the page itself when someone swipes back from the edge. */
const SWIPE_WINDOW_MS = 120;

let lastBrowserMove = -Infinity;
if (typeof window !== "undefined") {
  window.addEventListener(
    "popstate",
    () => {
      lastBrowserMove = performance.now();
    },
    { capture: true },
  );
}

const isShown = (screen: HTMLElement) => screen.style.display !== "none";

/** The element that holds one child per screen, inside the stack's own wrappers. Missing until the first screen is there. */
function findScreens(root: HTMLElement) {
  const container = root.lastElementChild as HTMLElement | null;
  const first = container?.firstElementChild as HTMLElement | null | undefined;
  return container && first?.style.display ? container : null;
}

function watch(container: HTMLElement) {
  let shown = Array.from(container.children).find((child) => isShown(child as HTMLElement)) as HTMLElement | undefined;
  let stop: (() => void) | null = null;
  // Back on a page, the keyboard goes on from where it was there.
  const focused = new WeakMap<Element, Element>();
  const onFocus = ({ target }: FocusEvent) => {
    const screen = Array.from(container.children).find((child) => child.contains(target as Node));
    if (screen) focused.set(screen, target as Element);
  };
  container.addEventListener("focusin", onFocus);

  const observer = new MutationObserver((records) => {
    const next = Array.from(container.children)
      .reverse()
      .find((child) => !ghosts.has(child) && isShown(child as HTMLElement)) as HTMLElement | undefined;
    const previous = shown;
    if (!next || next === previous) return;
    shown = next;
    stop?.();
    requestAnimationFrame(() => {
      if (shown === next) returnFocus(focused.get(next));
    });
    const touch = window.matchMedia("(pointer: coarse)").matches;
    const swiped = touch && performance.now() - lastBrowserMove < SWIPE_WINDOW_MS;
    if (!previous || swiped || document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const closed = !previous.isConnected;
    const isNew = records.some((record) => Array.from(record.addedNodes).includes(next));
    stop = move({
      closed,
      container,
      kind: isWideWebLayout(window.innerWidth) || (closed && isNew) ? "fade" : closed ? "back" : "forward",
      next,
      previous,
    });
  });
  const ghosts = new WeakSet<Element>();
  observer.observe(container, { attributeFilter: ["style"], attributes: true, childList: true, subtree: false });
  for (const child of Array.from(container.children)) observer.observe(child, { attributeFilter: ["style"], attributes: true });
  // A screen that is added later is watched from then on.
  const added = new MutationObserver((records) => {
    for (const record of records)
      for (const node of Array.from(record.addedNodes))
        if (node instanceof HTMLElement && !ghosts.has(node)) observer.observe(node, { attributeFilter: ["style"], attributes: true });
  });
  added.observe(container, { childList: true });

  function move({
    closed,
    container: host,
    kind,
    next,
    previous,
  }: {
    closed: boolean;
    container: HTMLElement;
    kind: "back" | "fade" | "forward";
    next: HTMLElement;
    previous: HTMLElement;
  }) {
    // The old screen stays in the page until the move is over: a closed one is put back, a covered one is shown again.
    let old = previous;
    const wasInert = previous.inert;
    if (closed) {
      old = document.createElement("div");
      Object.assign(old.style, { bottom: "0", left: "0", overflow: "hidden", position: "absolute", right: "0", top: "0" });
      ghosts.add(old);
      old.append(previous);
      host.append(old);
    } else {
      previous.style.setProperty("display", "flex", "important");
      previous.style.zIndex = "0";
    }
    old.inert = true;
    old.setAttribute("aria-hidden", "true");
    const overflow = host.style.overflow;
    host.style.overflow = "hidden";
    const nextZ = next.style.zIndex;
    const onTop = kind === "back" || (kind === "fade" && closed) ? old : next;
    old.style.zIndex = onTop === old ? "2" : "0";
    next.style.zIndex = "1";

    const timing = { duration: kind === "fade" ? FADE_MS : PHONE_MS, easing: kind === "fade" ? FADE_EASE : PHONE_EASE, fill: "both" as const };
    const under = [
      { opacity: 0.5, transform: "translate3d(-28%,0,0)" },
      { opacity: 1, transform: "none" },
    ];
    const over = [{ transform: "translate3d(100%,0,0)" }, { transform: "none" }];
    const animations =
      kind === "forward"
        ? [next.animate(over, timing), old.animate([...under].reverse(), timing)]
        : kind === "back"
          ? [old.animate([...over].reverse(), timing), next.animate(under, timing)]
          : [onTop.animate(onTop === old ? [{ opacity: 1 }, { opacity: 0 }] : [{ opacity: 0 }, { opacity: 1 }], timing)];

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const animation of animations) animation.cancel();
      host.style.overflow = overflow;
      next.style.zIndex = nextZ;
      if (closed) {
        old.remove();
      } else {
        // Someone who went back during the move is on it again: then nothing may hold it.
        previous.inert = shown !== previous && wasInert;
        previous.removeAttribute("aria-hidden");
        previous.style.zIndex = "";
        // It may be on screen again already, when someone went back during the move.
        previous.style.removeProperty("display");
        previous.style.display = shown === previous ? "flex" : "none";
      }
      if (stop === finish) stop = null;
    };
    animations[0].onfinish = finish;
    const timer = setTimeout(finish, timing.duration + 150);
    return finish;
  }

  return () => {
    stop?.();
    container.removeEventListener("focusin", onFocus);
    observer.disconnect();
    added.disconnect();
  };
}

export function StackMotion({ children }: PropsWithChildren) {
  const root = useRef<ViewInstance>(null);
  useEffect(() => {
    let stop: (() => void) | undefined;
    let frame = 0;
    const start = () => {
      const container = root.current ? findScreens(root.current as unknown as HTMLElement) : null;
      if (container) stop = watch(container);
      else frame = requestAnimationFrame(start);
    };
    start();
    return () => {
      cancelAnimationFrame(frame);
      stop?.();
    };
  }, []);
  return (
    <View ref={root} style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
      {children}
    </View>
  );
}
