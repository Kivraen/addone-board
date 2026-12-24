import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useMemo, useState } from "react";

import { useDeviceActions } from "@/hooks/use-devices";
import {
  DeviceSettingsDraft,
  areSettingsDraftsEqual,
  buildDraftSummary,
  buildSettingsSave,
  createSettingsDraftFromDevice,
  getDraftPalette,
  normalizeDraft,
  validateSettingsDraft,
} from "@/lib/device-settings";
import { resolveBoardMode, resolveCurrentWeekTarget } from "@/lib/board";
import { settingsSaveProblem } from "@/lib/device-command-messages";
import { isDeviceControlReady } from "@/lib/device-recovery";
import { normalizeMinimumGoalForSave } from "@/lib/habit-details";
import { showProblem } from "@/lib/problem-dialog";
import { isStillSending, useDeviceSettingsDraftStore } from "@/store/device-settings-draft-store";
import { usePaletteHistoryStore } from "@/store/palette-history-store";
import { AddOneDevice } from "@/types/addone";

function deviceSettingsSourceKey(device: AddOneDevice, minimumGoal: string) {
  return [
    device.id,
    device.runtimeRevision,
    device.lastSnapshotAt ?? "",
    device.paletteId,
    JSON.stringify(device.customPalette ?? {}),
    device.name,
    resolveBoardMode(device),
    resolveCurrentWeekTarget(device),
    device.timezone,
    device.resetTime,
    device.autoBrightness,
    device.brightness,
    normalizeMinimumGoalForSave(minimumGoal),
  ].join(":");
}

export function useDeviceSettingsDraft(device: AddOneDevice) {
  const { isSavingSettings, saveSettingsDraft } = useDeviceActions();
  const [isApplyingDraft, setIsApplyingDraft] = useState(false);
  const rememberAppliedPalette = usePaletteHistoryStore((state) => state.rememberAppliedPalette);
  const {
    baseDraft,
    clearDraft,
    deviceId: draftDeviceId,
    draft,
    endSending,
    initializeFromDevice,
    markCommitted,
    resetPalette,
    resetToBase,
    setColorRole,
    resetColorRole,
    setDraftPatch,
    setPalettePreset,
    setStatusError,
    setStatusMessage,
    sending,
    sourceKey,
    startSending,
    statusError,
    statusMessage,
    syncFromDeviceIfClean,
  } = useDeviceSettingsDraftStore();
  const currentMinimumGoal = device.dailyMinimum;
  const currentSourceKey = deviceSettingsSourceKey(device, currentMinimumGoal);

  const focused = useIsFocused();

  useEffect(() => {
    // There is one draft: with a second board's settings open over these, it belongs to the page in front.
    if (!focused) return;
    if (!draft || !baseDraft) {
      initializeFromDevice(device, currentSourceKey, currentMinimumGoal);
      return;
    }

    syncFromDeviceIfClean(device, currentSourceKey, currentMinimumGoal);
  }, [baseDraft, currentMinimumGoal, currentSourceKey, device, draft, focused, initializeFromDevice, syncFromDeviceIfClean]);

  // Another board's draft is never shown here, and never sent to this board.
  const isOwnDraft = draftDeviceId === device.id;
  const resolvedBaseDraft = (isOwnDraft ? baseDraft : null) ?? createSettingsDraftFromDevice(device, currentMinimumGoal);
  const resolvedDraft = (isOwnDraft ? draft : null) ?? resolvedBaseDraft;
  const validation = useMemo(() => validateSettingsDraft(resolvedDraft), [resolvedDraft]);
  const save = useMemo(() => buildSettingsSave(resolvedBaseDraft, resolvedDraft), [resolvedBaseDraft, resolvedDraft]);
  const isDirty = !areSettingsDraftsEqual(resolvedBaseDraft, resolvedDraft);
  const saveInFlight = isSavingSettings || isApplyingDraft || !!sending[device.id];
  const previewPalette = useMemo(() => getDraftPalette(resolvedDraft), [resolvedDraft]);
  const summary = useMemo(() => buildDraftSummary(resolvedDraft), [resolvedDraft]);
  const canApply =
    isOwnDraft &&
    validation.isValid &&
    !saveInFlight &&
    !!save &&
    (!save.needsBoard || isDeviceControlReady(device));

  const apply = async () => {
    if (!isOwnDraft || !save) {
      return false;
    }

    setIsApplyingDraft(true);
    startSending(device.id, resolvedDraft);
    try {
      setStatusError(null);
      setStatusMessage(null);
      await saveSettingsDraft({ ...save.values, deviceId: device.id });
      if (!isStillSending(device.id, resolvedDraft)) return true;
      markCommitted(device.id, resolvedDraft, currentSourceKey);
      if (save.values.settingsPatch?.palette_custom !== undefined || save.values.settingsPatch?.palette_preset !== undefined) {
        rememberAppliedPalette(resolvedDraft);
      }
      return true;
    } catch (error) {
      if (!isStillSending(device.id, resolvedDraft)) return false;
      const { deviceId: openDeviceId } = useDeviceSettingsDraftStore.getState();
      if (openDeviceId === device.id) {
        setStatusError(settingsSaveProblem(error, { areChangesKept: true }));
      } else if (openDeviceId) {
        // Another board's settings are open by now: say which board this is about.
        showProblem(`Couldn’t change ${device.name}`, settingsSaveProblem(error, { areChangesKept: false }), error);
      }
      return false;
    } finally {
      if (isStillSending(device.id, resolvedDraft)) endSending(device.id);
      setIsApplyingDraft(false);
    }
  };

  return {
    apply,
    baseDraft: resolvedBaseDraft,
    canApply,
    clearDraft,
    device,
    draft: normalizeDraft(resolvedDraft),
    isDirty,
    isSavingSettings: saveInFlight,
    patch: save?.values.settingsPatch ?? null,
    previewPalette,
    resetPalette,
    resetColorRole,
    resetToBase,
    setColorRole,
    setDraftPatch,
    setPalettePreset,
    setStatusError,
    setStatusMessage,
    sourceKey: sourceKey ?? currentSourceKey,
    statusError,
    statusMessage,
    summary,
    validation,
  };
}

export type ResolvedDeviceSettingsDraft = DeviceSettingsDraft;
