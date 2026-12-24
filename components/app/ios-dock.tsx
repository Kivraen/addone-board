import Animated, { useAnimatedStyle, useSharedValue, withTiming } from "react-native-reanimated";
import { Portal, PortalHost, PortalProvider } from "@gorhom/portal";
import type { BottomTabBarProps } from "expo-router/js-tabs";
import { GlassView, isLiquidGlassAvailable } from "expo-glass-effect";
import { LinearGradient } from "expo-linear-gradient";
import { Tabs } from "expo-router";
import { ActivityIndicator, Image, Pressable, Text, View, type ViewStyle, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useAccent } from "@/hooks/use-accent";
import type { PrimaryActionState } from "@/components/ui/primary-action-button";

const glass = isLiquidGlassAvailable();
const BROWSER_GLASS =
  process.env.EXPO_OS === "web" ? ({ backdropFilter: "blur(24px) saturate(1.6)", WebkitBackdropFilter: "blur(24px) saturate(1.6)" } as ViewStyle) : null;
const host = "addone-check-in";
const items = {
  index: ["Home", "home", "homeFill"],
  friends: ["People", "people", "peopleFill"],
  profile: ["Profile", "person", "personFill"],
} as const;

export const dockHeight = 56;
const dockCorner = 16;
const tabInset = 4;
export const dockInset = (bottom: number) => Math.max(12, bottom - 8);

export function Dock({ emitter, navigateToTab, requests, state }: BottomTabBarProps & { requests: number }) {
  const { width } = useWindowDimensions();
  // The iPhone Duo has its status bar at one side: the bar keeps to the middle of the page, not the screen.
  const { bottom, left, right } = useSafeAreaInsets();
  const primary = useAccent();
  const base = theme.colors.bgBase;
  const inset = Math.round(Math.min(width, 520) * 0.06);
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
      <PortalHost name="check-in-feedback" />
      <LinearGradient
        pointerEvents="none"
        colors={[base + "00", base + "ED", base]}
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
          role={process.env.EXPO_OS === "web" ? "tablist" : undefined}
          style={{
            flex: 1,
            maxWidth: 292,
            height: dockHeight,
            borderRadius: dockCorner,
            borderCurve: "continuous",
            backgroundColor: glass ? undefined : process.env.EXPO_OS === "web" ? "#25262999" : "#252629",
            ...BROWSER_GLASS,
            borderWidth: 0.8,
            borderColor: "#FFFFFF16",
            padding: tabInset,
            flexDirection: "row",
          }}
        >
          {state.routes.map((route, index) => {
            const item = items[route.name as keyof typeof items];
            if (!item) return null;
            const selected = state.index === index;
            const color = selected ? primary : "#D7D8D9";
            const badge = route.name === "friends" && requests > 0;
            return (
              <Pressable
                key={route.key}
                accessibilityRole="tab"
                accessibilityState={{ selected }}
                aria-selected={selected}
                accessibilityLabel={badge ? `People, ${requests} new` : item[0]}
                onPress={() => {
                  const e = emitter.emit({ type: "tabPress", target: route.key, canPreventDefault: true });
                  if (!selected && !e.defaultPrevented) navigateToTab(route.key);
                }}
                onLongPress={() => emitter.emit({ type: "tabLongPress", target: route.key })}
                style={({ pressed }) => ({
                  flex: 1,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: dockCorner - tabInset,
                  borderCurve: "continuous",
                  gap: 1,
                  backgroundColor: selected ? "#FFFFFF19" : pressed ? "#FFFFFF10" : "transparent",
                })}
              >
                <View style={{ height: 22, justifyContent: "center" }}>
                  <Icon color={color} name={item[selected ? 2 : 1]} size={20} />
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
                    <Text style={{ fontSize: 11, fontWeight: "700", color: "white" }}>
                      {requests > 9 ? "9+" : requests}
                    </Text>
                  </View>
                )}
              </Pressable>
            );
          })}
        </GlassView>
        <View>
          <PortalHost name={host} />
        </View>
      </View>
    </View>
  );
}

export function IosTabs({ requests }: { requests: number }) {
  return (
    <PortalProvider shouldAddRootHost={false}>
      <Tabs
        backBehavior="initialRoute"
        screenOptions={{
          // At once, as Apple's own tab bars do: the "fade" here first drops the old page and goes dark for a moment.
          animation: "none",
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
function DockButton({ state, doneToday, habit, locked, onPress }: DockActionProps) {
  const { width } = useWindowDimensions();
  const accent = useAccent();
  const done = state === "done";
  const busy = state === "applying";
  const disabled = locked || busy || state === "disabled";
  const color = disabled ? "#C0C2C4" : done ? accent : "#141516";
  const depth = useSharedValue(0);
  const push = useAnimatedStyle(() => ({
    transform: [{ translateY: depth.value * 1 }, { scale: 1 - depth.value * 0.024 }],
  }));
  const ready = !done && !disabled;
  const title = busy ? "Saving" : done ? "Undo" : state === "disabled" && doneToday ? "Done" : "Check in";
  return (
    <Pressable
      disabled={disabled}
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={busy ? "Waiting for the board" : done ? "Undo check-in" : title === "Done" ? "Checked in" : "Check in"}
      accessibilityHint={"Your habit, " + habit}
      accessibilityState={{ busy, disabled }}
      onPressIn={() => {
        depth.value = withTiming(1, { duration: 85 });
      }}
      onPressOut={() => {
        depth.value = withTiming(0, { duration: 135 });
      }}
      style={{ height: dockHeight, justifyContent: "center", marginLeft: width < 380 ? 9 : 13 }}
    >
      <Animated.View
        style={[
          {
            width: width < 380 ? 106 : 122,
            // Compensate for the light face against the recessed menu.
            height: dockHeight - 4,
            borderRadius: dockCorner - 2,
            borderCurve: "continuous",
            alignItems: "center",
            justifyContent: "center",
            flexDirection: "row",
            gap: 7,
            backgroundColor: ready ? theme.colors.control : "#202224",
            borderWidth: 1,
            borderColor: ready ? "#F3F3F0" : "#37393B",
          },
          push,
        ]}
      >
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
      </Animated.View>
    </Pressable>
  );
}

export function DockFeedback({ message }: { message: string }) {
  return (
    <Portal hostName="check-in-feedback">
      <View
        pointerEvents="none"
        style={{
          position: "absolute",
          bottom: "100%",
          marginBottom: 14,
          alignSelf: "center",
          maxWidth: "88%",
          zIndex: 1,
          backgroundColor: theme.colors.bgElevated,
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.borderStrong,
          paddingHorizontal: 16,
          paddingVertical: 12,
        }}
      >
        <Text
          style={{ fontSize: 15, fontWeight: "500", color: theme.colors.textPrimary }}
        >
          {message}
        </Text>
      </View>
    </Portal>
  );
}
