import { useFonts } from "expo-font";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useCallback, useEffect, useState } from "react";
import { LogBox } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { AppErrorBoundary } from "@/components/app/app-error-boundary";
import { BootScreen } from "@/components/app/boot-screen";
import { WebDocumentTitle } from "@/components/app/web-document-title";
import { theme } from "@/constants/theme";
import { initializeObservability } from "@/lib/observability";
import { AppProviders } from "@/providers/app-providers";
import { Sentry } from "@/lib/observability/sentry";
import "@/lib/web-alert";
import "@/lib/web-runtime";

SplashScreen.preventAutoHideAsync().catch(() => undefined);
initializeObservability();

// Supabase auth-js logs a non-retryable stale-session refresh failure before it clears
// the local session, which surfaces as a noisy startup LogBox in development.
LogBox.ignoreLogs(["AuthApiError: Invalid Refresh Token"]);

// Hold the completed checkmark on screen for this long after the last pixel
// reveals, matching firmware kStartupHoldMs. Keeps the app gated behind the
// boot splash until the full device-style animation has played.
const SPLASH_HOLD_AFTER_REVEAL_MS = 800;
// Backstop in case the reveal callback never fires (native perf hiccup, etc.).
// Must exceed 4 × 120ms stagger + 120ms pixel fade + hold = 1.4s, with buffer.
const BOOT_DEADLINE_MS = 3_500;

function RootLayout() {
  const [loaded] = useFonts({
    Rubik: require("../assets/fonts/rubik.ttf"),
  });
  const [bootDeadlineReached, setBootDeadlineReached] = useState(false);
  const [splashAnimationComplete, setSplashAnimationComplete] = useState(false);
  const appReady = (loaded && splashAnimationComplete) || bootDeadlineReached;

  const handleSplashRevealComplete = useCallback(() => {
    const timer = setTimeout(() => {
      setSplashAnimationComplete(true);
    }, SPLASH_HOLD_AFTER_REVEAL_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      setBootDeadlineReached(true);
    }, BOOT_DEADLINE_MS);

    return () => {
      clearTimeout(timer);
    };
  }, []);

  useEffect(() => {
    // Hide the native (static) splash as soon as React has mounted so the
    // animated boot screen below becomes visible. The appReady gate continues
    // to hold the main Stack behind the boot screen until fonts + the reveal
    // animation are both done.
    SplashScreen.hideAsync().catch(() => undefined);
  }, []);

  if (!appReady) {
    return <BootScreen onRevealComplete={handleSplashRevealComplete} />;
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AppErrorBoundary>
          <AppProviders>
            <WebDocumentTitle />
            <Stack screenOptions={{ contentStyle: { backgroundColor: theme.colors.bgBase }, headerShown: false }}>
              {/*
                Cross-fade for the (app) stack keeps OTP verify → Home
                and sign-out → /sign-in from feeling like a lateral push
                slide while the target screen is still measuring safe-
                area / decoding images. Sign-in itself controls its own
                reveal via an explicit opacity animation inside
                `sign-in.tsx`, so a stack-level fade here would double up
                with that inner fade — left at platform default instead.
                Legal-consent uses the stack-level fade because it has
                no inner animation of its own.
              */}
              <Stack.Screen name="(app)" options={{ animation: "fade" }} />
              <Stack.Screen name="(modals)" options={{ animation: "default" }} />
              <Stack.Screen name="sign-in" />
              <Stack.Screen name="legal-consent" options={{ animation: "fade" }} />
              <Stack.Screen name="review-preview" />
              <Stack.Screen name="auth/callback" />
              <Stack.Screen name="privacy" />
              <Stack.Screen name="terms" />
              <Stack.Screen name="support" />
              <Stack.Screen name="email-preferences" />
              <Stack.Screen name="account-deletion" />
            </Stack>
          </AppProviders>
        </AppErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default Sentry.wrap(RootLayout);
