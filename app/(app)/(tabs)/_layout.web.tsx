import { PortalProvider } from "@gorhom/portal";
import { Tabs } from "expo-router";
import type { ComponentProps } from "react";
import { useWindowDimensions, View } from "react-native";

import { Dock } from "@/components/app/ios-dock";
import { theme } from "@/constants/theme";
import { usePeopleAhead } from "@/hooks/use-people-ahead";
import { usePeopleBadge } from "@/hooks/use-people-badge";
import { useTyping } from "@/hooks/use-typing.web";
import { useSocialProfile } from "@/hooks/use-social-profile";
import { isWideWebLayout } from "@/lib/web-layout";

// Safari would lift the bar above its keyboard. On an iPhone the keyboard covers it.
function PhoneDock(props: ComponentProps<typeof Dock>) {
  const typing = useTyping();
  return (
    <View style={{ display: typing ? "none" : "contents" }}>
      <Dock {...props} />
    </View>
  );
}

// Browser tabs: the iPhone's floating bar on a phone, the side navigation around the pages on a computer (web-frame).
// They stay visible without a board, so an account that only follows friends can
// still reach People and Profile.
export default function TabsWebLayout() {
  const wide = isWideWebLayout(useWindowDimensions().width);
  // Loaded ahead, so Profile opens with a name on it and People complete.
  useSocialProfile();
  usePeopleAhead();
  const peopleBadge = usePeopleBadge();

  return (
    <PortalProvider shouldAddRootHost={false}>
      <Tabs
        screenOptions={{
          headerShown: false,
          sceneStyle: { backgroundColor: theme.colors.bgBase },
        }}
        tabBar={(props) => (wide ? null : <PhoneDock {...props} requests={peopleBadge} />)}
      >
        <Tabs.Screen name="index" options={{ title: "Home" }} />
        <Tabs.Screen name="friends" options={{ title: "People" }} />
        <Tabs.Screen name="profile" options={{ title: "Profile" }} />
      </Tabs>
    </PortalProvider>
  );
}
