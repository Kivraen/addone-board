import { type ReactElement, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, { interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { Portal, PortalHost, PortalProvider } from "@gorhom/portal";
import type { BottomTabBarProps, BottomTabNavigationOptions } from "expo-router/js-tabs";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { LinearGradient } from "expo-linear-gradient";
import { Tabs, useIsFocused } from "expo-router";
import { ActivityIndicator, Easing, Image, Pressable, Text, View, type ViewStyle, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/ui/icon";
import { useSoft } from "@/components/ui/soft";
import { Swap } from "@/components/ui/swap";
import { theme } from "@/constants/theme";
import { useAccent } from "@/hooks/use-accent";
import { MOTION, timing } from "@/lib/motion";
import type { PrimaryActionState } from "@/components/ui/primary-action-button";

const glass = isLiquidGlassAvailable();
const BROWSER_GLASS =
  process.env.EXPO_OS === "web" ? ({ backdropFilter: "blur(24px) saturate(1.6)", WebkitBackdropFilter: "blur(24px) saturate(1.6)" } as ViewStyle) : null;
/** What scrolls under the bar shows in it. */
const seesThrough = glass || BROWSER_GLASS !== null;
const host = "addone-check-in";
const items = {
  index: ["Home", "home", "homeFill"],
  friends: ["People", "people", "peopleFill"],
  profile: ["Profile", "person", "personFill"],
} as const;

export const dockHeight = 56;
const dockCorner = 16;
const tabInset = 4;
// Glass draws its own edge.
const edge = glass ? 0 : 0.8;
/** The menu and the button beside it are the same glass, with the same height and corners. */
const barSurface: ViewStyle = {
  height: dockHeight,
  borderRadius: dockCorner,
  borderCurve: "continuous",
  backgroundColor: glass ? undefined : process.env.EXPO_OS === "web" ? "#25262999" : "#252629",
  ...BROWSER_GLASS,
  borderWidth: edge,
  borderColor: "#FFFFFF16",
};
/** How the light behind the chosen tab goes to the next one: quick, with a hint of give. */
const SLIDE = { damping: 26, mass: 0.7, stiffness: 340 };
export const dockInset = (bottom: number) => Math.max(12, bottom - 8);

/**
 * The light behind the chosen tab. It slides to the next one, and a finger that moves along the bar
 * takes it with it, as on Apple's own bar.
 */
function useTabLight({ count, go, index }: { count: number; go: (index: number) => void; index: number }) {
  const reduced = useReducedMotion();
  const [width, setWidth] = useState(0);
  const step = width / count;
  const x = useSharedValue(0);
  const lifted = useSharedValue(0);
  const startedAt = useSharedValue(0);
  /** The tab under the light while a finger moves it: its icon is lit already. */
  const [over, setOver] = useState<number | null>(null);
  const overAt = useSharedValue(-1);
  const placedAt = useRef(0);
  const choose = useRef(go);
  choose.current = go;
  // Only another tab makes it slide, not the bar appearing or changing its width.
  useLayoutEffect(() => {
    x.value = placedAt.current === step && !reduced ? withSpring(index * step, SLIDE) : index * step;
    placedAt.current = step;
  }, [index, reduced, step, x]);
  const light = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }, { scale: 1 + lifted.value * 0.05 }] }));
  const drag = useMemo(() => {
    const chosen = (to: number) => choose.current(to);
    const up = timing(MOTION.pressIn, reduced);
    const down = timing(MOTION.pressOut, reduced);
    return Gesture.Pan()
      // A browser opens the tab where the press began once the finger is lifted.
      .enabled(process.env.EXPO_OS !== "web")
      .activeOffsetX([-8, 8])
      .failOffsetY([-24, 24])
      .onStart(() => {
        startedAt.value = x.value;
        lifted.value = withTiming(1, up);
      })
      .onUpdate((event) => {
        x.value = Math.max(0, Math.min((count - 1) * step, startedAt.value + event.translationX));
        const at = step > 0 ? Math.round(x.value / step) : 0;
        if (at !== overAt.value) {
          overAt.value = at;
          scheduleOnRN(setOver, at);
        }
      })
      .onEnd((_event, finished) => {
        if (!finished) return;
        const to = step > 0 ? Math.round(x.value / step) : 0;
        x.value = withSpring(to * step, SLIDE);
        scheduleOnRN(chosen, to);
      })
      .onFinalize((_event, finished) => {
        lifted.value = withTiming(0, down);
        overAt.value = -1;
        scheduleOnRN(setOver, null);
        // Taken away by the system, it goes back to where it was.
        if (!finished) x.value = withSpring(index * step, SLIDE);
      });
  }, [count, index, lifted, overAt, reduced, startedAt, step, x]);
  return { drag, light, measure: setWidth, over, step };
}

