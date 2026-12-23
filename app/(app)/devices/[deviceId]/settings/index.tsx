import { useLocalSearchParams, useRouter } from "expo-router";
import { useMemo } from "react";
import { InteractionManager, View } from "react-native";

import { StudioBack } from "@/components/app/studio-controls";
import { BoardPhoto } from "@/components/board/board-photo";
import { supportsBoardMotion } from "@/components/board/live-board";
import { BoardVisibilitySettingsSection } from "@/components/community/board-visibility-settings-row";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { DeviceFirmwareUpdateCard } from "@/components/settings/device-firmware-update-card";
import {
  DeviceSettingsScaffold,
  SettingsFieldLabel,
  SettingsGroup,
  SettingsRow,
  SettingsSwatchStrip,
  SettingsSwitchRow,
} from "@/components/settings/device-settings-scaffold";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { isDeviceControlReady, isDeviceRecovering, listReplacementRestoreCandidates, needsDeviceRecovery } from "@/lib/device-recovery";
import { isDevicePendingRemoval } from "@/lib/device-removal";
import { deviceHistoryPath, deviceRecoveryPath, deviceResetHistoryPath, deviceRestorePath, deviceSettingsSectionPath } from "@/lib/device-routes";
import { getPaletteLabel } from "@/lib/device-settings";
import { showDialog } from "@/lib/dialog";
import { showProblem } from "@/lib/problem-dialog";
import { useBoardStyle } from "@/store/board-style";
import { EMPTY_DEVICE_PALETTE_LABELS, usePaletteLabelStore } from "@/store/palette-label-store";
import { DeviceFirmwareProofScenario } from "@/types/addone";

function normalizeFirmwareProofState(value: string | string[] | undefined): DeviceFirmwareProofScenario | null {
  const normalized = Array.isArray(value) ? value[0] : value;

  switch (normalized) {
    case "available":
    case "failed":
    case "in-progress":
    case "no-update":
    case "succeeded":
      return normalized;
    default:
      return null;
  }
}

