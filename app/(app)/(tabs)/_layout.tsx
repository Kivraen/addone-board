import { Ionicons } from "@expo/vector-icons";
import { NativeTabs } from "expo-router/unstable-native-tabs";

import { theme } from "@/constants/theme";
import { IosTabs } from "@/components/app/ios-dock";
import { useBoardChoice, useCommunityMe } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { useFriendsRequestNotifications } from "@/hooks/use-friends-request-notifications";
import { shouldAskToShow } from "@/lib/community/rules";
import { withAlpha } from "@/lib/color";

// Always visible: someone without a board still needs People and Profile. iOS and Android. Browsers use `_layout.web.tsx`.
export default function TabsLayout() {
  const { sharingState } = useFriends();
  const { newPendingRequestCount } = useFriendsRequestNotifications(sharingState.pendingRequests);
  const { me } = useCommunityMe();
  const { choice } = useBoardChoice(Boolean(me?.available));
  // The one-time question waits on People too.
  const peopleBadge = newPendingRequestCount + (shouldAskToShow(choice) ? 1 : 0);
  if (process.env.EXPO_OS === "ios") {
    return <IosTabs requests={peopleBadge} />;
  }
  const accentColor = theme.colors.accentSuccess;
  return (
    <NativeTabs
      backgroundColor={process.env.EXPO_OS === "android" ? theme.colors.bgCanvas : undefined}
      indicatorColor={process.env.EXPO_OS === "android" ? theme.colors.bgStrong : undefined}
      iconColor={{
        default: theme.colors.textSecondary,
        selected: accentColor,
      }}
      labelStyle={{
        default: { fontSize: 11, fontWeight: "500", color: theme.colors.textSecondary },
        selected: { fontSize: 11, fontWeight: "600", color: accentColor },
      }}
      minimizeBehavior="never"
      rippleColor={process.env.EXPO_OS === "android" ? withAlpha(theme.colors.textPrimary, 0.08) : undefined}
      tintColor={accentColor}
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon
          sf={{ default: "house", selected: "house.fill" }}
          src={<NativeTabs.Trigger.VectorIcon family={Ionicons} name="home" />}
        />
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="friends">
        <NativeTabs.Trigger.Icon
          sf={{ default: "person.2", selected: "person.2.fill" }}
          src={<NativeTabs.Trigger.VectorIcon family={Ionicons} name="people" />}
        />
        <NativeTabs.Trigger.Label>People</NativeTabs.Trigger.Label>
        {peopleBadge > 0 ? (
          <NativeTabs.Trigger.Badge>
            {peopleBadge > 9 ? "9+" : String(peopleBadge)}
          </NativeTabs.Trigger.Badge>
        ) : null}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="profile">
        <NativeTabs.Trigger.Icon
          sf={{ default: "person", selected: "person.fill" }}
          src={<NativeTabs.Trigger.VectorIcon family={Ionicons} name="person" />}
        />
        <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}
