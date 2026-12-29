import { useRouter, type Href } from "expo-router";

import { SettingsRow } from "@/components/settings/device-settings-scaffold";
import { useBoardVisibility, useCommunityMe } from "@/hooks/use-community";
import { visibilityRowDetail, whoSeesTitle } from "@/lib/community/rules";
import type { AddOneDevice } from "@/types/addone";

/** In a board's own settings: the one place to change the answer given on People. */
export function BoardVisibilityRow({ device }: { device: AddOneDevice }) {
  const router = useRouter();
  const { isLoading: isLoadingMe, me } = useCommunityMe();
  const { byDeviceId, isLoading, problem } = useBoardVisibility(me?.available ? [device.id] : []);
  if (!isLoadingMe && !me?.available) return null;
  return (
    <SettingsRow
      onPress={() => router.push(`/devices/${device.id}/settings/visibility` as Href)}
      title={whoSeesTitle(device)}
      value={visibilityRowDetail({
        isLoading: isLoadingMe || isLoading,
        failed: Boolean(problem),
        visibility: byDeviceId[device.id]?.visibility ?? (problem ? null : "private"),
      })}
    />
  );
}
