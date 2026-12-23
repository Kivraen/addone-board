import { useRoutedDevice } from "@/components/devices/device-route-context";
import { MoveHabitScreen } from "@/components/setup/web-board-restore";

export default function DeviceRestoreRoute() {
  const device = useRoutedDevice();

  return <MoveHabitScreen device={device} />;
}
