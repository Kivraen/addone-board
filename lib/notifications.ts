import type { NotificationKind } from "@/lib/notification-rules";

// Only the iPhone app has notifications: lib/notifications.ios.ts. This stands in everywhere else.
export const hasNotifications = false;

export type Permission = "allowed" | "refused" | "unasked";

export async function notificationPermission(): Promise<Permission> {
  return "refused";
}

export async function askNotificationPermission(): Promise<Permission> {
  return "refused";
}

export async function registerThisPhone(): Promise<void> {}

export async function forgetThisPhone(): Promise<unknown> {
  return undefined;
}

export type { NotificationKind };
