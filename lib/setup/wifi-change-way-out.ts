import { compareFirmwareVersions } from "./firmware-plan";

/** From here on one press of the button ends a Wi-Fi change that nobody wants to finish. */
const FIRST_CANCEL_FIRMWARE_VERSION = "2.2.1";

/** How to get out of a Wi-Fi change. Older boards stay in it until they get a network, and the old one counts. */
export function wifiChangeWayOut(firmwareVersion: string | null | undefined) {
  const order = compareFirmwareVersions(firmwareVersion, FIRST_CANCEL_FIRMWARE_VERSION);
  return order !== null && order >= 0
    ? "Changed your mind? Press the board’s button once."
    : "Changed your mind? Enter your current Wi‑Fi again.";
}
