import { Tabs } from "expo-router";
import { useWindowDimensions } from "react-native";

import { WebNav } from "@/components/app/web-nav";
import { theme } from "@/constants/theme";
import { useBoardChoice, useCommunityMe } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { shouldAskToShow } from "@/lib/community/rules";
import { isWideWebLayout } from "@/lib/web-layout";

// Browser tabs: a bar at the bottom on a phone, a rail at the side on a computer.
// They stay visible without a board, so an account that only follows friends can
// still reach People and Profile.
export default function TabsWebLayout() {
  const wide = isWideWebLayout(useWindowDimensions().width);
  const { sharingState } = useFriends();
  const { newPendingRequestCount } = useFriendsRequestNotifications(sharingState.pendingRequests);
  const { me } = useCommunityMe();
  const { choice } = useBoardChoice(Boolean(me?.available));
  // The one-time question waits on People too.
  const peopleBadge = newPendingRequestCount + (shouldAskToShow(choice) ? 1 : 0);

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: theme.colors.bgBase },
        tabBarPosition: wide ? "left" : "bottom",
      }}
      tabBar={(props) => <WebNav {...props} requests={peopleBadge} wide={wide} />}
    >
      <Tabs.Screen name="index" options={{ title: "Home" }} />
      <Tabs.Screen name="friends" options={{ title: "People" }} />
      <Tabs.Screen name="profile" options={{ title: "Profile" }} />
    </Tabs>
  );
}
