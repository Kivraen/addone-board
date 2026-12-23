import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

interface FriendsRequestNotificationState {
  seenPendingRequestIdsByScope: Record<string, string[] | undefined>;
  markRequestsSeen: (scopeKey: string, requestIds: string[]) => void;
  reconcilePendingRequests: (scopeKey: string, pendingRequestIds: string[]) => void;
}

const FRIENDS_REQUEST_NOTIFICATION_STORAGE_KEY = "addone:friends-request-notifications";

function normalizeIds(ids: string[]) {
  return [...new Set(ids.filter(Boolean))].sort();
}

function equalIds(left: string[], right: string[]) {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((value, index) => value === right[index]);
}

export function buildFriendsRequestNotificationScopeKey(params: {
  deviceId?: string | null;
  mode: string;
  userId?: string | null;
}) {
  const audienceKey = params.mode === "demo" ? "demo" : params.userId ?? "guest";
  return `${audienceKey}:${params.deviceId ?? "no-device"}`;
}

export const useFriendsRequestNotificationStore = create<FriendsRequestNotificationState>()(
  persist(
    (set) => ({
      seenPendingRequestIdsByScope: {},
      markRequestsSeen: (scopeKey, requestIds) =>
        set((state) => {
          if (!scopeKey || requestIds.length === 0) {
            return state;
          }

          const currentIds = state.seenPendingRequestIdsByScope[scopeKey] ?? [];
          const nextIds = normalizeIds([...currentIds, ...requestIds]);

          if (equalIds(currentIds, nextIds)) {
            return state;
          }

          return {
            seenPendingRequestIdsByScope: {
              ...state.seenPendingRequestIdsByScope,
              [scopeKey]: nextIds,
            },
          };
        }),
      reconcilePendingRequests: (scopeKey, pendingRequestIds) =>
        set((state) => {
          if (!scopeKey) {
            return state;
          }

          const currentIds = state.seenPendingRequestIdsByScope[scopeKey] ?? [];
          if (currentIds.length === 0 && pendingRequestIds.length > 0) {
            return state;
          }

          const liveIds = new Set(pendingRequestIds);
          const nextIds = currentIds.filter((requestId) => liveIds.has(requestId));

          if (nextIds.length === 0) {
            if (!(scopeKey in state.seenPendingRequestIdsByScope)) {
              return state;
            }

            const nextScopes = { ...state.seenPendingRequestIdsByScope };
            delete nextScopes[scopeKey];
            return { seenPendingRequestIdsByScope: nextScopes };
          }

          if (equalIds(currentIds, nextIds)) {
            return state;
          }

          return {
            seenPendingRequestIdsByScope: {
              ...state.seenPendingRequestIdsByScope,
              [scopeKey]: nextIds,
            },
          };
        }),
    }),
    {
      name: FRIENDS_REQUEST_NOTIFICATION_STORAGE_KEY,
      partialize: (state) => ({
        seenPendingRequestIdsByScope: state.seenPendingRequestIdsByScope,
      }),
      storage: createJSONStorage(() => AsyncStorage),
    },
  ),
);
