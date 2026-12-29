import { DarkTheme, type Theme, ThemeProvider } from "expo-router/react-navigation";
import { useFonts } from "expo-font";
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { Stack } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { useEffect, useState } from "react";
import { LogBox } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { AppErrorBoundary } from "@/components/app/app-error-boundary";
import { BootOverlay, BootScreen } from "@/components/app/boot-screen";
import { DialogHost } from "@/components/app/dialog-host";
import { CaseColorSync } from "@/components/app/case-color-sync";
import { HomeWidgetSync } from "@/components/app/home-widget-sync";
import { NotificationSync } from "@/components/app/notification-sync";
import { ScreenTracker } from "@/components/app/screen-tracker";
import { StackMotion } from "@/components/app/stack-motion";
import { WebFrame } from "@/components/app/web-frame";
import { WebDocumentTitle } from "@/components/app/web-document-title";
import { theme } from "@/constants/theme";
import { pageBarFor } from "@/lib/page-bar-options";
import { initializeObservability } from "@/lib/observability";
import { AppProviders } from "@/providers/app-providers";
import { Sentry } from "@/lib/observability/sentry";
import "@/lib/web-runtime";

SplashScreen.preventAutoHideAsync().catch(() => undefined);
initializeObservability();

// Supabase auth-js logs a non-retryable stale-session refresh failure before it clears
// the local session, which surfaces as a noisy startup LogBox in development.
LogBox.ignoreLogs(["AuthApiError: Invalid Refresh Token"]);

// Fonts are part of the app, so this is only for when loading them goes wrong.
const FONT_DEADLINE_MS = 3_500;

// What shows for a moment behind a screen that is moving or not drawn yet. The default is light.
const NAVIGATION_THEME: Theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: theme.colors.bgBase,
    card: theme.colors.bgBase,
    primary: theme.colors.textPrimary,
    text: theme.colors.textPrimary,
  },
};

function RootLayout() {
  // Only Android writes with it (constants/theme.ts). A browser would load it before showing anything.
  const [loaded] = useFonts(process.env.EXPO_OS === "android" ? { Rubik: require("../assets/fonts/rubik.ttf") } : {});
  const [deadlineReached, setDeadlineReached] = useState(false);
  const canRender = loaded || deadlineReached;

  useEffect(() => {
    const timer = setTimeout(() => setDeadlineReached(true), FONT_DEADLINE_MS);
    // The system's own start picture makes way for the same mark, drawn by BootOverlay.
    SplashScreen.hideAsync().catch(() => undefined);
    return () => clearTimeout(timer);
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        {canRender ? (
          <AppErrorBoundary>
            <AppProviders>
              <ThemeProvider value={NAVIGATION_THEME}>
                <WebFrame>
                <StackMotion>
                  <Stack screenOptions={({ route }) => ({ contentStyle: { backgroundColor: theme.colors.bgBase }, ...pageBarFor(route.name) })}>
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
                    <Stack.Screen name="licenses" />
                    <Stack.Screen name="support" />
                    <Stack.Screen name="report-problem" />
                    <Stack.Screen name="email-preferences" />
                    <Stack.Screen name="notifications" />
                    <Stack.Screen name="cheers" />
                    <Stack.Screen name="account-deletion" />
                    <Stack.Screen
                      name="dialog"
                      options={{
                        presentation: "formSheet",
                        sheetAllowedDetents: "fitToContents",
                        sheetGrabberVisible: true,
                        // iOS 26 draws the sheet in Liquid Glass when nothing covers it.
                        contentStyle: { backgroundColor: isLiquidGlassAvailable() ? "transparent" : theme.colors.bgElevated },
                      }}
                    />
                  </Stack>
                </StackMotion>
                </WebFrame>
              </ThemeProvider>
              <ScreenTracker />
              <CaseColorSync />
              <HomeWidgetSync />
              <NotificationSync />
              <WebDocumentTitle />
              <DialogHost />
            </AppProviders>
          </AppErrorBoundary>
        ) : (
          <BootScreen />
        )}
        <BootOverlay />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default Sentry.wrap(RootLayout);
