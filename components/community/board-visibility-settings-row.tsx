import { useRouter, type Href } from "expo-router";

import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { useBoardVisibility, useCommunityMe } from "@/hooks/use-community";
import { visibilityRowDetail } from "@/lib/community/rules";
import type { AddOneDevice } from "@/types/addone";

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

/** The same on Profile, one row a board: the place to change the answer given on People. */
export function BoardVisibilityProfileSection({ devices }: { devices: AddOneDevice[] }) {
  const router = useRouter();
  const { isLoading: isLoadingMe, me } = useCommunityMe();
  const { byDeviceId, isLoading, problem } = useBoardVisibility(me?.available ? devices.map((device) => device.id) : []);
  if (devices.length === 0 || (!isLoadingMe && !me?.available)) return null;
  return (
    <SettingsGroup title={devices.length > 1 ? "Who sees your boards" : "Who sees your board"}>
      {devices.map((device) => (
        <SettingsRow
          holdsName
          key={device.id}
          onPress={() => router.push(`/devices/${device.id}/settings/visibility` as Href)}
          title={device.name}
          value={visibilityRowDetail({
            isLoading: isLoadingMe || isLoading,
            failed: Boolean(problem),
            visibility: byDeviceId[device.id]?.visibility ?? (problem ? null : "private"),
          })}
        />
      ))}
    </SettingsGroup>
  );
}
