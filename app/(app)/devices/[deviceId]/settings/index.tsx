import { useLocalSearchParams, useRouter } from "expo-router";
import { useIsFocused } from "expo-router/react-navigation";
import { type ComponentRef, useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";

import { BoardPhoto } from "@/components/board/board-photo";
import { BoardVisibilityRow } from "@/components/community/board-visibility-settings-row";
import { Segmented } from "@/components/community/community-ui";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import {
  DeviceSettingsScaffold,
  SettingsFieldLabel,
  SettingsGroup,
  SettingsRow,
  SettingsSwatchStrip,
} from "@/components/settings/device-settings-scaffold";
import { BoardMenu } from "@/components/settings/board-menu";
import { GeneralSettings } from "@/components/settings/general-settings";
import { UpdateDot } from "@/components/settings/update-dot";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/use-auth";
import { artTitle, useBoardArt } from "@/hooks/use-board-art";
import { useAppHabitActions, useMoveToBoard } from "@/hooks/use-app-habit";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { useFirmwareView } from "@/hooks/use-firmware-view";
import { useWaitingUpdates } from "@/hooks/use-waiting-updates";
import { useWebUnsavedGuard } from "@/hooks/use-web-unsaved-guard";
import { CASE_COLORS, caseColorName } from "@/lib/case-color";
import { plainProblem } from "@/lib/device-command-messages";
import { buildBoardCells, getMergedPalette } from "@/lib/board";
import { isDeviceControlReady, isDeviceRecovering, listReplacementRestoreCandidates, needsDeviceRecovery } from "@/lib/device-recovery";
import { isDevicePendingRemoval } from "@/lib/device-removal";
import { afterCheckInPath, deviceFirmwarePath, deviceHistoryPath, deviceRecoveryPath, deviceResetHistoryPath, deviceRestorePath, deviceSettingsPath, deviceSettingsSectionPath } from "@/lib/device-routes";
import { showDialog } from "@/lib/dialog";
import { boardLabels } from "@/lib/owned-boards";
import { firmwareProof } from "@/lib/firmware-proof";
import { showProblem } from "@/lib/problem-dialog";
import { whenIdle } from "@/lib/when-idle";
import { useCaseColor } from "@/hooks/use-case-color";
import { hasUnsentChanges, setChangesAside, useDeviceSettingsDraftStore } from "@/store/device-settings-draft-store";
import { useBoardSwitch } from "@/store/board-switch";
import type { AddOneDevice, DeviceFirmwareProofScenario } from "@/types/addone";

/** The version on the board, and what waits for it. */
function FirmwareRow({ device, proofScenario }: { device: AddOneDevice; proofScenario: DeviceFirmwareProofScenario | null }) {
  const router = useRouter();
  const { view } = useFirmwareView(device, proofScenario);
  return (
    <SettingsRow detail={view.short} leading={view.phase === "ready" ? <UpdateDot /> : undefined} onPress={() => router.push(deviceFirmwarePath(device.id))} title="Firmware" value={view.installed} />
  );
}

/** In front, and long enough that the browser has finished the step that led here. */
function useSettledFocus() {
  const focused = useIsFocused();
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!focused) return;
    const timer = setTimeout(() => setSettled(true), 300);
    return () => {
      clearTimeout(timer);
      setSettled(false);
    };
  }, [focused]);
  return focused && settled;
}

