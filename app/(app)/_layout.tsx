import { useReducedMotion } from "react-native-reanimated";
import { Redirect, Stack, usePathname, useSegments } from "expo-router";
import { useEffect, useRef } from "react";
import { View } from "react-native";

import { StackMotion } from "@/components/app/stack-motion";
import { BootScreen } from "@/components/app/boot-screen";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { asksForTerms } from "@/lib/legal-gate";
import { useBoardSwitch } from "@/store/board-switch";
import { pageBarFor } from "@/lib/page-bar-options";
import { clearReturnPath, getReturnPath, rememberReturnPath } from "@/lib/return-path";

export default function AppLayout() {
  const reduced = useReducedMotion();
  const isSwitching = useBoardSwitch((state) => state.isSwitching);
  const { legalAcceptanceStatus, mode, status } = useAuth();
  const segments = useSegments();
  const pathname = usePathname();
  // Read once: while the sign-in is checked no screen is mounted, and the router names another one.
  const openedAt = useRef(pathname).current;
  // Only for a link opened while signed out, not after signing out on some screen.
  const wasSignedIn = useRef(false);
  const wasReady = useRef(false);
  // The next person to sign in may be somebody else: the opened link isn't theirs.
  const hasSignedOut = useRef(false);
  const ready = status === "signedIn" && legalAcceptanceStatus !== "checking" && legalAcceptanceStatus !== "required";

  useEffect(() => {
    if (ready) {
      wasReady.current = true;
    } else if (status === "signedOut") {
      wasReady.current = false;
      if (wasSignedIn.current) hasSignedOut.current = true;
    }
    if (status === "signedIn") {
      wasSignedIn.current = true;
      // New terms come before the page that a link opened.
      if (legalAcceptanceStatus === "required" && !wasReady.current && !hasSignedOut.current && getReturnPath() === "/" && openedAt !== "/" && openedAt !== "/legal-consent") {
        rememberReturnPath(openedAt);
      }
    } else if (mode === "cloud" && status !== "loading" && !wasSignedIn.current && openedAt !== "/" && openedAt !== "/sign-in") {
      rememberReturnPath(openedAt);
    }
    // Cleared on arrival: this layout can still be mounted behind the sign-in screen.
    if (ready && pathname === getReturnPath()) {
      clearReturnPath();
    }
  }, [legalAcceptanceStatus, mode, openedAt, pathname, ready, status]);

  if (mode === "cloud" && (status === "loading" || (status === "signedIn" && legalAcceptanceStatus === "checking"))) {
    return <BootScreen />;
  }

  if (mode === "cloud" && status !== "signedIn") {
    return <Redirect href="/sign-in" />;
  }

  if (mode === "cloud" && asksForTerms({ isRequired: legalAcceptanceStatus === "required", segments, wasIn: wasReady.current })) {
    return <Redirect href="/legal-consent" />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.bgBase }}>
      <StackMotion>
        <Stack
          screenOptions={({ route }) => ({
            ...pageBarFor(route.name),
            animation: reduced ? "none" : "default",
            animationTypeForReplace: "push",
            contentStyle: { backgroundColor: theme.colors.bgBase },
          })}
        >
          <Stack.Screen name="(tabs)" />
          <Stack.Screen
            name="onboarding/index"
            options={{
              animation: reduced ? "none" : "default",
              contentStyle: { backgroundColor: theme.colors.bgBase },
            }}
          />
          <Stack.Screen name="devices/[deviceId]" options={{ animation: reduced ? "none" : isSwitching ? "fade" : "default", contentStyle: { backgroundColor: theme.colors.bgBase } }} />
        </Stack>
      </StackMotion>
    </View>
  );
}
