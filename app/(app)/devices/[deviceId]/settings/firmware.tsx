import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { Text, View } from "react-native";

import { StudioBack } from "@/components/app/studio-controls";
import { BoardPhoto } from "@/components/board/board-photo";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { DeviceSettingsScaffold, SettingsDivider, SettingsGroup, SettingsSwitchRow } from "@/components/settings/device-settings-scaffold";
import { UpdateSteps, VersionPair } from "@/components/settings/firmware-status";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useAutomaticUpdates } from "@/hooks/use-automatic-updates";
import { useFirmwareView } from "@/hooks/use-firmware-view";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { plainProblem } from "@/lib/device-command-messages";
import { deviceSettingsPath } from "@/lib/device-routes";
import { firmwareProof } from "@/lib/firmware-proof";
import { automaticUpdatesNote } from "@/lib/firmware-update-view";
import { openAppStore } from "@/lib/open-app-store";
import { showProblem } from "@/lib/problem-dialog";

export default function DeviceFirmwareRoute() {
  const device = useRoutedDevice();
  const router = useRouter();
  const { mode } = useAuth();
  const { proofState } = useLocalSearchParams<{ proofState?: string | string[] }>();
  const { isStartingUpdate, startUpdate, view } = useFirmwareView(device, firmwareProof(proofState, mode));
  const automatic = useAutomaticUpdates(device.id);
  const automaticNote = automaticUpdatesNote(view.installed, automatic.enabled ?? true);
  const cells = useMemo(() => buildBoardCells(device), [device]);

  function install() {
    void startUpdate().catch((error: unknown) => showProblem("The update didn’t start", plainProblem(error, "Check your connection and try again."), error));
  }

  function setAutomatic(enabled: boolean) {
    void automatic.save(enabled).catch((error: unknown) => showProblem("That wasn’t saved", plainProblem(error, "Check your connection and try again."), error));
  }

  return (
    <DeviceSettingsScaffold
      board={(settings) => <BoardPhoto cells={cells} dimmed={!device.isLive} palette={getMergedPalette(settings.draft.paletteId, settings.draft.customPalette)} />}
      device={device}
      headerLeft={() => <StudioBack onPress={() => (router.canGoBack() ? router.back() : router.replace(deviceSettingsPath(device.id)))} />}
      showHeaderApply={false}
      title="Firmware"
    >
      {() => (
        <View style={{ gap: 24 }}>
          <View style={{ gap: 6 }}>
            <Text accessibilityRole="header" style={{ color: theme.colors.textPrimary, fontSize: 24, lineHeight: 30, fontWeight: "600", letterSpacing: -0.65 }}>
              {view.title}
            </Text>
            {/* Two lines are kept from the first step to the end, so the steps under it stay where they are. */}
            {view.body ? (
              <Text accessibilityLiveRegion="polite" style={{ minHeight: view.phase === "updating" || view.phase === "done" ? 44 : undefined, color: theme.colors.textSecondary, fontSize: 16, lineHeight: 22, letterSpacing: -0.2 }}>
                {view.body}
              </Text>
            ) : null}
          </View>
          <GlassCard style={{ gap: 20, paddingHorizontal: 18, paddingVertical: 18 }}>
            <VersionPair installed={view.installed} next={view.next} />
            {view.step !== null ? (
              <>
                <SettingsDivider />
                <UpdateSteps failed={view.phase === "failed"} paused={view.isPaused} step={view.step} />
              </>
            ) : null}
          </GlassCard>
          {view.action ? <Button label={view.action} loading={isStartingUpdate} onPress={install} /> : null}
          {view.needsApp && process.env.EXPO_OS === "ios" ? <Button label="Open the App Store" onPress={openAppStore} /> : null}
          {automatic.enabled !== null && automaticNote ? (
            <SettingsGroup footer={automaticNote}>
              <SettingsSwitchRow onChange={setAutomatic} title="Automatic updates" value={automatic.enabled} />
            </SettingsGroup>
          ) : null}
        </View>
      )}
    </DeviceSettingsScaffold>
  );
}
