import { useDeviceFirmwareUpdate, useNow } from "@/hooks/use-device-firmware-update";
import { isDevicePendingRemoval } from "@/lib/device-removal";
import { isDeviceRecovering, needsDeviceRecovery } from "@/lib/device-recovery";
import { firmwareView, isFirmwareUpdateRunning } from "@/lib/firmware-update-view";
import type { AddOneDevice, DeviceFirmwareProofScenario } from "@/types/addone";

/** Why a board can't start an update now, or null. */
export function updateLock(board: AddOneDevice) {
  if (isDevicePendingRemoval(board)) return "This board is leaving your account.";
  if (needsDeviceRecovery(board)) return "This board was reset. Reconnect it first.";
  if (isDeviceRecovering(board)) return "The board is still finishing its reconnect. Wait a moment.";
  if (!board.isLive) return "The board is offline. Bring it back online to install the update.";
  return null;
}

/** A board's firmware as its pages show it, followed while an update runs. */
export function useFirmwareView(board: AddOneDevice, proofScenario?: DeviceFirmwareProofScenario | null) {
  const { error, isStartingUpdate, startUpdate, summary } = useDeviceFirmwareUpdate(board, proofScenario);
  const now = useNow(isFirmwareUpdateRunning(summary?.currentState));
  const view = firmwareView({ hasError: Boolean(error), installed: board.firmwareVersion, isLive: board.isLive, locked: updateLock(board), now, summary });
  return { isStartingUpdate, startUpdate, view };
}
