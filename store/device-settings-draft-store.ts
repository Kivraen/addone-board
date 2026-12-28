import { create } from "zustand";

import {
  buildResolvedPaletteCustom,
  DeviceSettingsDraft,
  EditablePaletteRole,
  areSettingsDraftsEqual,
  createSettingsDraftFromDevice,
  normalizeDraft,
  resetPaletteToPreset,
  resetEditablePaletteRoleToPreset,
  setEditablePaletteRoleColor,
} from "@/lib/device-settings";
import { AddOneDevice } from "@/types/addone";

interface DeviceSettingsDraftState {
  baseDraft: DeviceSettingsDraft | null;
  deviceId: string | null;
  draft: DeviceSettingsDraft | null;
  /** What each board was sent and has not answered yet. */
  sending: Record<string, DeviceSettingsDraft>;
  sourceKey: string | null;
  statusError: string | null;
  statusMessage: string | null;
  clearDraft: () => void;
  endSending: (deviceId: string) => void;
  /** For the next person on this phone: nothing of the last one, not even what is on its way. */
  forgetAll: () => void;
  initializeFromDevice: (device: AddOneDevice, sourceKey: string, minimumGoal?: string) => void;
  /** `sent` is saved now. What was changed since, or on another board, stays unsaved. */
  markCommitted: (deviceId: string, sent: DeviceSettingsDraft, sourceKey?: string | null) => void;
  resetToBase: () => void;
  setColorRole: (role: EditablePaletteRole, color: string) => void;
  resetColorRole: (role: EditablePaletteRole) => void;
  resetPalette: () => void;
  setDraftPatch: (patch: Partial<DeviceSettingsDraft>) => void;
  setPalettePreset: (paletteId: string) => void;
  setStatusError: (value: string | null) => void;
  startSending: (deviceId: string, sent: DeviceSettingsDraft) => void;
  setStatusMessage: (value: string | null) => void;
  syncFromDeviceIfClean: (device: AddOneDevice, sourceKey: string, minimumGoal?: string) => void;
}

/** Changes nobody has sent yet. What is on its way to the board is not among them. */
export function hasUnsentChanges({ baseDraft, deviceId, draft, sending }: Pick<DeviceSettingsDraftState, "baseDraft" | "deviceId" | "draft" | "sending">) {
  if (!baseDraft || !draft || areSettingsDraftsEqual(baseDraft, draft)) return false;
  const sent = deviceId ? sending[deviceId] : undefined;
  return !sent || !areSettingsDraftsEqual(sent, draft);
}

/**
 * Takes this board's unsent changes off the page, and returns what puts them back. They only go
 * back onto the values they were made on: not over something that was changed or saved since.
 */
export function setChangesAside(deviceId: string) {
  const open = useDeviceSettingsDraftStore.getState();
  const unsent = open.deviceId === deviceId && hasUnsentChanges(open) ? open.draft : null;
  const madeOn = open.baseDraft;
  open.resetToBase();
  return () => {
    const now = useDeviceSettingsDraftStore.getState();
    if (!unsent || !madeOn || !now.baseDraft || now.deviceId !== deviceId || hasUnsentChanges(now)) return;
    if (areSettingsDraftsEqual(now.baseDraft, madeOn)) now.setDraftPatch(unsent);
  };
}

/** False once someone signed out: a late answer is then nobody's business here. */
export const isStillSending = (deviceId: string, sent: DeviceSettingsDraft) => useDeviceSettingsDraftStore.getState().sending[deviceId] === sent;

export const useDeviceSettingsDraftStore = create<DeviceSettingsDraftState>((set, get) => ({
  baseDraft: null,
  deviceId: null,
  draft: null,
  sending: {},
  sourceKey: null,
  statusError: null,
  statusMessage: null,
  clearDraft: () =>
    set({
      baseDraft: null,
      deviceId: null,
      draft: null,
      sourceKey: null,
      statusError: null,
      statusMessage: null,
    }),
  endSending: (deviceId) =>
    set(({ sending }) => ({ sending: Object.fromEntries(Object.entries(sending).filter(([id]) => id !== deviceId)) })),
  forgetAll: () => {
    get().clearDraft();
    set({ sending: {} });
  },
  startSending: (deviceId, sent) => set(({ sending }) => ({ sending: { ...sending, [deviceId]: sent } })),
  initializeFromDevice: (device, sourceKey, minimumGoal = "") => {
    const nextDraft = createSettingsDraftFromDevice(device, minimumGoal);
    set({
      baseDraft: nextDraft,
      deviceId: device.id,
      // Opened again before the board has answered: still what was chosen, not the values from before.
      draft: get().sending[device.id] ?? nextDraft,
      sourceKey,
      statusError: null,
      statusMessage: null,
    });
  },
  markCommitted: (deviceId, sent, sourceKey) =>
    set((state) => {
      if (!state.draft || state.deviceId !== deviceId) {
        return {};
      }

      return {
        baseDraft: sent,
        sourceKey: sourceKey ?? state.sourceKey,
        statusError: null,
      };
    }),
  resetToBase: () =>
    set((state) => ({
      draft: state.baseDraft,
      statusError: null,
      statusMessage: null,
    })),
  resetColorRole: (role) =>
    set((state) => {
      if (!state.draft) {
        return {};
      }

      return {
        draft: resetEditablePaletteRoleToPreset(state.draft, role),
        statusError: null,
        statusMessage: null,
      };
    }),
  resetPalette: () =>
    set((state) => {
      if (!state.draft) {
        return {};
      }

      return {
        draft: resetPaletteToPreset(state.draft),
        statusError: null,
        statusMessage: null,
      };
    }),
  setColorRole: (role, color) =>
    set((state) => {
      if (!state.draft) {
        return {};
      }

      return {
        draft: setEditablePaletteRoleColor(state.draft, role, color),
        statusError: null,
        statusMessage: null,
      };
    }),
  setDraftPatch: (patch) =>
    set((state) => ({
      draft: state.draft ? normalizeDraft({ ...state.draft, ...patch }) : state.draft,
      statusError: null,
      statusMessage: null,
    })),
  setPalettePreset: (paletteId) =>
    set((state) => {
      if (!state.draft) {
        return {
          draft: state.draft,
          statusError: null,
          statusMessage: null,
        };
      }

      if (state.draft.paletteId === paletteId) {
        return {
          draft: state.draft,
          statusError: null,
          statusMessage: null,
        };
      }

      const nextCustomPalette = buildResolvedPaletteCustom(paletteId);

      return {
        draft: {
          ...state.draft,
          customPalette: nextCustomPalette,
          paletteId,
        },
        statusError: null,
        statusMessage: null,
      };
    }),
  setStatusError: (value) =>
    set({
      statusError: value,
      statusMessage: value ? null : get().statusMessage,
    }),
  setStatusMessage: (value) =>
    set({
      statusError: value ? null : get().statusError,
      statusMessage: value,
    }),
  syncFromDeviceIfClean: (device, sourceKey, minimumGoal = "") => {
    const state = get();
    if (!state.baseDraft || !state.draft) {
      state.initializeFromDevice(device, sourceKey, minimumGoal);
      return;
    }

    if (state.deviceId !== device.id) {
      if (!hasUnsentChanges(state)) {
        state.initializeFromDevice(device, sourceKey, minimumGoal);
      }
      return;
    }

    if (state.sourceKey === sourceKey) {
      return;
    }

    if (!areSettingsDraftsEqual(state.baseDraft, state.draft)) {
      return;
    }

    state.initializeFromDevice(device, sourceKey, minimumGoal);
  },
}));
