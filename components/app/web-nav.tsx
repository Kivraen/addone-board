import { Ionicons } from "@expo/vector-icons";
import type { BottomTabBarProps } from "@react-navigation/bottom-tabs";
import { Pressable, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AddOneLogoWordmark } from "@/components/branding/addone-logo";
import { theme } from "@/constants/theme";
import { SIDE_RAIL_WIDTH } from "@/lib/web-layout";

const ITEMS = {
  index: { icon: "home-outline", label: "Home", selectedIcon: "home" },
  friends: { icon: "people-outline", label: "People", selectedIcon: "people" },
  profile: { icon: "person-outline", label: "Profile", selectedIcon: "person" },
} as const;

/** The web app's navigation. Used by `app/(app)/(tabs)/_layout.web.tsx` only. */
export function WebNav({ navigation, requests, state, wide }: BottomTabBarProps & { requests: number; wide: boolean }) {
  const { bottom } = useSafeAreaInsets();

  return (
    <View
      accessibilityRole="tablist"
      style={
        wide
          ? {
              width: SIDE_RAIL_WIDTH,
              borderRightWidth: 1,
              borderColor: theme.colors.strokeSubtle,
              backgroundColor: theme.colors.bgBase,
              paddingHorizontal: 14,
              paddingTop: 28,
              gap: 4,
            }
          : {
              flexDirection: "row",
              borderTopWidth: 1,
              borderColor: theme.colors.strokeSubtle,
              backgroundColor: theme.colors.bgSurface,
              paddingBottom: bottom,
            }
      }
    >
      {wide ? (
        <View style={{ paddingHorizontal: 12, paddingBottom: 26 }}>
          <AddOneLogoWordmark color={theme.colors.textPrimary} width={118} />
        </View>
      ) : null}
      {state.routes.map((route, index) => {
        const item = ITEMS[route.name as keyof typeof ITEMS];
        if (!item) return null;
        const selected = state.index === index;
        const badge = route.name === "friends" ? requests : 0;
        const color = selected ? theme.colors.accentSuccess : theme.colors.textSecondary;
        return (
          <Pressable
            key={route.key}
            accessibilityLabel={badge > 0 ? `${item.label}, ${badge} new` : item.label}
            accessibilityRole="tab"
            accessibilityState={{ selected }}
            aria-selected={selected}
            onPress={() => {
              const event = navigation.emit({ canPreventDefault: true, target: route.key, type: "tabPress" });
              if (!selected && !event.defaultPrevented) navigation.navigate(route.name, route.params);
            }}
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
              flexDirection: wide ? "row" : "column",
              alignItems: "center",
              justifyContent: wide ? "flex-start" : "center",
              gap: wide ? 12 : 3,
              flex: wide ? undefined : 1,
              minHeight: wide ? 44 : 58,
              paddingHorizontal: wide ? 12 : 0,
              borderRadius: wide ? 12 : 0,
              backgroundColor: wide && (selected || hovered) ? theme.colors.bgElevated : "transparent",
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <View>
              <Ionicons color={color} name={selected ? item.selectedIcon : item.icon} size={wide ? 20 : 22} />
              {badge > 0 && !wide ? <Badge count={badge} floating /> : null}
            </View>
            <Text style={{ color, fontSize: wide ? 15 : 11, fontWeight: selected ? "600" : "500" }}>{item.label}</Text>
            {badge > 0 && wide ? <Badge count={badge} /> : null}
          </Pressable>
        );
      })}
    </View>
  );
}

function Badge({ count, floating = false }: { count: number; floating?: boolean }) {
  return (
    <View
      style={{
        ...(floating ? { position: "absolute", top: -5, left: 14 } : { marginLeft: "auto" }),
        minWidth: 18,
        height: 18,
        borderRadius: 9,
        paddingHorizontal: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: theme.colors.accentSuccess,
      }}
    >
      <Text style={{ color: theme.colors.textInverse, fontSize: 11, fontWeight: "700" }}>{count > 9 ? "9+" : count}</Text>
    </View>
  );
}
