import { useEffect, useMemo, useState } from "react";

import { useDeviceActions } from "@/hooks/use-devices";
import {
  DeviceSettingsDraft,
  areSettingsDraftsEqual,
  buildDraftSummary,
  buildSettingsPatchFromDraft,
  createSettingsDraftFromDevice,
  getDraftPalette,
  normalizeDraft,
  validateSettingsDraft,
} from "@/lib/device-settings";
import { resolveBoardMode, resolveCurrentWeekTarget } from "@/lib/board";
import { isDeviceControlReady } from "@/lib/device-recovery";
import { normalizeHabitNameForSave, normalizeMinimumGoalForSave } from "@/lib/habit-details";
import { useDeviceSettingsDraftStore } from "@/store/device-settings-draft-store";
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
    draft,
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
    sourceKey,
    statusError,
    statusMessage,
    syncFromDeviceIfClean,
  } = useDeviceSettingsDraftStore();
  const currentMinimumGoal = device.dailyMinimum;
  const currentSourceKey = deviceSettingsSourceKey(device, currentMinimumGoal);

  useEffect(() => {
    if (!draft || !baseDraft) {
      initializeFromDevice(device, currentSourceKey, currentMinimumGoal);
      return;
    }

    syncFromDeviceIfClean(device, currentSourceKey, currentMinimumGoal);
  }, [baseDraft, currentMinimumGoal, currentSourceKey, device, draft, initializeFromDevice, syncFromDeviceIfClean]);

  const resolvedBaseDraft = baseDraft ?? createSettingsDraftFromDevice(device, currentMinimumGoal);
  const resolvedDraft = draft ?? resolvedBaseDraft;
  const validation = useMemo(() => validateSettingsDraft(resolvedDraft), [resolvedDraft]);
  const patch = useMemo(
    () => buildSettingsPatchFromDraft(resolvedBaseDraft, resolvedDraft),
    [resolvedBaseDraft, resolvedDraft],
  );
  const minimumGoalDirty = normalizeMinimumGoalForSave(resolvedBaseDraft.minimumGoal) !== normalizeMinimumGoalForSave(resolvedDraft.minimumGoal);
  const habitNameDirty = normalizeHabitNameForSave(resolvedBaseDraft.habitName) !== normalizeHabitNameForSave(resolvedDraft.habitName);
  const boardModeDirty = (resolvedBaseDraft.boardMode ?? "goal") !== (resolvedDraft.boardMode ?? "goal");
  // In Simple the goal number is only remembered; changing it alone sends nothing the board shows.
  const weeklyTargetDirty =
    resolvedBaseDraft.weeklyTarget !== resolvedDraft.weeklyTarget && (resolvedDraft.boardMode !== "simple" || boardModeDirty);
  const habitMetadataDirty =
    minimumGoalDirty ||
    habitNameDirty ||
    boardModeDirty ||
    weeklyTargetDirty;
  const isDirty = !areSettingsDraftsEqual(resolvedBaseDraft, resolvedDraft);
  const saveInFlight = isSavingSettings || isApplyingDraft;
  const previewPalette = useMemo(() => getDraftPalette(resolvedDraft), [resolvedDraft]);
  const summary = useMemo(() => buildDraftSummary(resolvedDraft), [resolvedDraft]);
  const requiresLiveConfirmation = !!patch || habitNameDirty || weeklyTargetDirty || boardModeDirty;
  const canApply =
    validation.isValid &&
    !saveInFlight &&
    (requiresLiveConfirmation ? isDeviceControlReady(device) : habitMetadataDirty);

  const apply = async () => {
    if (!patch && !habitMetadataDirty) {
      return false;
    }

    setIsApplyingDraft(true);
    try {
      setStatusError(null);
      setStatusMessage(null);
      await saveSettingsDraft({
        dailyMinimum: resolvedDraft.minimumGoal,
        deviceId: device.id,
        habitName: normalizeHabitNameForSave(resolvedDraft.habitName),
        settingsPatch: patch,
        weeklyTarget: resolvedDraft.weeklyTarget,
        boardMode: resolvedDraft.boardMode,
      });
      markCommitted(currentSourceKey);
      if (patch?.palette_custom !== undefined || patch?.palette_preset !== undefined) {
        rememberAppliedPalette(resolvedDraft);
      }
      return true;
    } catch (error) {
      setStatusError(error instanceof Error ? error.message : "Failed to apply settings.");
      return false;
    } finally {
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
    patch,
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
