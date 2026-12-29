import { Redirect, Stack } from "expo-router";

import { BootScreen } from "@/components/app/boot-screen";
import { StackMotion } from "@/components/app/stack-motion";
import { BoardCase } from "@/components/board/board-case";
import { DeviceRouteProvider } from "@/components/devices/device-route-context";
import { theme } from "@/constants/theme";
import { AccentProvider } from "@/hooks/use-accent";
import { useRouteDevice } from "@/hooks/use-route-device";
import { boardAccent } from "@/lib/device-accent";
import { PAGE_BAR } from "@/lib/page-bar-options";

export default function DeviceScopeLayout() {
  const { device, isLoading, notFound } = useRouteDevice();

  if (isLoading) {
    return <BootScreen />;
  }

  if (notFound || !device) {
    return <Redirect href="/" />;
  }

  return (
    <DeviceRouteProvider device={device}>
      <AccentProvider color={boardAccent(device)}>
        <BoardCase device={device}>
          <StackMotion>
            <Stack
              screenOptions={{
                contentStyle: { backgroundColor: theme.colors.bgBase },
                headerBackButtonDisplayMode: "minimal",
                headerShadowVisible: false,
                headerStyle: { backgroundColor: theme.colors.bgBase },
                headerTintColor: theme.colors.textPrimary,
                ...PAGE_BAR,
              }}
            >
              <Stack.Screen name="settings" options={{ headerShown: false }} />
            </Stack>
          </StackMotion>
        </BoardCase>
      </AccentProvider>
    </DeviceRouteProvider>
  );
}
