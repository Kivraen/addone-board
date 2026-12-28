import { useRouter, type Href } from "expo-router";

import { SettingsGroup, SettingsRow } from "@/components/settings/device-settings-scaffold";
import { useBoardVisibility, useCommunityMe } from "@/hooks/use-community";
import { visibilityRowDetail } from "@/lib/community/rules";
import { boardLabels } from "@/lib/owned-boards";
import type { AddOneDevice } from "@/types/addone";

/** On Profile, one row a board: the one place to change the answer given on People. */
export function BoardVisibilityProfileSection({ devices }: { devices: AddOneDevice[] }) {
  const router = useRouter();
  const { isLoading: isLoadingMe, me } = useCommunityMe();
  const { byDeviceId, isLoading, problem } = useBoardVisibility(me?.available ? devices.map((device) => device.id) : []);
  const labels = boardLabels(devices);
  if (devices.length === 0 || (!isLoadingMe && !me?.available)) return null;
  return (
    <SettingsGroup title={devices.length > 1 ? "Who sees your boards" : devices[0].inApp ? "Who sees your habit" : "Who sees your board"}>
      {devices.map((device) => (
        <SettingsRow
          holdsName
          key={device.id}
          onPress={() => router.push(`/devices/${device.id}/settings/visibility` as Href)}
          title={labels[device.id]}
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
