import { useEffect, useState } from "react";
import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";

import { followReleaseGate } from "@/lib/release-gate";
import { getSupabaseClient } from "@/lib/supabase";

export type ReleaseGateStatus = "checking" | "ok" | "force-update" | "unavailable";

export type ReleaseGate = {
  status: ReleaseGateStatus;
  installedVersion: string;
  minVersion: string | null;
  appStoreUrl: string | null;
  message: string | null;
};

const FALLBACK_INSTALLED_VERSION = "0.0.0";
const GATE_PATIENCE_MS = 3_000;
/** The version the server last allowed on this phone. */
const ALLOWED_VERSION_KEY = "addone-allowed-version";

function parseSemver(value: string | null | undefined): [number, number, number] | null {
  if (!value) {
    return null;
  }
  const match = value.match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isBelow(installed: string, floor: string): boolean {
  const i = parseSemver(installed);
  const f = parseSemver(floor);
  if (!i || !f) {
    return false;
  }
  for (let index = 0; index < 3; index += 1) {
    if (i[index] < f[index]) return true;
    if (i[index] > f[index]) return false;
  }
  return false;
}

export function useReleaseGate(): ReleaseGate {
  // null in some environments (Expo Go, web, simulator early-startup, native
  // module unavailable). Production App Store / Play Store / EAS builds always
  // populate this from CFBundleShortVersionString / versionName.
  const nativeVersion = Application.nativeApplicationVersion;
  const installedVersion = nativeVersion ?? FALLBACK_INSTALLED_VERSION;
  const [gate, setGate] = useState<ReleaseGate>({
    status: "checking",
    installedVersion,
    minVersion: null,
    appStoreUrl: null,
    message: null,
  });

  useEffect(() => {
    if (nativeVersion == null) {
      // Fail-open consistent with every other ambiguity branch in this hook.
      // Otherwise installedVersion="0.0.0" would semver-compare below ANY
      // floor and trigger force-update on Expo Go / web / certain simulator
      // builds (matches comment intent on the catch branch).
      setGate((current) => ({ ...current, status: "unavailable" }));
      return;
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      // Demo mode / no Supabase configured — fail open.
      setGate((current) => ({ ...current, status: "unavailable" }));
      return;
    }

    const platform = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : null;
    if (!platform) {
      setGate((current) => ({ ...current, status: "unavailable" }));
      return;
    }

    const failOpen = () => setGate((current) => ({ ...current, status: "unavailable" }));

    return followReleaseGate({
      ask: () =>
        supabase
          .from("app_release_gates")
          .select("min_version, app_store_url, force_update_message")
          .eq("platform", platform)
          .maybeSingle(),
      onAnswer: ({ data, error }) => {
        if (error) {
          // Fail-open: don't lock users out on a transient backend error.
          failOpen();
          return;
        }

        const minVersion = data?.min_version ?? null;
        const appStoreUrl = data?.app_store_url ?? null;
        const message = data?.force_update_message ?? null;

        const shouldForce = minVersion ? isBelow(installedVersion, minVersion) : false;
        void (shouldForce ? AsyncStorage.removeItem(ALLOWED_VERSION_KEY) : AsyncStorage.setItem(ALLOWED_VERSION_KEY, installedVersion)).catch(() => undefined);
        setGate({
          status: shouldForce ? "force-update" : "ok",
          installedVersion,
          minVersion,
          appStoreUrl,
          message,
        });
      },
      onUnavailable: failOpen,
      patienceMs: GATE_PATIENCE_MS,
      wasAllowed: async () => (await AsyncStorage.getItem(ALLOWED_VERSION_KEY)) === installedVersion,
    });
  }, [installedVersion, nativeVersion]);

  return gate;
}
