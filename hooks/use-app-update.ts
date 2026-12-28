import { useQuery } from "@tanstack/react-query";
import Constants from "expo-constants";
import * as Application from "expo-application";

import { useAuth } from "@/hooks/use-auth";
import { APP_STORE_RECORD_URL, type AppUpdateState, isNewer, versionInStore } from "@/lib/app-version";
import { connectionFetch } from "@/lib/connection-fetch";

const ASK_AGAIN_MS = 6 * 60 * 60_000;

/** The version of this app, and whether the App Store has a newer one. */
export function useAppUpdate(): { installed: string; latest: string | null; state: AppUpdateState } {
  const { mode } = useAuth();
  const version = Application.nativeApplicationVersion ?? Constants.expoConfig?.version ?? "";
  const isStoreApp = process.env.EXPO_OS === "ios" && Application.applicationId === "studio.addone";
  const { data: latest = null } = useQuery({
    enabled: isStoreApp && mode === "cloud",
    queryFn: async () => {
      const response = await connectionFetch(APP_STORE_RECORD_URL, { cache: "no-store" });
      return response.ok ? versionInStore(await response.json()) : null;
    },
    queryKey: ["addone", "app-store-version"],
    retry: false,
    staleTime: ASK_AGAIN_MS,
  });

  if (process.env.EXPO_OS === "web") return { installed: version, latest: null, state: "browser" };
  if (!isStoreApp) {
    const build = Application.nativeBuildVersion;
    return { installed: build ? `${version} (${build})` : version, latest: null, state: process.env.EXPO_OS === "ios" ? "test" : "unknown" };
  }
  return { installed: version, latest, state: !latest ? "unknown" : isNewer(latest, version) ? "ready" : "current" };
}
