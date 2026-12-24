import { useState } from "react";

import { useRoutedDevice } from "@/components/devices/device-route-context";
import { RestoreResetBoardScreen } from "@/components/setup/web-board-restore";
import { WebUsbSetupNotice } from "@/components/setup/web-usb-setup-notice";
import { isDeviceRecovering, recoveryRequiresBoardRestore } from "@/lib/device-recovery";

// Browsers cannot join the board's own Wi-Fi hotspot, so connecting goes over USB. A board that
// is connected again after a factory reset gets its habit and days back here, as on the phone.
export default function DeviceRecoveryWebRoute() {
  const device = useRoutedDevice();
  const restorable = isDeviceRecovering(device) && device.isLive;
  // Stay on the restore screen once it has started: the board turns "ready" when it is done.
  const [restoring, setRestoring] = useState(restorable);
  if (restorable && !restoring) {
    setRestoring(true);
  }

  return restoring ? <RestoreResetBoardScreen device={device} /> : <WebUsbSetupNotice kind={recoveryRequiresBoardRestore(device) ? "reconnect" : "wifi"} />;
}
