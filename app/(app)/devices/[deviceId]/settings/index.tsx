import {StudioBack} from "@/components/app/studio-controls";
import { supportsBoardMotion } from "@/components/board/live-board";
import { useBoardStyle } from "@/store/board-style";
import { Switch } from "react-native";

import { useLocalSearchParams, useRouter } from "expo-router";
import { InteractionManager } from "react-native";
import { Alert, Pressable, Text, View } from "react-native";

import { BoardVisibilitySettingsSection } from "@/components/community/board-visibility-settings-row";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { DeviceFirmwareUpdateCard } from "@/components/settings/device-firmware-update-card";
import {
  DeviceSettingsScaffold,
  SettingsDivider,
  SettingsFieldLabel,
  SETTINGS_FIELD_GAP,
  SETTINGS_HEADER_GAP,
  SettingsListSurface,
  SettingsNote,
  SettingsRow,
  SettingsSectionTitle,
  SettingsSurface,
  SettingsSwatchStrip,
} from "@/components/settings/device-settings-scaffold";
import { theme } from "@/constants/theme";
import { useAuth } from "@/hooks/use-auth";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { getPaletteLabel } from "@/lib/device-settings";
import { withAlpha } from "@/lib/color";
import { isDevicePendingRemoval } from "@/lib/device-removal";
import {
  isDeviceControlReady,
  isDeviceRecovering,
  listReplacementRestoreCandidates,
  needsDeviceRecovery,
} from "@/lib/device-recovery";
import {
  deviceHistoryPath,
  deviceRecoveryPath,
  deviceResetHistoryPath,
  deviceRestorePath,
  deviceSettingsSectionPath,
} from "@/lib/device-routes";
import { EMPTY_DEVICE_PALETTE_LABELS, usePaletteLabelStore } from "@/store/palette-label-store";
import { DeviceFirmwareProofScenario } from "@/types/addone";

const OVERVIEW_SECTION_GAP = 12;

