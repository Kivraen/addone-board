import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { DeviceOnboardingFlowKind, DeviceRecoveryState, OnboardingRestoreSource, TodayToggleSession } from "@/types/addone";

export type ConnectivityIssuePhase = "checking" | "confirmed";

interface AppUiState {
  activeDeviceId: string | null;
  // R2: the board ID read from the hotspot for this session, so a relaunched
  // app can still bind the session (lib/device-session-binding).
  activeOnboardingBoard: { hardwareUid: string; sessionId: string } | null;
  activeOnboardingClaimToken: string | null;
  activeOnboardingDeviceId: string | null;
  activeOnboardingFlowKind: DeviceOnboardingFlowKind | null;
  activeOnboardingRestoreSource: OnboardingRestoreSource | null;
  activeOnboardingSessionId: string | null;
  // Wall-clock timestamp (ms) of the most recent completed onboarding
  // handoff. Home reads this as a grace window to keep the loader
  // visible for ~2s after the welcome overlay dismisses, preventing
  // a flash of the no-device "Set up my AddOne" state before the
  // devices query refetches and the new device appears.
  lastOnboardingCompletedAt: number | null;
  connectivityIssueByDevice: Record<
      string,
      | {
    lastSeenAt: string | null;
    lastSnapshotAt: string | null;
    lastSyncAt: string | null;
    markedAt: number;
    phase: ConnectivityIssuePhase;
      }
    | undefined
  >;
  hiddenRemovingDeviceIds: Record<string, true | undefined>;
  /** How many setup pages are open: a link can open one over another. */
  openSetupPages: number;
  pendingBoardEditorOpen: boolean;
  todayToggleSessionByDevice: Record<string, TodayToggleSession | undefined>;
  recoveryNeededRevisionByDevice: Record<string, number | undefined>;
  clearBoardEditorOpen: () => void;
  clearConnectivityIssue: (deviceId: string) => void;
  clearHiddenRemovingDevice: (deviceId: string) => void;
  clearOnboardingSession: () => void;
  clearTodayToggleSession: (deviceId: string) => void;
  markTodayToggleSessionAwaitingConfirmation: (deviceId: string) => void;
  markTodayToggleSessionConfirmed: (
    deviceId: string,
    params?: {
      confirmedAt?: number;
    },
  ) => void;
  clearRuntimeConflictRecovery: (deviceId: string) => void;
  hideRemovingDevice: (deviceId: string) => void;
  markConnectivityIssue: (
    deviceId: string,
    params: {
      lastSeenAt: string | null;
      lastSnapshotAt: string | null;
      lastSyncAt: string | null;
      phase?: ConnectivityIssuePhase;
    },
  ) => void;
  markRuntimeConflictRecovery: (deviceId: string, params: { recoveryState?: DeviceRecoveryState; runtimeRevision: number }) => void;
  markOnboardingCompleted: () => void;
  /** For as long as a setup page is open; the answer ends it. */
  openSetupPage: () => () => void;
  requestBoardEditorOpen: () => void;
  setActiveOnboardingBoard: (board: { hardwareUid: string; sessionId: string } | null) => void;
  setActiveOnboardingRestoreSource: (source: OnboardingRestoreSource | null) => void;
  setActiveOnboardingSession: (params: {
    claimToken?: string | null;
    deviceId?: string | null;
    flowKind?: DeviceOnboardingFlowKind | null;
    sessionId: string | null;
  }) => void;
  setActiveDeviceId: (deviceId: string | null) => void;
  setTodayToggleSession: (deviceId: string, session: TodayToggleSession) => void;
}

const PERSISTED_APP_UI_STATE = {
  activeDeviceId: null,
  activeOnboardingBoard: null as { hardwareUid: string; sessionId: string } | null,
  activeOnboardingClaimToken: null,
  activeOnboardingDeviceId: null,
  activeOnboardingFlowKind: null,
  activeOnboardingRestoreSource: null,
  activeOnboardingSessionId: null,
  lastOnboardingCompletedAt: null as number | null,
  recoveryNeededRevisionByDevice: {} as Record<string, number | undefined>,
};

