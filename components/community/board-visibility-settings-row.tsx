import { useRouter, type Href } from "expo-router";
import { View } from "react-native";

import { SettingsListSurface, SettingsRow, SettingsSectionTitle } from "@/components/settings/device-settings-scaffold";
import { useBoardVisibility, useCommunityMe } from "@/hooks/use-community";
import { visibilityRowDetail } from "@/lib/community/rules";

/** The board settings entry for "who sees this board" (C4). Hidden when the backend has no community. */
export function BoardVisibilitySettingsSection({ deviceId }: { deviceId: string }) {
  const router = useRouter();
  const { me } = useCommunityMe();
  const { byDeviceId, isLoading, problem } = useBoardVisibility(me?.available ? [deviceId] : []);
  if (!me?.available) return null;
  const detail = visibilityRowDetail({
    isLoading,
    failed: Boolean(problem),
    visibility: byDeviceId[deviceId]?.visibility ?? (problem ? null : "private"),
  });
  return (
    <View style={{ gap: 12 }}>
      <SettingsSectionTitle>People</SettingsSectionTitle>
      <SettingsListSurface>
        <SettingsRow
          detail={detail}
          onPress={() => router.push(`/devices/${deviceId}/settings/visibility` as Href)}
          title="Who sees this board"
        />
      </SettingsListSurface>
    </View>
  );
}
