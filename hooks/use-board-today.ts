import { useDisplayedDevice } from "@/hooks/use-devices";
import { boardAccent } from "@/lib/device-accent";
import { isDeviceControlReady } from "@/lib/device-recovery";
import { getLogicalToday } from "@/lib/runtime-board-projection";
import type { AddOneDevice } from "@/types/addone";

export function isTodayDone(device: AddOneDevice, canCheckIn: boolean) {
  // What was last heard may be from yesterday: then it says nothing about today.
  if (!canCheckIn && getLogicalToday(device.timezone, device.resetTime) !== device.logicalToday) return false;
  return device.days[device.today.weekIndex][device.today.dayIndex];
}

/** One of my boards at a glance, a check-in that is still on its way included. */
export function useBoardToday(listed: AddOneDevice) {
  const device = useDisplayedDevice(listed).view?.device ?? listed;
  return { accent: boardAccent(device), device, done: isTodayDone(device, isDeviceControlReady(device)) };
}