export const useAppUiStore = create<AppUiState>()(
  persist(
    (set) => ({
      ...PERSISTED_APP_UI_STATE,
      connectivityIssueByDevice: {},
      hiddenRemovingDeviceIds: {},
      openSetupPages: 0,
      pendingBoardEditorOpen: false,
      todayToggleSessionByDevice: {},
      openSetupPage: () => {
        set((state) => ({ openSetupPages: state.openSetupPages + 1 }));
        return () => set((state) => ({ openSetupPages: state.openSetupPages - 1 }));
      },
      clearBoardEditorOpen: () =>
        set({
          pendingBoardEditorOpen: false,
        }),
      clearConnectivityIssue: (deviceId) =>
        set((state) => {
          if (!(deviceId in state.connectivityIssueByDevice)) {
            return state;
          }

          const next = { ...state.connectivityIssueByDevice };
          delete next[deviceId];
          return { connectivityIssueByDevice: next };
        }),
      clearHiddenRemovingDevice: (deviceId) =>
        set((state) => {
          if (!(deviceId in state.hiddenRemovingDeviceIds)) {
            return state;
          }

          const next = { ...state.hiddenRemovingDeviceIds };
          delete next[deviceId];
          return { hiddenRemovingDeviceIds: next };
        }),
      clearOnboardingSession: () =>
        set((state) => {
          const onboardingAlreadyClear =
            state.activeOnboardingBoard === null &&
            state.activeOnboardingClaimToken === null &&
            state.activeOnboardingDeviceId === null &&
            state.activeOnboardingFlowKind === null &&
            state.activeOnboardingRestoreSource === null &&
            state.activeOnboardingSessionId === null;

          if (onboardingAlreadyClear) {
            return state;
          }

          return {
            activeOnboardingBoard: null,
            activeOnboardingClaimToken: null,
            activeOnboardingDeviceId: null,
            activeOnboardingFlowKind: null,
            activeOnboardingRestoreSource: null,
            activeOnboardingSessionId: null,
          };
        }),
      clearTodayToggleSession: (deviceId) =>
        set((state) => {
          const next = { ...state.todayToggleSessionByDevice };
          delete next[deviceId];
          return { todayToggleSessionByDevice: next };
        }),
      markTodayToggleSessionAwaitingConfirmation: (deviceId) =>
        set((state) => {
          const current = state.todayToggleSessionByDevice[deviceId];
          if (!current || current.phase === "awaiting_confirmation" || current.phase === "confirmed") {
            return state;
          }

          return {
            todayToggleSessionByDevice: {
              ...state.todayToggleSessionByDevice,
              [deviceId]: {
                ...current,
                phase: "awaiting_confirmation",
              },
            },
          };
        }),
      clearRuntimeConflictRecovery: (deviceId) =>
        set((state) => {
          if (!(deviceId in state.recoveryNeededRevisionByDevice)) {
            return state;
          }

          const next = { ...state.recoveryNeededRevisionByDevice };
          delete next[deviceId];
          return { recoveryNeededRevisionByDevice: next };
        }),
      markConnectivityIssue: (deviceId, params) =>
        set((state) => ({
          connectivityIssueByDevice: {
            ...state.connectivityIssueByDevice,
            [deviceId]: {
              lastSeenAt: params.lastSeenAt,
              lastSnapshotAt: params.lastSnapshotAt,
              lastSyncAt: params.lastSyncAt,
              markedAt: Date.now(),
              phase: params.phase ?? "checking",
            },
          },
        })),
      markTodayToggleSessionConfirmed: (deviceId, params) =>
        set((state) => {
          const current = state.todayToggleSessionByDevice[deviceId];
          if (!current || current.phase === "confirmed") {
            return state;
          }

          return {
            todayToggleSessionByDevice: {
              ...state.todayToggleSessionByDevice,
              [deviceId]: {
                ...current,
                phase: "confirmed",
                confirmedAt: params?.confirmedAt ?? Date.now(),
              },
            },
          };
        }),
      markRuntimeConflictRecovery: (deviceId, params) =>
        set((state) => {
          const nextRevision = Math.max(0, params.runtimeRevision);
          if (state.recoveryNeededRevisionByDevice[deviceId] === nextRevision) {
            return state;
          }

          return {
            recoveryNeededRevisionByDevice: {
              ...state.recoveryNeededRevisionByDevice,
              [deviceId]: nextRevision,
            },
          };
        }),
      hideRemovingDevice: (deviceId) =>
        set((state) => {
          if (state.hiddenRemovingDeviceIds[deviceId]) {
            return state;
          }

          return {
            hiddenRemovingDeviceIds: {
              ...state.hiddenRemovingDeviceIds,
              [deviceId]: true,
            },
          };
        }),
      markOnboardingCompleted: () =>
        set({
          lastOnboardingCompletedAt: Date.now(),
        }),
      requestBoardEditorOpen: () =>
        set({
          pendingBoardEditorOpen: true,
        }),
      setActiveOnboardingBoard: (board) =>
        set((state) => {
          const current = state.activeOnboardingBoard;
          if (current?.hardwareUid === board?.hardwareUid && current?.sessionId === board?.sessionId) {
            return state;
          }

          return { activeOnboardingBoard: board };
        }),
      setActiveOnboardingRestoreSource: (source) =>
        set((state) => {
          if (state.activeOnboardingRestoreSource === source) {
            return state;
          }

          return {
            activeOnboardingRestoreSource: source,
          };
        }),
      setActiveOnboardingSession: ({ claimToken = null, deviceId = null, flowKind = null, sessionId }) =>
        set((state) => {
          if (
            state.activeOnboardingClaimToken === claimToken &&
            state.activeOnboardingDeviceId === deviceId &&
            state.activeOnboardingFlowKind === flowKind &&
            state.activeOnboardingSessionId === sessionId
          ) {
            return state;
          }

          return {
            activeOnboardingBoard: state.activeOnboardingBoard?.sessionId === sessionId ? state.activeOnboardingBoard : null,
            activeOnboardingClaimToken: claimToken,
            activeOnboardingDeviceId: deviceId,
            activeOnboardingFlowKind: flowKind,
            activeOnboardingSessionId: sessionId,
          };
        }),
      setActiveDeviceId: (deviceId) => set({ activeDeviceId: deviceId }),
      setTodayToggleSession: (deviceId, session) =>
        set((state) => ({
          todayToggleSessionByDevice: {
            ...state.todayToggleSessionByDevice,
            [deviceId]: session,
          },
        })),
    }),
    {
      name: "addone-app-ui",
      partialize: (state) => ({
        activeDeviceId: state.activeDeviceId,
        activeOnboardingBoard: state.activeOnboardingBoard,
        activeOnboardingClaimToken: state.activeOnboardingClaimToken,
        activeOnboardingDeviceId: state.activeOnboardingDeviceId,
        activeOnboardingFlowKind: state.activeOnboardingFlowKind,
        activeOnboardingSessionId: state.activeOnboardingSessionId,
        recoveryNeededRevisionByDevice: state.recoveryNeededRevisionByDevice,
      }),
      storage: createJSONStorage(() => AsyncStorage),
    },
  ),
);

export async function resetPersistedAppUiState() {
  useAppUiStore.setState({
    ...PERSISTED_APP_UI_STATE,
    connectivityIssueByDevice: {},
    hiddenRemovingDeviceIds: {},
    pendingBoardEditorOpen: false,
    todayToggleSessionByDevice: {},
    recoveryNeededRevisionByDevice: {},
  });
  await useAppUiStore.persist.clearStorage();
}
