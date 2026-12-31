import { useRouter } from "expo-router";

import { useAppUpdate } from "@/hooks/use-app-update";
import { useFirmwareOverview } from "@/hooks/use-device-firmware-update";
import { useDevices } from "@/hooks/use-devices";
import { updateLock } from "@/hooks/use-firmware-view";
import { deviceFirmwarePath, VERSIONS_PATH } from "@/lib/device-routes";
import { canInstallNow } from "@/lib/firmware-update-view";
import { openAppStore } from "@/lib/open-app-store";

/** How many updates wait: the app's own and one for each board that has a newer version. */
export function useWaitingUpdates() {
  const { devices } = useDevices();
  const app = useAppUpdate();
  const firmware = useFirmwareOverview(devices.filter((device) => !device.inApp));
  return firmware.filter(({ data }) => data?.updateAvailable).length + (app.state === "ready" ? 1 : 0);
}

/**
 * What Home's Update button opens, or null without one: the App Store, the board's update, or the list when several wait.
 * Only updates that can start now, so that a board that stays unplugged doesn't keep the button there for ever.
 */
export function useUpdateToOpen(): (() => void) | null {
  const router = useRouter();
  const { devices } = useDevices();
  const app = useAppUpdate();
  const boards = devices.filter((device) => !device.inApp);
  const firmware = useFirmwareOverview(boards);
  const ready = boards.filter((board, index) => {
    const { data, isError } = firmware[index];
    return canInstallNow({ hasError: isError, installed: board.firmwareVersion, isLive: board.isLive, locked: updateLock(board), now: Date.now(), summary: data ?? null });
  });
  const count = ready.length + (app.state === "ready" ? 1 : 0);
  if (count === 0) return null;
  if (count > 1) return () => router.push(VERSIONS_PATH);
  return ready[0] ? () => router.push(deviceFirmwarePath(ready[0].id)) : openAppStore;
}