export function Dock({ emitter, navigateToTab, requests, state }: BottomTabBarProps & { requests: number }) {
  const { width } = useWindowDimensions();
  // The iPhone Duo has its status bar at one side: the bar keeps to the middle of the page, not the screen.
  const { bottom, left, right } = useSafeAreaInsets();
  const primary = useAccent();
  const base = theme.colors.bgBase;
  const inset = Math.round(Math.min(width, 520) * 0.06);
  const shown = state.routes.filter((route) => route.name in items);
  const open = (route: (typeof shown)[number], selected: boolean) => {
    const e = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
    if (!selected && !e.defaultPrevented) navigateToTab(route.key);
  };
  const current = Math.max(0, shown.findIndex((route) => route.key === state.routes[state.index]?.key));
  const { drag, light, measure, over, step } = useTabLight({ count: shown.length, go: (to) => to !== current && open(shown[to], false), index: current });
  return (
    <View
      pointerEvents="box-none"
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: "center",
        paddingBottom: dockInset(bottom),
        paddingLeft: left,
        paddingRight: right,
      }}
    >
      <LinearGradient
        pointerEvents="none"
        // Glass needs something behind it to bend and reflect: there the page only gets darker.
        colors={seesThrough ? [base + "00", base + "73", base + "CC"] : [base + "00", base + "ED", base]}
        locations={[0, 0.48, 1]}
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, top: -22 }}
      />
      <View
        style={{
          width: "100%",
          maxWidth: 520,
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          paddingHorizontal: inset,
        }}
      >
        <GlassView
          colorScheme="dark"
          // It answers the finger with light, as Apple's own bars do.
          isInteractive
          role={process.env.EXPO_OS === "web" ? "tablist" : undefined}
          style={{
            ...barSurface,
            flex: 1,
            maxWidth: 292,
            padding: tabInset,
          }}
        >
          <GestureDetector gesture={drag}>
            <View onLayout={(event) => measure(event.nativeEvent.layout.width)} style={{ flex: 1, flexDirection: "row" }}>
              {step > 0 ? (
                <Animated.View pointerEvents="none" style={[{ position: "absolute", top: 0, bottom: 0, left: 0, width: step, borderRadius: dockCorner - tabInset, borderCurve: "continuous", backgroundColor: "#FFFFFF19" }, light]} />
              ) : null}
              {shown.map((route, index) => {
                const item = items[route.name as keyof typeof items];
                const selected = current === index;
                const lit = (over ?? current) === index;
                const color = lit ? primary : "#D7D8D9";
                const badge = route.name === "friends" && requests > 0;
                return (
                  <Pressable
                    key={route.key}
                    accessibilityRole="tab"
                    accessibilityState={{ selected }}
                    aria-selected={selected}
                    accessibilityLabel={badge ? `People, ${requests} new` : item[0]}
                    onPress={() => open(route, selected)}
                    onLongPress={() => emitter.emit({ type: "tabLongPress", target: route.key })}
                    style={({ pressed }) => ({
                      flex: 1,
                      alignItems: "center",
                      justifyContent: "center",
                      borderRadius: dockCorner - tabInset,
                      borderCurve: "continuous",
                      gap: 1,
                      backgroundColor: pressed && !selected && !glass ? "#FFFFFF10" : "transparent",
                    })}
                  >
                    <View style={{ height: 22, justifyContent: "center" }}>
                      <Icon color={color} name={item[lit ? 2 : 1]} size={20} />
                    </View>
                    <Text maxFontSizeMultiplier={1.25} style={{ fontSize: 11, fontWeight: "600", color }}>
                      {item[0]}
                    </Text>
                    {badge && (
                      <View
                        style={{
                          position: "absolute",
                          left: "62%",
                          top: 1,
                          minWidth: 17,
                          height: 17,
                          borderRadius: 9,
                          alignItems: "center",
                          backgroundColor: "#FF514A",
                        }}
                      >
                        <Text maxFontSizeMultiplier={1.15} style={{ fontSize: 11, fontWeight: "700", color: "white" }}>
                          {requests > 9 ? "9+" : requests}
                        </Text>
                      </View>
                    )}
                  </Pressable>
                );
              })}
            </View>
          </GestureDetector>
        </GlassView>
        <View>
          <PortalHost name={host} />
        </View>
      </View>
    </View>
  );
}

