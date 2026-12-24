import { Href } from "expo-router";

export function deviceSettingsPath(deviceId: string) {
  return `/devices/${deviceId}/settings` as Href;
}

export function deviceSettingsSectionPath(
  deviceId: string,
  section: "appearance" | "colors" | "routine",
) {
  return `/devices/${deviceId}/settings/${section}` as Href;
}

/** What the board does after a check-in, and the pages under it. */
export function afterCheckInPath(deviceId: string) {
  return `/devices/${deviceId}/settings/after-check-in` as Href;
}

export function celebrationPath(deviceId: string) {
  return `/devices/${deviceId}/settings/celebration` as Href;
}

/** `show`: the choice that is large when the page opens. */
export function artPath(deviceId: string, show?: string) {
  return `/devices/${deviceId}/settings/art${show ? `?show=${show}` : ""}` as Href;
}

export function drawPath(deviceId: string, drawingId?: string) {
  return `/devices/${deviceId}/settings/draw${drawingId ? `?id=${drawingId}` : ""}` as Href;
}

export function deviceRecoveryPath(deviceId: string) {
  return `/devices/${deviceId}/recovery` as Href;
}

export function deviceHistoryPath(deviceId: string) {
  return `/devices/${deviceId}/history` as Href;
}

export function deviceResetHistoryPath(deviceId: string) {
  return `/devices/${deviceId}/settings/reset-history` as Href;
}

export function deviceRestorePath(deviceId: string) {
  return `/devices/${deviceId}/restore` as Href;
}
