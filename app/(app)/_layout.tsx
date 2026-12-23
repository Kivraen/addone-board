import { useReducedMotion } from "react-native-reanimated";
import { Redirect, Stack, usePathname, useSegments } from "expo-router";
import { useEffect, useRef } from "react";
import { View } from "react-native";

import { StackMotion } from "@/components/app/stack-motion";
import { BootScreen } from "@/components/app/boot-screen";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { clearReturnPath, getReturnPath, rememberReturnPath } from "@/lib/return-path";

// Routes inside (app) where the legal re-accept gate must NOT fire. These
// flows hold real-world state that would be lost if the stack unmounted mid-
// step (mid-Wi-Fi-provisioning onboarding, mid-recovery). On launch day we
// pre-emptively re-accept the current version at sign-in, so the only time
// this gate can fire mid-session is if someone bumps ADDONE_TERMS_VERSION
// while a user is actively inside one of these flows. In that case we'd
// rather let them finish and gate them the next time they return to Home
// than risk a black-screen redirect during the Wi-Fi handoff.
const LEGAL_GATE_EXEMPT_SEGMENTS = new Set(["onboarding", "recovery"]);

export default function AppLayout() {
  const reduced = useReducedMotion();
  const { legalAcceptanceStatus, mode, status } = useAuth();
  const segments = useSegments();
  const pathname = usePathname();
  // Read once: while the sign-in is checked no screen is mounted, and the router names another one.
  const openedAt = useRef(pathname).current;
  // Only for a link opened while signed out, not after signing out on some screen.
  const wasSignedIn = useRef(false);
  const ready = status === "signedIn" && legalAcceptanceStatus !== "checking" && legalAcceptanceStatus !== "required";

  useEffect(() => {
    if (status === "signedIn") {
      wasSignedIn.current = true;
    } else if (mode === "cloud" && status !== "loading" && !wasSignedIn.current && openedAt !== "/" && openedAt !== "/sign-in") {
      rememberReturnPath(openedAt);
    }
    // Cleared on arrival: this layout can still be mounted behind the sign-in screen.
    if (ready && pathname === getReturnPath()) {
      clearReturnPath();
    }
  }, [mode, openedAt, pathname, ready, status]);
  // segments for (app)/onboarding/index = ["(app)", "onboarding"]; for
  // (app)/devices/[deviceId]/recovery = ["(app)", "devices", "[deviceId]", "recovery"].
  // Match on any segment being in the exempt set so both forms are caught.
  const activeRouteIsLegalExempt = segments.some((segment) => LEGAL_GATE_EXEMPT_SEGMENTS.has(segment));

  if (mode === "cloud" && (status === "loading" || (status === "signedIn" && legalAcceptanceStatus === "checking"))) {
    return <BootScreen />;
  }

  if (mode === "cloud" && status !== "signedIn") {
    return <Redirect href="/sign-in" />;
  }

  if (mode === "cloud" && legalAcceptanceStatus === "required" && !activeRouteIsLegalExempt) {
    return <Redirect href="/legal-consent" />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
      <StackMotion>
        <Stack
          screenOptions={{
            headerShown: false,
            animation: reduced ? "none" : "default",
            animationTypeForReplace: "push",
            contentStyle: { backgroundColor: theme.colors.bgBase },
          }}
        >
          <Stack.Screen name="(tabs)" />
          <Stack.Screen
            name="onboarding/index"
            options={{
              animation: reduced ? "none" : "default",
              contentStyle: { backgroundColor: theme.colors.bgBase },
            }}
          />
          <Stack.Screen name="devices/[deviceId]" options={{ contentStyle: { backgroundColor: theme.colors.bgBase } }} />
        </Stack>
      </StackMotion>
    </View>
  );
}