export default function DeviceSettingsOverviewRoute() {
  const device = useRoutedDevice();
  const art = useBoardArt(device);
  const caseColor = useCaseColor(device);
  const router = useRouter();
  // Only here: from the pages behind this one, the browser's Back leads here and loses nothing.
  const holdsPage = useDeviceSettingsDraftStore((state) => hasUnsentChanges(state) && state.deviceId === device.id);
  const guardsBrowserBack = useSettledFocus();
  useWebUnsavedGuard(holdsPage && guardsBrowserBack, () => (router.canGoBack() ? router.back() : router.replace("/")));
  const params = useLocalSearchParams<{ proofState?: string | string[] }>();
  const { mode } = useAuth();
  const { factoryResetAndRemove, isRemovingDeviceFromApp, isResettingHistory, removalPhase } = useDeviceActions();
  const firmwareProofState = firmwareProof(params.proofState, mode);
  const { devices, setActiveDevice } = useDevices();
  const updates = useWaitingUpdates();
  const switchRef = useRef<ComponentRef<typeof View>>(null);
  const startSwitch = useBoardSwitch((state) => state.start);
  const [nextBoardId, setNextBoardId] = useState<string | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const [part, setPart] = useState<"board" | "general">("board");
  const controlReady = isDeviceControlReady(device);
  // Also offered while a board is added; here for anyone who kept both then.
  const canMoveHabitHere = !device.inApp && listReplacementRestoreCandidates(devices, device.id).length > 0;
  const { isKeeping, keepInApp } = useAppHabitActions();
  const moveToBoard = useMoveToBoard();
  const devicePendingRemoval = isDevicePendingRemoval(device);
  const removeActionDisabled = devicePendingRemoval || isRemovingDeviceFromApp || isKeeping;

  /** The same page of another board; Home then shows that one too. */
  function openBoard(id: string) {
    setListOpen(false);
    if (id === device.id) return;
    if (!holdsPage) {
      setNextBoardId(id);
      return;
    }
    // The menu is a window of its own: iOS drops a question that comes up while it closes.
    whenIdle(() =>
      showDialog("Discard changes?", device.inApp ? "Your changes aren’t saved yet. Stay and tap Apply to save them." : "The board doesn’t have your changes yet. Stay and tap Apply to send them.", [
        { style: "cancel", text: "Stay" },
        {
          style: "destructive",
          text: "Discard",
          onPress: () => {
            useDeviceSettingsDraftStore.getState().resetToBase();
            setNextBoardId(id);
          },
        },
      ]),
    );
  }

  // Only once nothing holds this page back, or the change of page is refused.
  useEffect(() => {
    if (!nextBoardId || holdsPage) return;
    setNextBoardId(null);
    setActiveDevice(nextBoardId);
    // Once the stack knows that it fades.
    startSwitch();
    requestAnimationFrame(() => router.replace(deviceSettingsPath(nextBoardId)));
  }, [holdsPage, nextBoardId, router, setActiveDevice, startSwitch]);

  const isHere = useRef(false);
  useEffect(() => {
    isHere.current = true;
    return () => {
      isHere.current = false;
    };
  }, []);

  function leave() {
    whenIdle(() => {
      if (router.canGoBack()) {
        router.back();
        return;
      }

      router.replace("/");
    });
  }

  /** The board or the habit goes, so nothing on this page can still be sent to it or asked about. */
  function letGo(send: () => Promise<void>, title: string) {
    const putBack = setChangesAside(device.id);
    void send().then(leave, (error: unknown) => {
      // It stays, and so does what was changed on it, unless the page was left meanwhile.
      if (isHere.current) putBack();
      showProblem(title, plainProblem(error, "Check your connection and try again."), error);
    });
  }

  function handleDeleteHabit() {
    showDialog(`Delete ${device.name}?`, "The habit and all its days are deleted. They can’t be brought back.", [
      { style: "cancel", text: "Cancel" },
      {
        style: "destructive",
        text: "Delete habit",
        onPress: () => letGo(() => factoryResetAndRemove(device.id, { reset: true }), "The habit wasn’t deleted"),
      },
    ]);
  }

  async function handleKeepInApp() {
    await keepInApp(device.id);
    showDialog("Your habit is in the app now", "The board left your account but was not reset. Do that on the board before someone else uses it.");
  }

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

    // The account's only board: its habit doesn't have to go with it.
    const canKeep = devices.length === 1 && device.recordedDaysTotal > 0;

    const keepMessage = device.isLive
      ? "The board leaves your account. Reset it too, or keep the habit and its days in the app."
      : `${message} You can keep the habit and its days in the app. Days the board hasn’t sent yet are lost.`;

    showDialog(title, canKeep ? keepMessage : message, [
      {
        style: "cancel",
        text: "Cancel",
      },
      ...(canKeep ? [{ text: "Keep the habit in the app", onPress: () => letGo(handleKeepInApp, "The habit wasn’t moved") }] : []),
      {
        style: "destructive",
        text: confirmLabel,
        onPress: () => letGo(() => factoryResetAndRemove(device.id, { reset: device.isLive }), "The board wasn’t removed"),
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
      onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))}
      page={part === "general" ? <GeneralSettings /> : undefined}
      showHeaderApply={false}
      title="Settings"
      underTitle={
        <>
          <View collapsable={false} ref={switchRef}>
            <Segmented
              onChange={(next) => {
                setListOpen(next === "board" && part === "board" && !listOpen);
                setPart(next);
              }}
              options={[
                { holdsName: true, label: boardLabels(devices)[device.id] ?? device.name, list: devices.length > 1 ? (listOpen ? "open" : "closed") : undefined, value: "board" },
                { badge: updates, label: "General", value: "general" },
              ]}
              prominent
              value={part}
            />
          </View>
          {listOpen ? <BoardMenu anchor={switchRef} boards={devices} currentId={device.id} onChoose={openBoard} onClose={() => setListOpen(false)} /> : null}
        </>
      }
    >
      {(settings) => {
        return (
          <>
            {settings.isDirty ? (
              <View style={{ gap: 14 }}>
                <SettingsFieldLabel>{device.inApp ? "You have changes that aren’t saved yet." : "You have changes the board doesn’t have yet."}</SettingsFieldLabel>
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

            <SettingsGroup footer={controlReady || device.inApp ? undefined : "A new habit can’t start while the board is offline."} title="Habit">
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
              <BoardVisibilityRow device={device} />
              <SettingsRow
                busy={isResettingHistory}
                onPress={controlReady && !isResettingHistory ? () => router.push(deviceResetHistoryPath(device.id)) : undefined}
                title="Start new habit"
              />
              {canMoveHabitHere ? (
                <SettingsRow detail="Bring the habit and days of another board to this one." onPress={() => router.push(deviceRestorePath(device.id))} title="Move a habit here" />
              ) : null}
            </SettingsGroup>

            <SettingsGroup title="Look">
              <SettingsRow
                onPress={() => router.push(deviceSettingsSectionPath(device.id, "appearance"))}
                title="Colors and brightness"
                trailing={<SettingsSwatchStrip colors={settings.summary.appearance.colors} />}
              />
              <SettingsRow
                onPress={() => router.push(deviceSettingsSectionPath(device.id, "case"))}
                title="Case color"
                trailing={<SettingsSwatchStrip colors={[caseColor ?? CASE_COLORS[0].swatch]} />}
                value={caseColorName(caseColor)}
              />
              {art.supported ? <SettingsRow onPress={() => router.push(afterCheckInPath(device.id))} title="Animations and art" value={artTitle(art.settings)} /> : null}
            </SettingsGroup>

            {device.inApp ? (
              <>
                <SettingsGroup title="Board">
                  <SettingsRow detail="It takes over this habit with all its days." onPress={moveToBoard} title="Set up my board" />
                </SettingsGroup>
                <SettingsGroup>
                  <SettingsRow busy={removeActionDisabled} destructive onPress={removeActionDisabled ? undefined : handleDeleteHabit} title="Delete this habit" />
                </SettingsGroup>
              </>
            ) : (
              <>
                <SettingsGroup title="Board">
                  <FirmwareRow device={device} proofScenario={firmwareProofState} />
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
            )}
          </>
        );
      }}
    </DeviceSettingsScaffold>
  );
}
