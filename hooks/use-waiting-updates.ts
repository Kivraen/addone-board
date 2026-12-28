import { useAppUpdate } from "@/hooks/use-app-update";
import { useFirmwareOverview } from "@/hooks/use-device-firmware-update";
import { useDevices } from "@/hooks/use-devices";

/** How many updates wait: the app's own and one for each board that has a newer version. */
export function useWaitingUpdates() {
  const { devices } = useDevices();
  const app = useAppUpdate();
  const firmware = useFirmwareOverview(devices.filter((device) => !device.inApp));
  return firmware.filter(({ data }) => data?.updateAvailable).length + (app.state === "ready" ? 1 : 0);
}
