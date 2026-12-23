import { useCallback, useEffect, useMemo } from "react";

import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { DeviceShareRequest } from "@/types/addone";
import {
  buildFriendsRequestNotificationScopeKey,
  useFriendsRequestNotificationStore,
} from "@/store/friends-request-notification-store";

const EMPTY_REQUEST_IDS: string[] = [];

export function useFriendsRequestNotifications(pendingRequests: DeviceShareRequest[]) {
  const { mode, user } = useAuth();
  const { activeDeviceId } = useDevices();
  const pendingRequestIds = useMemo(() => pendingRequests.map((request) => request.id).sort(), [pendingRequests]);
  const pendingRequestIdsSignature = useMemo(() => pendingRequestIds.join(","), [pendingRequestIds]);
  const scopeKey = useMemo(
    () =>
      buildFriendsRequestNotificationScopeKey({
        deviceId: activeDeviceId,
        mode,
        userId: user?.id,
      }),
    [activeDeviceId, mode, user?.id],
  );
  const seenPendingRequestIds = useFriendsRequestNotificationStore(
    (state) => state.seenPendingRequestIdsByScope[scopeKey] ?? EMPTY_REQUEST_IDS,
  );
  const markRequestsSeen = useFriendsRequestNotificationStore((state) => state.markRequestsSeen);
  const reconcilePendingRequests = useFriendsRequestNotificationStore((state) => state.reconcilePendingRequests);

  useEffect(() => {
    reconcilePendingRequests(scopeKey, pendingRequestIdsSignature ? pendingRequestIdsSignature.split(",") : EMPTY_REQUEST_IDS);
  }, [pendingRequestIdsSignature, reconcilePendingRequests, scopeKey]);

  const seenPendingRequestIdSet = useMemo(() => new Set(seenPendingRequestIds), [seenPendingRequestIds]);
  const newPendingRequestIds = useMemo(
    () => pendingRequestIds.filter((requestId) => !seenPendingRequestIdSet.has(requestId)),
    [pendingRequestIds, seenPendingRequestIdSet],
  );
  const newPendingRequestIdsSignature = useMemo(() => newPendingRequestIds.join(","), [newPendingRequestIds]);

  const markNewPendingRequestsSeen = useCallback(() => {
    if (newPendingRequestIds.length === 0) {
      return;
    }

    markRequestsSeen(scopeKey, newPendingRequestIds);
  }, [markRequestsSeen, newPendingRequestIds, scopeKey]);

  return {
    hasNewPendingRequests: newPendingRequestIds.length > 0,
    markNewPendingRequestsSeen,
    newPendingRequestCount: newPendingRequestIds.length,
    newPendingRequestIds,
    newPendingRequestIdsSignature,
  };
}