/**
 * iOS lays the tabs over each other in their order. So the one on the left just stays, and the one on the right
 * fades in over it or out again. Expo's own "fade" lets both go half transparent, and the screen goes dark. When a
 * tab is drawn for the first time Expo starts the move anew and puts the old one at its end: here that is harmless.
 */
function tabFade(reduced: boolean): BottomTabNavigationOptions {
  if (reduced) return { animation: "none" };
  return {
    animation: "fade",
    sceneStyleInterpolator: ({ current }) => ({
      sceneStyle: { opacity: current.progress.interpolate({ extrapolate: "clamp", inputRange: [0, 1], outputRange: [1, 0] }) },
    }),
    transitionSpec: { animation: "timing", config: { duration: MOTION.fade, easing: Easing.out(Easing.cubic) } },
  };
}

/** A page fading out lies on top of the new one for a moment: a tap must not land on it. */
function TouchOnlyInFront({ children }: { children: ReactElement }) {
  return (
    <View pointerEvents={useIsFocused() ? "auto" : "none"} style={{ flex: 1 }}>
      {children}
    </View>
  );
}

export function IosTabs({ requests }: { requests: number }) {
  const reduced = useReducedMotion();
  return (
    <PortalProvider shouldAddRootHost={false}>
      <Tabs
        backBehavior="initialRoute"
        screenLayout={({ children }) => <TouchOnlyInFront>{children}</TouchOnlyInFront>}
        screenOptions={{
          ...tabFade(reduced),
          freezeOnBlur: false,
          headerShown: false,
          sceneStyle: { backgroundColor: theme.colors.bgBase },
        }}
        tabBar={(props) => <Dock {...props} requests={requests} />}
      >
        <Tabs.Screen name="index" options={{ lazy: false }} />
        <Tabs.Screen name="friends" options={{ lazy: false }} />
        <Tabs.Screen name="profile" />
      </Tabs>
    </PortalProvider>
  );
}

// The action is owned by Home so it uses the same lock, device ID and pending state.
// Keeping its host mounted leaves the navigation history alone during a check-in.
type DockActionProps = {
  state: PrimaryActionState;
  /** Today is done: said also while it can't be undone. */
  doneToday: boolean;
  habit: string;
  /** It gives way, and the tabs move into the middle. */
  isAway: boolean;
  locked: boolean;
  onPress: () => void;
};

export function DockAction(props: DockActionProps) {
  return (
    <Portal hostName={host}>
      <DockButton {...props} />
    </Portal>
  );
}

