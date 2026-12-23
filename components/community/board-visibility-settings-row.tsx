import { useRouter, type Href } from "expo-router";

import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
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
    <SettingsGroup>
      <SettingsRow onPress={() => router.push(`/devices/${deviceId}/settings/visibility` as Href)} title="Who sees this board" value={detail} />
    </SettingsGroup>
  );
}