function DraftActionButton({
  disabled = false,
  emphasis = "secondary",
  label,
  onPress,
}: {
  disabled?: boolean;
  emphasis?: "primary" | "secondary";
  label: string;
  onPress: () => void;
}) {
  const isPrimary = emphasis === "primary";

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: 40,
        alignItems: "center",
        justifyContent: "center",
        borderRadius: theme.radius.pill,
        borderCurve: "continuous",
        borderWidth: 1,
        borderColor: isPrimary
          ? withAlpha(theme.colors.accentAmber, 0.18)
          : withAlpha(theme.colors.textPrimary, 0.08),
        backgroundColor: isPrimary
          ? withAlpha(theme.colors.accentAmber, 0.1)
          : withAlpha(theme.colors.textPrimary, 0.04),
        opacity: disabled ? 0.45 : 1,
        paddingHorizontal: 14,
      }}
    >
      <Text
        style={{
          color: isPrimary ? theme.colors.accentAmber : theme.colors.textPrimary,
          fontFamily: theme.typography.label.fontFamily,
          fontSize: theme.typography.label.fontSize,
          lineHeight: theme.typography.label.lineHeight,
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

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

  function handleResetHistory() {
    router.push(deviceResetHistoryPath(device.id));
  }

  function handleFactoryResetAndRemove() {
    const title = device.isLive ? "Factory reset and remove?" : "Remove this device from the account?";
    const message = device.isLive
      ? "AddOne will ask the board to factory reset, then remove it from this account. If the board never confirms the reset, AddOne will still clear it from this account automatically."
      : "This board looks offline, broken, or lost. AddOne can still remove it from this account now, but the physical board will not be wiped remotely. If it comes back later, factory-reset it manually before reusing it.";
    const confirmLabel = device.isLive ? "Reset and remove" : "Remove from account";

    Alert.alert(title, message, [
      {
        style: "cancel",
        text: "Cancel",
      },
      {
        style: "destructive",
        text: confirmLabel,
        onPress: () => {
          void factoryResetAndRemove(device.id).then(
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
              Alert.alert(
                "Remove failed",
                error instanceof Error ? error.message : "The board could not be removed from this app.",
              );
            },
          );
        },
      },
    ]);
  }

  return (
    <DeviceSettingsScaffold
      device={device}
      headerLeft={() => <StudioBack onPress={()=>router.canGoBack()?router.back():router.replace("/")}/>}
      showHeaderApply={false}
      title="Board settings"
    >
      {(settings) => {
        const paletteLabel = getPaletteLabel(
          settings.draft.paletteId,
          paletteLabels[settings.draft.paletteId] ?? settings.summary.appearance.paletteLabel,
        );

        return (
          <>
            {settings.isDirty ? (
              <SettingsSurface>
                <View style={{ gap: SETTINGS_HEADER_GAP }}>
                  <SettingsFieldLabel>Unapplied changes</SettingsFieldLabel>
                  <SettingsNote>Apply or discard changes before you leave settings.</SettingsNote>
                </View>
                <View style={{ flexDirection: "row", gap: SETTINGS_FIELD_GAP + 2 }}>
                  <View style={{ flex: 1 }}>
                    <DraftActionButton
                      disabled={settings.isSavingSettings}
                      label="Discard"
                      onPress={() => settings.resetToBase()}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <DraftActionButton
                      disabled={!settings.canApply}
                      emphasis="primary"
                      label={settings.isSavingSettings ? "Applying…" : "Apply"}
                      onPress={() => {
                        void settings.apply();
                      }}
                    />
                  </View>
                </View>
              </SettingsSurface>
            ) : null}

            <View style={{ gap: OVERVIEW_SECTION_GAP }}>
              <SettingsSectionTitle>{device.name}</SettingsSectionTitle>
              <SettingsListSurface>
                <SettingsRow
                  detail={
                    <SettingsNote>{`${paletteLabel} · ${settings.summary.appearance.brightness}`}</SettingsNote>
                  }
                  onPress={() => router.push(deviceSettingsSectionPath(device.id, "appearance"))}
                  title="Appearance"
                  trailing={<SettingsSwatchStrip colors={settings.summary.appearance.colors} />}
                />
                <SettingsDivider />
                <SettingsRow
                  detail={settings.summary.routine}
                  onPress={() => router.push(deviceSettingsSectionPath(device.id, "routine"))}
                  title="Routine"
                />
                <SettingsDivider />
                <SettingsRow
                  detail={controlReady ? "Review or correct past check-ins" : "Read only while the board reconnects."}
                  onPress={() => router.push(deviceHistoryPath(device.id))}
                  title="History"
                />
                <SettingsDivider />
                <SettingsRow
                  detail={
                    controlReady
                      ? isResettingHistory
                        ? "Starting a new habit…"
                        : "Clear the board and start fresh on this device."
                      : "Starting a new habit is only available while the board is online and ready."
                  }
                  onPress={controlReady && !isResettingHistory ? handleResetHistory : undefined}
                  title="Start new habit"
                />
              </SettingsListSurface>
            </View>

            <BoardVisibilitySettingsSection deviceId={device.id} />

            {supportsBoardMotion && (
              <View style={{ gap: OVERVIEW_SECTION_GAP }}>
                <SettingsSectionTitle>On this iPhone</SettingsSectionTitle>
                <SettingsListSurface>
                  <SettingsRow
                    title="Tilt effect"
                    detail="Move your phone to shift the view on Home."
                    trailing={
                      <Switch trackColor={{ true: theme.colors.accentSuccess }} accessibilityLabel="Tilt effect" value={style.tilt} onValueChange={style.setTilt} />
                    }
                  />
                  <SettingsDivider />
                  <SettingsRow
                    title="Graphite case"
                    detail="Change the case shown on Home."
                    trailing={
                      <Switch
                        trackColor={{ true: theme.colors.accentSuccess }}
                        accessibilityLabel="Graphite case"
                        value={style.graphite}
                        onValueChange={style.setGraphite}
                      />
                    }
                  />
                </SettingsListSurface>
              </View>
            )}

            <View style={{ gap: OVERVIEW_SECTION_GAP }}>
              <SettingsSectionTitle>Firmware</SettingsSectionTitle>
              <DeviceFirmwareUpdateCard device={device} proofScenario={firmwareProofState} />
            </View>

            <View style={{ gap: OVERVIEW_SECTION_GAP }}>
              <SettingsSectionTitle>Device</SettingsSectionTitle>
              <SettingsListSurface>
                <SettingsRow
                  detail={
                    process.env.EXPO_OS === "web"
                      ? "Change the Wi‑Fi or bring the board back online over USB."
                      : needsDeviceRecovery(device)
                      ? "This board was reset or lost its state. Reconnect it before using controls."
                      : isDeviceRecovering(device)
                        ? "Recovery is still finishing. Keep the board on Wi‑Fi until it settles."
                        : device.isLive
                          ? "Use recovery Wi‑Fi when reconnection is needed"
                          : "Reconnect this board with recovery Wi‑Fi"
                  }
                  onPress={() => router.push(deviceRecoveryPath(device.id))}
                  title="Recovery"
                />
                {canMoveHabitHere ? (
                  <>
                    <SettingsDivider />
                    <SettingsRow
                      detail="Replacing another board? Bring its habit and days to this one."
                      onPress={() => router.push(deviceRestorePath(device.id))}
                      title="Move a habit here"
                    />
                  </>
                ) : null}
                <SettingsDivider />
                <SettingsRow
                  detail={
                    devicePendingRemoval || isRemovingDeviceFromApp
                      ? removalPhase === "sending_reset"
                        ? "Sending the reset request to the board…"
                        : removalPhase === "waiting_for_board"
                          ? "Waiting for the board to confirm its reset. If it never does, AddOne will still remove it from this account."
                          : "Waiting for this board to finish leaving the account."
                      : device.isLive
                        ? "Use this when the board is leaving this account. AddOne asks it to factory reset, then removes it from the app."
                        : "Use this when the board is offline, broken, or lost. AddOne removes it from the account now, but the physical board is not wiped remotely."
                  }
                  onPress={!removeActionDisabled ? handleFactoryResetAndRemove : undefined}
                  title="Factory reset and remove"
                />
              </SettingsListSurface>
            </View>
          </>
        );
      }}
    </DeviceSettingsScaffold>
  );
}