export default function DeviceSettingsOverviewRoute() {
  const device = useRoutedDevice();
  const style = useBoardStyle();
  const router = useRouter();
  const paletteLabels = usePaletteLabelStore(
    (state) => state.labelsByDeviceId[device.id] ?? EMPTY_DEVICE_PALETTE_LABELS,
  );
  const params = useLocalSearchParams<{ proofState?: string | string[] }>();
  const { mode } = useAuth();
  const { factoryResetAndRemove, isRemovingDeviceFromApp, isResettingHistory, removalPhase } = useDeviceActions();
  const firmwareProofState = __DEV__ || mode === "demo" ? normalizeFirmwareProofState(params.proofState) : null;
  const { devices } = useDevices();
  const controlReady = isDeviceControlReady(device);
  // Also offered while a board is added; here for anyone who kept both then.
  const canMoveHabitHere = listReplacementRestoreCandidates(devices, device.id).length > 0;
  const devicePendingRemoval = isDevicePendingRemoval(device);
  const removeActionDisabled = devicePendingRemoval || isRemovingDeviceFromApp;

  function handleFactoryResetAndRemove() {
    if (mode === "demo") {
      showDialog("This is a sample board", "It stays here so you can look around. A board of your own can be removed on this page.");
      return;
    }
    const title = `Remove ${device.name}?`;
    const message = device.isLive
      ? "The board is reset and leaves your account."
      : "The board is offline. It leaves your account now but is not reset: do that on the board before someone else uses it.";
    const confirmLabel = device.isLive ? "Reset and remove" : "Remove board";

    showDialog(title, message, [
      {
        style: "cancel",
        text: "Cancel",
      },
      {
        style: "destructive",
        text: confirmLabel,
        onPress: () => {
          void factoryResetAndRemove(device.id, { reset: device.isLive }).then(
            () => {
              InteractionManager.runAfterInteractions(() => {
                if (router.canGoBack()) {
                  router.back();
                  return;
                }

                router.replace("/");
              });
            },
            (error: unknown) => {
              showProblem(
                "The board wasn’t removed",
                error instanceof Error ? error.message : "Check your connection and try again.",
                error,
              );
            },
          );
        },
      },
    ]);
  }

  const cells = useMemo(() => buildBoardCells(device), [device]);

  return (
    <DeviceSettingsScaffold
      board={(settings) => (
        <BoardPhoto cells={cells} dimmed={!device.isLive} palette={getMergedPalette(settings.draft.paletteId, settings.draft.customPalette)} />
      )}
      device={device}
      headerLeft={() => <StudioBack onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />}
      showHeaderApply={false}
      title={device.name}
    >
      {(settings) => {
        const paletteLabel = getPaletteLabel(
          settings.draft.paletteId,
          paletteLabels[settings.draft.paletteId] ?? settings.summary.appearance.paletteLabel,
        );

        return (
          <>
            {settings.isDirty ? (
              <View style={{ gap: 14 }}>
                <SettingsFieldLabel>You have changes the board doesn’t have yet.</SettingsFieldLabel>
                <View style={{ flexDirection: "row", gap: 10 }}>
                  <View style={{ flex: 1 }}>
                    <Button disabled={settings.isSavingSettings} label="Discard" onPress={() => settings.resetToBase()} tone="secondary" />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Button disabled={!settings.canApply} label="Apply" loading={settings.isSavingSettings} onPress={() => void settings.apply()} />
                  </View>
                </View>
              </View>
            ) : null}

            <SettingsGroup footer={controlReady ? undefined : "History is read only and a new habit can’t start while the board is offline."}>
              <SettingsRow
                onPress={() => router.push(deviceSettingsSectionPath(device.id, "appearance"))}
                title="Appearance"
                trailing={<SettingsSwatchStrip colors={settings.summary.appearance.colors} />}
                value={paletteLabel}
              />
              <SettingsRow
                onPress={() => router.push(deviceSettingsSectionPath(device.id, "routine"))}
                title="Routine"
                value={
                  settings.draft.boardMode === "simple"
                    ? "No goal"
                    : settings.draft.weeklyTarget === 1
                      ? "1 day a week"
                      : `${settings.draft.weeklyTarget} days a week`
                }
              />
              <SettingsRow onPress={() => router.push(deviceHistoryPath(device.id))} title="History" />
              <SettingsRow
                busy={isResettingHistory}
                onPress={controlReady && !isResettingHistory ? () => router.push(deviceResetHistoryPath(device.id)) : undefined}
                title="Start new habit"
              />
            </SettingsGroup>

            <BoardVisibilitySettingsSection deviceId={device.id} />

            {supportsBoardMotion ? (
              <SettingsGroup title="On this iPhone">
                <SettingsSwitchRow detail="Tilt the phone to look around the board on Home." onChange={style.setTilt} title="Tilt effect" value={style.tilt} />
                <SettingsSwitchRow detail="Only on Home, for looks." onChange={style.setGraphite} title="Graphite case" value={style.graphite} />
              </SettingsGroup>
            ) : null}

            <SettingsGroup title="Board">
              <DeviceFirmwareUpdateCard device={device} proofScenario={firmwareProofState} />
              <SettingsRow
                detail={
                  process.env.EXPO_OS === "web"
                    ? "Change the Wi‑Fi over USB."
                    : needsDeviceRecovery(device)
                      ? "This board was reset. Reconnect it to use it again."
                      : isDeviceRecovering(device)
                        ? "Still finishing. Keep the board on Wi‑Fi."
                        : device.isLive
                          ? undefined
                          : "The board is offline."
                }
                onPress={() => router.push(deviceRecoveryPath(device.id))}
                title="Wi‑Fi and recovery"
              />
              {canMoveHabitHere ? (
                <SettingsRow detail="Bring the habit and days of another board to this one." onPress={() => router.push(deviceRestorePath(device.id))} title="Move a habit here" />
              ) : null}
            </SettingsGroup>

            <SettingsGroup
              footer={
                devicePendingRemoval || isRemovingDeviceFromApp
                  ? removalPhase === "sending_reset"
                    ? "Asking the board to reset…"
                    : "Waiting for the board to confirm. If it doesn’t, it is removed anyway."
                  : undefined
              }
            >
              <SettingsRow busy={removeActionDisabled} destructive onPress={removeActionDisabled ? undefined : handleFactoryResetAndRemove} title="Reset and remove this board" />
            </SettingsGroup>
          </>
        );
      }}
    </DeviceSettingsScaffold>
  );
}
