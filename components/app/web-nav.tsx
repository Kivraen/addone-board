import { type Href, useRouter } from "expo-router";
import { Pressable, Text, View } from "react-native";

import { AddOneLogoWordmark } from "@/components/branding/addone-logo";
import { Icon } from "@/components/ui/icon";
import { theme } from "@/constants/theme";
import { useAccent } from "@/hooks/use-accent";
import { usePeopleBadge } from "@/hooks/use-people-badge";
import { SIDE_RAIL_WIDTH, sideNavTab } from "@/lib/web-layout";

const ITEMS = [
  { href: "/", icon: "home", label: "Home", selectedIcon: "homeFill" },
  { href: "/friends", icon: "people", label: "People", selectedIcon: "peopleFill" },
  { href: "/profile", icon: "person", label: "Profile", selectedIcon: "personFill" },
] as const;

/** Side navigation of the web app on a computer. A phone gets the iPhone's bar. */
export function WebNav({ pathname }: { pathname: string }) {
  const router = useRouter();
  const requests = usePeopleBadge();
  const accent = useAccent();
  const current = sideNavTab(pathname);
  return (
    <View
      accessibilityLabel="AddOne"
      role="navigation"
      style={{ width: SIDE_RAIL_WIDTH, borderRightWidth: 1, borderColor: theme.colors.strokeSubtle, backgroundColor: theme.colors.bgBase, paddingHorizontal: 14, paddingTop: 28, gap: 4 }}
    >
      <View style={{ paddingHorizontal: 12, paddingBottom: 26 }}>
        <AddOneLogoWordmark color={theme.colors.textPrimary} width={118} />
      </View>
      {ITEMS.map((item) => {
        const selected = current === item.href;
        const badge = item.href === "/friends" ? requests : 0;
        const color = selected ? accent : theme.colors.textSecondary;
        return (
          <Pressable
            key={item.href}
            accessibilityLabel={badge > 0 ? `${item.label}, ${badge} new` : item.label}
            accessibilityRole="link"
            aria-current={selected ? "page" : undefined}
            onPress={() => {
              if (pathname === item.href) return;
              // From one tab to another there is nothing to close, and dismissTo would do nothing.
              if (ITEMS.some((tab) => tab.href === pathname)) router.navigate(item.href as Href);
              else router.dismissTo(item.href as Href);
            }}
            style={({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 12,
              minHeight: 44,
              paddingHorizontal: 12,
              borderRadius: 12,
              backgroundColor: selected || hovered ? theme.colors.bgElevated : "transparent",
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Icon color={color} name={selected ? item.selectedIcon : item.icon} size={19} />
            <Text style={{ color, fontSize: 15, fontWeight: selected ? "600" : "500" }}>{item.label}</Text>
            {badge > 0 ? (
              <View style={{ marginLeft: "auto", minWidth: 18, height: 18, borderRadius: 9, paddingHorizontal: 5, alignItems: "center", justifyContent: "center", backgroundColor: "#FF514A" }}>
                <Text style={{ color: "white", fontSize: 11, fontWeight: "700" }}>{badge > 9 ? "9+" : badge}</Text>
              </View>
            ) : null}
          </Pressable>
        );
      })}
    </View>
  );
}
