import NetInfo from "@react-native-community/netinfo";
import { focusManager, MutationCache, onlineManager, QueryCache, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PropsWithChildren, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { BootScreen } from "@/components/app/boot-screen";
import { ReleaseGateScreen } from "@/components/app/release-gate-screen";
import { useReleaseGate } from "@/hooks/use-release-gate";
import { analytics, failures } from "@/lib/observability";
import { CloudRealtimeProvider } from "@/providers/cloud-realtime-provider";
import { AuthProvider } from "@/providers/auth-provider";

function ReleaseGateBoundary({ children }: PropsWithChildren) {
  const gate = useReleaseGate();
  if (gate.status === "force-update") {
    return <ReleaseGateScreen appStoreUrl={gate.appStoreUrl} message={gate.message} />;
  }
  // Hold the existing BootScreen while the gate resolves. Prevents the
  // "flash of sign-in before force-update" glitch when the floor is
  // actively gating the app. Typical resolve time is <500ms; on failure
  // we fall through to "unavailable" (fail-open) and render children.
  if (gate.status === "checking") {
    return <BootScreen />;
  }
  return children;
}

export function AppProviders({ children }: PropsWithChildren) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        // Every failed save and read passes here, whatever the screen then shows.
        mutationCache: new MutationCache({ onError: (error) => failures.note(error, "save") }),
        queryCache: new QueryCache({ onError: (error) => failures.note(error, "read") }),
        defaultOptions: {
          queries: {
            refetchOnReconnect: true,
            refetchOnWindowFocus: true,
          },
        },
      }),
  );
  const hasTrackedAppOpenedRef = useRef(false);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      focusManager.setFocused(status === "active");
    });

    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    // Browsers: TanStack Query already follows the online and offline events. NetInfo
    // would also request the site's front page every minute and call any answer but 200
    // "offline", which would pause the app when only that page has a problem.
    if (process.env.EXPO_OS === "web") return;
    return onlineManager.setEventListener((setOnline) => {
      return NetInfo.addEventListener((state) => {
        setOnline(Boolean(state.isConnected) && state.isInternetReachable !== false);
      });
    });
  }, []);

  useEffect(() => {
    if (hasTrackedAppOpenedRef.current) {
      return;
    }

    hasTrackedAppOpenedRef.current = true;
    analytics.trackAppOpened({
      launch_source: "app_providers_mount",
    });
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <ReleaseGateBoundary>
        <AuthProvider>
          <CloudRealtimeProvider>{children}</CloudRealtimeProvider>
        </AuthProvider>
      </ReleaseGateBoundary>
    </QueryClientProvider>
  );
}
