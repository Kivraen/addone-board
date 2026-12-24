import { usePathname } from "expo-router";
import type { PropsWithChildren } from "react";
import { useWindowDimensions, View } from "react-native";

import { WebNav } from "@/components/app/web-nav";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { hasSideNav, isWideWebLayout } from "@/lib/web-layout";

/** The side navigation stays in place while the pages beside it change. */
export function WebFrame({ children }: PropsWithChildren) {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { legalAcceptanceStatus, mode, status } = useAuth();
  const pathname = usePathname();
  const signedIn = mode !== "cloud" || (status === "signedIn" && legalAcceptanceStatus !== "checking" && legalAcceptanceStatus !== "required");
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: theme.colors.bgBase }}>
      {wide && signedIn && hasSideNav(pathname) ? <WebNav key="nav" pathname={pathname} /> : null}
      <View key="page" role="main" style={{ flex: 1, minWidth: 0 }}>
        {children}
      </View>
    </View>
  );
}