// Keep animation ownership inside the mounted host, including during Fast Refresh.
function DockButton({ state, doneToday, habit, isAway, locked, onPress }: DockActionProps) {
  const { width } = useWindowDimensions();
  const space = width < 380 ? 9 : 13;
  const wide = width < 380 ? 106 : 122;
  const here = useSoft(isAway ? 0 : 1);
  const place = useAnimatedStyle(() => ({ width: (space + wide) * here.value }));
  // Glass can't be faded by what holds it: it goes by itself, and only what lies on it fades.
  // Coming back, that waits until the glass is there.
  const shown = useAnimatedStyle(() => ({ opacity: interpolate(here.value, [glass ? 0.35 : 0, 1], [0, 1], "clamp") }));
  const accent = useAccent();
  const done = state === "done";
  const busy = state === "applying";
  const waits = locked || busy || state === "disabled";
  // On its way out it can't be pressed, but it leaves with the face it had.
  const disabled = isAway || waits;
  const color = waits ? "#C0C2C4" : done ? accent : "#141516";
  const reduced = useReducedMotion();
  const depth = useSharedValue(0);
  const ready = !done && !waits;
  const lit = useSharedValue(ready ? 1 : 0);
  const push = useAnimatedStyle(() => ({
    transform: [{ translateY: depth.value * 1 }, { scale: 1 - depth.value * 0.024 }],
  }));
  const face = useAnimatedStyle(() => ({ opacity: lit.value }));
  // Saved, the white face goes softly and leaves the glass, as it was pressed.
  useEffect(() => {
    lit.value = withTiming(ready ? 1 : 0, timing(MOTION.fade, reduced));
  }, [lit, ready, reduced]);
  // The glass is there before the white face goes, and stays until that covers it again: the place is never empty.
  const [isCovered, setCovered] = useState(ready);
  useEffect(() => {
    if (!ready) return setCovered(false);
    const covered = setTimeout(() => setCovered(true), MOTION.fade + 80);
    return () => clearTimeout(covered);
  }, [ready]);
  const hasGlass = !isAway && !(ready && isCovered);
  const title = busy ? "Saving" : done ? "Undo" : state === "disabled" && doneToday ? "Done" : "Check in";
  return (
    <Animated.View accessibilityElementsHidden={isAway} aria-hidden={isAway || undefined} importantForAccessibility={isAway ? "no-hide-descendants" : "auto"} pointerEvents={isAway ? "none" : "auto"} style={place}>
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={busy ? "Waiting for the board" : done ? "Undo check-in" : title === "Done" ? "Checked in" : "Check in"}
      accessibilityHint={"Your habit, " + habit}
      accessibilityState={{ busy, disabled }}
      onPressIn={() => {
        depth.value = withTiming(1, timing(MOTION.pressIn, reduced));
      }}
      onPressOut={() => {
        depth.value = withTiming(0, timing(MOTION.pressOut, reduced));
      }}
      style={{ height: dockHeight, justifyContent: "center", marginLeft: space, width: wide }}
    >
      <Animated.View style={[{ width: wide }, glass ? null : shown, glass ? null : push]}>
        <GlassView
          colorScheme="dark"
          // Under the white face there is no glass, or its edge would shine around it.
          // Only leaving is soft. Coming back it is there at once, since fading in it would come after its label.
          glassEffectStyle={{ style: hasGlass ? "regular" : "none", animate: isAway && !reduced, animationDuration: MOTION.reshape / 1000 }}
          isInteractive
          style={barSurface}
        >
          <Animated.View style={[{ flex: 1, justifyContent: "center" }, glass ? shown : null, glass ? push : null]}>
            <Animated.View
              style={[
                {
                  // Over the edge of the bar's surface where that is drawn, so that no dark line stays around it.
                  position: "absolute",
                  top: -edge,
                  bottom: -edge,
                  left: -edge,
                  right: -edge,
                  borderRadius: dockCorner,
                  borderCurve: "continuous",
                  borderWidth: 1,
                  borderColor: "#F3F3F0",
                  backgroundColor: theme.colors.control,
                },
                // Without motion it changes in the same frame as the label on it.
                reduced ? { opacity: ready ? 1 : 0 } : face,
              ]}
            />
            <Swap id={`${title} ${color}`} style={{ alignSelf: "stretch" }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 7 }}>
                {busy ? (
                  <ActivityIndicator color={color} />
                ) : done ? (
                  <Icon color={color} name="undo" size={16} />
                ) : (
                  <Image
                    source={require("../../assets/branding/logos/ao_black_chmrk.png")}
                    resizeMode="contain"
                    style={{ height: 15, width: 17, tintColor: color }}
                  />
                )}
                <Text
                  maxFontSizeMultiplier={1.12}
                  style={{ color, fontSize: width < 380 ? 15 : 16, fontWeight: "600", letterSpacing: -0.45 }}
                >
                  {title}
                </Text>
              </View>
            </Swap>
          </Animated.View>
        </GlassView>
      </Animated.View>
    </Pressable>
    </Animated.View>
  );
}
