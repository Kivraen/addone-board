import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import { getRandomValues } from "expo-crypto";
import { getCalendars } from "expo-localization";

import { runtimeConfig } from "@/lib/env";
import { getSupabaseClient } from "@/lib/supabase";

/** The key this phone's widgets ask the server with. It can only read what the widgets show, and ends with the sign-in. */
const KEY = "addone.widgets.key";

export type WidgetServer = { key: string; url: string };

const server = (key: string): WidgetServer => ({ key, url: `${runtimeConfig.supabaseUrl}/functions/v1/widget-content` });

/** From the last time: known at once, also without a connection. */
export async function keptWidgetServer(owner: string): Promise<WidgetServer | null> {
  const [keptOwner, key] = (await AsyncStorage.getItem(KEY))?.split(" ") ?? [];
  return keptOwner === owner && key ? server(key) : null;
}

/**
 * Where the widgets of this person ask for their boards, or null while the server doesn't offer it.
 * At every start: the server forgets a phone that stays away for half a year.
 */
export async function widgetServer(owner: string): Promise<WidgetServer | null> {
  const supabase = getSupabaseClient();
  if (!supabase) return null;
  const kept = await keptWidgetServer(owner);
  const key = kept?.key ?? Array.from(getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const { data, error } = await supabase.rpc("keep_widget_phone", {
    p_app: Application.applicationId ?? "",
    p_key: key,
    p_sandbox: (await Application.getIosPushNotificationServiceEnvironmentAsync()) === "development",
    p_timezone: getCalendars()[0]?.timeZone ?? "UTC",
  });
  // The server doesn't have it yet.
  if (error?.code === "PGRST202") return null;
  if (error) throw new Error(error.message);
  if (data !== true) return null;
  await AsyncStorage.setItem(KEY, `${owner} ${key}`);
  return server(key);
}

/** At a sign-out. The server stops taking the key once the sign-in it came with is gone. */
export function forgetWidgetKey() {
  return AsyncStorage.removeItem(KEY);
}
