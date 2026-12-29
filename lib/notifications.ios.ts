import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import { getCalendars } from "expo-localization";
import * as Notifications from "expo-notifications";

import type { NotificationKind } from "@/lib/notification-rules";
import { failures } from "@/lib/observability";
import { getSupabaseClient } from "@/lib/supabase";
import { forgetWidgetKey } from "@/lib/widget-server";

export const hasNotifications = true;

export type Permission = "allowed" | "refused" | "unasked";

function read(status: Notifications.NotificationPermissionsStatus): Permission {
  return status.granted ? "allowed" : status.canAskAgain ? "unasked" : "refused";
}

export async function notificationPermission(): Promise<Permission> {
  return read(await Notifications.getPermissionsAsync());
}

export async function askNotificationPermission(): Promise<Permission> {
  // No badge: a number on the icon would ask for something.
  return read(await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: false, allowSound: true } }));
}

/** Kept on the phone: a sign-out must know it also when this start never reached the server. */
const TOKEN_KEY = "addone.notifications.token";
const SIGN_OUT_WAITS_MS = 2_500;

/** Goes up at each sign-out: a registration from before must not finish after it. */
let signOuts = 0;
let registering: Promise<unknown> = Promise.resolve();
let leaving: Promise<unknown> = Promise.resolve();

function atMost(work: Promise<unknown>, ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  const enough = new Promise((resolve) => {
    timer = setTimeout(resolve, ms);
  });
  return Promise.race([work, enough]).finally(() => clearTimeout(timer));
}

/** Tells the server which phone this is and where it is. Again at every start: Apple can give a phone a new address. */
export function registerThisPhone() {
  const work = register();
  registering = work.catch(() => undefined);
  return work;
}

async function register() {
  const before = signOuts;
  await atMost(leaving, 10_000);
  const supabase = getSupabaseClient();
  if (!supabase) return;
  // As in send-notifications.
  await Notifications.setNotificationCategoryAsync("cheerable", [
    { buttonTitle: "Cheer", identifier: "cheer", options: { opensAppToForeground: true } },
  ]);
  const token = String((await Notifications.getDevicePushTokenAsync()).data);
  const sandbox = (await Application.getIosPushNotificationServiceEnvironmentAsync()) === "development";
  if (before !== signOuts) return;
  await AsyncStorage.setItem(TOKEN_KEY, token);
  if (before !== signOuts) return;
  const { error } = await supabase.rpc("register_notification_phone", {
    p_app: Application.applicationId ?? "",
    p_sandbox: sandbox,
    p_timezone: getCalendars()[0]?.timeZone ?? "UTC",
    p_token: token,
  });
  if (error) throw new Error(error.message);
}

/** At a sign-out. Never holds it up: without a connection the phone itself still stops them. */
export function forgetThisPhone(): Promise<unknown> {
  signOuts += 1;
  const work = Promise.allSettled([
    leaving.then(forgetOnServer),
    // A tap on a notification of this person means nothing to the next one.
    Promise.resolve().then(() => Notifications.clearLastNotificationResponse()),
    forgetWidgetKey(),
    Notifications.unregisterForNotificationsAsync(),
    Notifications.dismissAllNotificationsAsync(),
  ]).then((parts) => {
    for (const part of parts) if (part.status === "rejected") failures.note(part.reason, "notifications");
  });
  leaving = work;
  return atMost(work, SIGN_OUT_WAITS_MS);
}

async function forgetOnServer() {
  // One that is on its way arrives first, or the server would keep it.
  await atMost(registering, 1_000);
  const token = await AsyncStorage.getItem(TOKEN_KEY);
  if (!token) return;
  const answer = await getSupabaseClient()?.rpc("forget_notification_phone", { p_token: token });
  if (answer?.error) throw new Error(answer.error.message);
  await AsyncStorage.removeItem(TOKEN_KEY);
}

export type { NotificationKind };
