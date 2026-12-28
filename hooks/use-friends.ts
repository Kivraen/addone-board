import { REALTIME_SUBSCRIBE_STATES, RealtimeChannel } from "@supabase/supabase-js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo } from "react";

import { useAuth } from "@/hooks/use-auth";
import { coalesce } from "@/lib/coalesce";
import { communityKeys, useCommunityMe, useCommunityScope, useFollowingBoards, usePeopleGate } from "@/hooks/use-community";
import { useDevices } from "@/hooks/use-devices";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import {
  DEFAULT_CELEBRATION_DWELL_SECONDS,
  DEFAULT_CELEBRATION_TRANSITION,
  DEFAULT_CELEBRATION_TRANSITION_SPEED,
} from "@/lib/celebration-transitions";
import {
  reconcileViewerSharedBoards,
  removePendingRequestFromOwnerSharing,
  removeViewerBoardByMembershipId,
  removeViewerFromOwnerSharing,
} from "@/lib/friends-state";
import { COMMUNITY_MEMBERSHIP_PREFIX, followingBoardEntity } from "@/lib/community/board-entity";
import { demoSharedBoards } from "@/lib/community/demo-friends";
import { COMMUNITY_BOARD_REMOVE_MESSAGE, flashPathFor, mergeFollowingBoards } from "@/lib/community/rules";
import type { FollowingBoard } from "@/lib/community/types";
import { PlainError, plainProblem } from "@/lib/device-command-messages";
import { NoAnswerError, withReadLimit } from "@/lib/read-limit";
import { getSupabaseClient } from "@/lib/supabase";
import {
  approveDeviceViewRequest,
  fetchDeviceSharing,
  fetchSharedBoards,
  leaveSharedBoard as leaveSharedBoardFromRepository,
  rejectDeviceViewRequest,
  setSharedBoardCelebrationPreferences as setSharedBoardCelebrationPreferencesFromRepository,
  revokeDeviceViewerMembership,
} from "@/lib/supabase/addone-repository";
import { DeviceSharingState, SharedBoard } from "@/types/addone";

// Realtime does the live part, and coming back to the app or to People reads again: this only catches what it dropped.
const FRIENDS_SELF_HEAL_MS = 5 * 60_000;
const SAME_CHANGE_MS = 100;

// More than one part of the app can listen, and a removed channel lingers under its name until
// the server confirms. So every run opens channels under names of its own: the realtime library
// hands back the open channel for a known name, and throws when a listener is added to it.
let listenerRuns = 0;

const EMPTY_OWNER_SHARING_STATE: DeviceSharingState = {
  code: null,
  pendingRequests: [],
  viewers: [],
};

function friendsDebugLog(event: string, payload?: Record<string, unknown>) {
  if (!__DEV__) {
    return;
  }

  console.info(`[friends] ${event}`, payload ?? {});
}

function assertRevokedMembership(result: { id?: string; status?: string | null } | null | undefined, message: string) {
  if (result?.status === undefined || result?.status === null) {
    return result;
  }

  if (result.status !== "revoked") {
    throw new Error(message);
  }

  return result;
}

export function formatFriendsError(error: unknown, fallback: string) {
  if (error instanceof Error && /authentication required/i.test(error.message)) {
    return "Sign in again to see People.";
  }

  return plainProblem(error, fallback);
}

/**
 * `live: false` for People and the pages above it: the number on the tab bar (`usePeopleBadge`) is
 * always there and already listens for changes, so they would only open the same channels a second time.
 */
export function useFriends({ live = true }: { live?: boolean } = {}) {
  const { activeDeviceId, isLoading: isLoadingDevices } = useDevices();
  const { mode, status, user } = useAuth();
  const queryClient = useQueryClient();
  const isCloudSignedIn = mode === "cloud" && status === "signedIn" && !!user?.id;
  // The demo must not reuse a signed-in user's cached boards or sharing data.
  const sample = mode === "demo";
  const ownerSharingKey = useMemo(
    () => sample ? ["sample-sharing", activeDeviceId] : addOneQueryKeys.ownerSharing(activeDeviceId),
    [sample, activeDeviceId],
  );
  const viewerBoardsKey = useMemo(
    () => sample ? ["sample-boards"] : addOneQueryKeys.viewerSharedBoards(user?.id),
    [sample, user?.id],
  );
  const isResolvingOwnerSharingScope =
    mode !== "demo" && isCloudSignedIn && isLoadingDevices && !activeDeviceId;

  const viewerBoardsQuery = useQuery({
    enabled: mode === "demo" || isCloudSignedIn,
    queryFn: async () => {
      if (mode === "demo") {
        // What was changed in the sample stays until it is left.
        return queryClient.getQueryData<SharedBoard[]>(viewerBoardsKey) ?? demoSharedBoards();
      }

      const nextBoards = await withReadLimit(fetchSharedBoards(user!.id));
      const previousBoards = queryClient.getQueryData<SharedBoard[]>(viewerBoardsKey) ?? [];
      return reconcileViewerSharedBoards(previousBoards, nextBoards);
    },
    queryKey: viewerBoardsKey,
    refetchInterval: isCloudSignedIn ? FRIENDS_SELF_HEAL_MS : false,
    refetchOnMount: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
    retry: (failures, error) => failures < 3 && !(error instanceof NoAnswerError),
  });

  const ownerSharingQuery = useQuery({
    enabled: (mode === "demo" || isCloudSignedIn) && !!activeDeviceId,
    queryFn: async () => {
      if (mode === "demo") {
        return queryClient.getQueryData<DeviceSharingState>(ownerSharingKey) ??
          EMPTY_OWNER_SHARING_STATE;
      }

      return fetchDeviceSharing(activeDeviceId!);
    },
    queryKey: ownerSharingKey,
    refetchInterval: activeDeviceId && isCloudSignedIn ? FRIENDS_SELF_HEAL_MS : false,
    refetchOnMount: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
  });

  const viewerBoards = useMemo(() => viewerBoardsQuery.data ?? [], [viewerBoardsQuery.data]);
  const ownerSharing = ownerSharingQuery.data ?? EMPTY_OWNER_SHARING_STATE;

  // Community follows (round two): not in the shared-board read any more and
  // not live. They come from list_following_boards, polled (the Friends tab
  // asks for the timer), and join the share-code boards in one list.
  const { me: communityMe } = useCommunityMe();
  const { backend: communityBackend, scope: communityScope } = useCommunityScope();
  const hasCommunity = communityMe?.available === true;
  const isPeopleOpen = usePeopleGate().state === "open";
  const followingBoards = useFollowingBoards({ enabled: hasCommunity && isPeopleOpen });
  const communityBoards = useMemo(
    () => followingBoards.boards.flatMap((board) => followingBoardEntity(board) ?? []),
    [followingBoards.boards],
  );
  const sharedBoards = useMemo(
    () =>
      mergeFollowingBoards<SharedBoard>(
        viewerBoards.map((board) => (board.source ? board : { ...board, source: "legacy" as const })),
        hasCommunity ? communityBoards : [],
      ),
    [communityBoards, hasCommunity, viewerBoards],
  );
  const communityBoardsKey = communityKeys.followingBoards(communityScope);
  const sharedBoardIdsSignature = useMemo(() => viewerBoards.map((board) => board.id).sort().join(","), [viewerBoards]);
  const sharedBoardIds = useMemo(
    () => (sharedBoardIdsSignature ? sharedBoardIdsSignature.split(",") : []),
    [sharedBoardIdsSignature],
  );

  // Tab focus must not restart requests already issued by the tab bar or realtime sync.
  const refreshStaleSharing = useCallback(() => {
    if (!isCloudSignedIn || sample) return;
    for (const key of activeDeviceId ? [ownerSharingKey, viewerBoardsKey] : [viewerBoardsKey]) {
      const state = queryClient.getQueryState(key);
      if (state?.fetchStatus === "idle" && (state.error || Date.now() - state.dataUpdatedAt > 15000)) {
        void queryClient.refetchQueries({ queryKey: key, exact: true, type: "active" }, { cancelRefetch: false });
      }
    }
  }, [activeDeviceId, isCloudSignedIn, sample, ownerSharingKey, viewerBoardsKey, queryClient]);

  const refetchOwnerSharing = useCallback(async () => {
    if (!activeDeviceId) {
      return;
    }

    await queryClient.invalidateQueries({ queryKey: ownerSharingKey, refetchType: "none" });
    await queryClient.refetchQueries({ queryKey: ownerSharingKey, type: "active" });
  }, [activeDeviceId, ownerSharingKey, queryClient]);

  // Opening People joins one channel for each board, and each asks for all of them.
  const viewerBoardsChanged = useMemo(() => coalesce(() => {
    queryClient.refetchQueries({ queryKey: viewerBoardsKey, type: "active" }).catch(() => undefined);
  }, SAME_CHANGE_MS), [queryClient, viewerBoardsKey]);

  const refetchViewerBoards = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: viewerBoardsKey, refetchType: "none" });
    await queryClient.refetchQueries({ queryKey: viewerBoardsKey, type: "active" });
  }, [queryClient, viewerBoardsKey]);

  useEffect(() => {
    if (!live || !isCloudSignedIn || !user?.id) {
      return;
    }

    const supabase = getSupabaseClient();
    if (!supabase) {
      return;
    }

    const channels: RealtimeChannel[] = [];
    listenerRuns += 1;
    const instanceId = listenerRuns;

    const handleChannelStatus = (scope: string, refetch: () => unknown) => {
      return (status: REALTIME_SUBSCRIBE_STATES, error?: Error) => {
        friendsDebugLog(`realtime:${scope}`, {
          error: error?.message ?? null,
          status,
        });

        if (status === REALTIME_SUBSCRIBE_STATES.SUBSCRIBED) {
          void refetch();
          return;
        }

        if (
          status === REALTIME_SUBSCRIBE_STATES.CLOSED ||
          status === REALTIME_SUBSCRIBE_STATES.CHANNEL_ERROR ||
          status === REALTIME_SUBSCRIBE_STATES.TIMED_OUT
        ) {
          void refetch();
        }
      };
    };

    const invalidateViewerBoards = () => {
      friendsDebugLog("invalidate:viewer-boards", {
        userId: user.id,
      });
      viewerBoardsChanged();
    };

    const invalidateOwnerSharing = () => {
      if (!activeDeviceId) {
        return;
      }

      friendsDebugLog("invalidate:owner-sharing", {
        deviceId: activeDeviceId,
      });
      void refetchOwnerSharing();
    };

    const membershipChannel = supabase
      .channel(`friends-memberships:${user.id}:${instanceId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          filter: `user_id=eq.${user.id}`,
          schema: "public",
          table: "device_memberships",
        },
        invalidateViewerBoards,
      )
      .subscribe(handleChannelStatus("memberships", () => viewerBoardsChanged()));
    channels.push(membershipChannel);

    if (activeDeviceId) {
      const ownerChannel = supabase
        .channel(`friends-owner:${activeDeviceId}:${instanceId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            filter: `device_id=eq.${activeDeviceId}`,
            schema: "public",
            table: "device_share_codes",
          },
          invalidateOwnerSharing,
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            filter: `device_id=eq.${activeDeviceId}`,
            schema: "public",
            table: "device_share_requests",
          },
          invalidateOwnerSharing,
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            filter: `device_id=eq.${activeDeviceId}`,
            schema: "public",
            table: "device_memberships",
          },
          invalidateOwnerSharing,
        )
        .subscribe(handleChannelStatus("owner", refetchOwnerSharing));
      channels.push(ownerChannel);
    }

    for (const boardId of sharedBoardIds) {
      const boardChannel = supabase
        .channel(`shared-board:${boardId}:${instanceId}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            filter: `id=eq.${boardId}`,
            schema: "public",
            table: "devices",
          },
          invalidateViewerBoards,
        )
        .on(
          "postgres_changes",
          {
            event: "*",
            filter: `device_id=eq.${boardId}`,
            schema: "public",
            table: "device_runtime_snapshots",
          },
          invalidateViewerBoards,
        )
        .subscribe(handleChannelStatus(`shared-board:${boardId}`, () => viewerBoardsChanged()));
      channels.push(boardChannel);
    }

    return () => {
      for (const channel of channels) {
        void supabase.removeChannel(channel);
      }
    };
  }, [activeDeviceId, isCloudSignedIn, live, refetchOwnerSharing, sharedBoardIds, user?.id, viewerBoardsChanged]);

  const approveRequestMutation = useMutation({
    networkMode: "always",
    mutationFn: async (requestId: string) => {
      if (sample) return;
      friendsDebugLog("mutation:approve-request:start", { activeDeviceId, requestId });
      return approveDeviceViewRequest(requestId);
    },
    onSuccess: async (_request, requestId) => {
      friendsDebugLog("mutation:approve-request:success", { requestId });
      queryClient.setQueryData<DeviceSharingState>(ownerSharingKey, (current) =>
        removePendingRequestFromOwnerSharing(current ?? EMPTY_OWNER_SHARING_STATE, requestId),
      );

      await Promise.all([refetchOwnerSharing(), refetchViewerBoards()]);
    },
  });

  const rejectRequestMutation = useMutation({
    networkMode: "always",
    mutationFn: async (requestId: string) => {
      if (sample) return;
      friendsDebugLog("mutation:reject-request:start", { activeDeviceId, requestId });
      return rejectDeviceViewRequest(requestId);
    },
    onSuccess: async (_request, requestId) => {
      friendsDebugLog("mutation:reject-request:success", { requestId });
      queryClient.setQueryData<DeviceSharingState>(ownerSharingKey, (current) =>
        removePendingRequestFromOwnerSharing(current ?? EMPTY_OWNER_SHARING_STATE, requestId),
      );

      await refetchOwnerSharing();
    },
  });

  const revokeViewerMutation = useMutation({
    networkMode: "always",
    mutationFn: async (membershipId: string) => {
      friendsDebugLog("mutation:revoke-viewer:start", {
        activeDeviceId,
        membershipId,
        mode,
      });

      if (mode === "demo") {
        return { id: membershipId };
      }

      if (!activeDeviceId) {
        throw new Error("No owned device connected.");
      }

      const result = await revokeDeviceViewerMembership({
        deviceId: activeDeviceId,
        membershipId,
      });
      friendsDebugLog("mutation:revoke-viewer:resolved", {
        membershipId,
        status: result?.status ?? null,
      });

      return assertRevokedMembership(result, "Viewer removal did not stick on the backend.");
    },
    onSuccess: async (_membership, membershipId) => {
      friendsDebugLog("mutation:revoke-viewer:success", {
        activeDeviceId,
        membershipId,
      });
      queryClient.setQueryData<DeviceSharingState>(ownerSharingKey, (current) =>
        removeViewerFromOwnerSharing(current ?? EMPTY_OWNER_SHARING_STATE, membershipId),
      );
      queryClient.setQueryData<SharedBoard[]>(viewerBoardsKey, (current) =>
        removeViewerBoardByMembershipId(current ?? [], membershipId),
      );

      await Promise.all([refetchOwnerSharing(), refetchViewerBoards()]);
    },
  });

  const leaveSharedBoardMutation = useMutation({
    networkMode: "always",
    mutationFn: (params: { deviceId: string; membershipId: string }) => {
      friendsDebugLog("mutation:leave-shared-board:start", params);
      const target = sharedBoards.find((board) => board.viewerMembershipId === params.membershipId);
      if (target?.source === "community" || params.membershipId.startsWith(COMMUNITY_MEMBERSHIP_PREFIX)) {
        // No membership to leave: a community follow ends with unfollow_person, from the person's page.
        return Promise.reject(new PlainError(COMMUNITY_BOARD_REMOVE_MESSAGE));
      }
      if (mode === "demo") {
        return Promise.resolve({ id: params.membershipId });
      }

      return leaveSharedBoardFromRepository(params).then((result) => {
        friendsDebugLog("mutation:leave-shared-board:resolved", {
          membershipId: params.membershipId,
          status: result?.status ?? null,
        });

        return assertRevokedMembership(result, "Shared board removal did not stick on the backend.");
      });
    },
    onSuccess: async (_membership, params) => {
      friendsDebugLog("mutation:leave-shared-board:success", params);
      queryClient.setQueryData<SharedBoard[]>(viewerBoardsKey, (current) =>
        removeViewerBoardByMembershipId(current ?? [], params.membershipId),
      );

      await refetchViewerBoards();
    },
  });

  const setSharedBoardCelebrationMutation = useMutation<
    {
      celebration_enabled: boolean;
      celebration_dwell_seconds: number;
      celebration_transition: string;
      celebration_transition_speed: string;
      id: string;
    },
    Error,
    {
      deviceId: string;
      enabled?: boolean;
      dwellSeconds?: number;
      membershipId: string;
      transitionSpeed?: SharedBoard["celebrationTransitionSpeed"];
      transition?: SharedBoard["celebrationTransition"];
    },
    { previousBoards: SharedBoard[]; previousCommunity: FollowingBoard[] | null }
  >({
    networkMode: "always",
    mutationFn: async (params) => {
      friendsDebugLog("mutation:set-shared-board-celebration:start", params);
      const target = sharedBoards.find((board) => board.viewerMembershipId === params.membershipId);
      // A community follow: set_follow_flash only (the membership update
      // below cannot reach its row). Demo mode runs the demo backend.
      const isCommunityId = params.membershipId.startsWith(COMMUNITY_MEMBERSHIP_PREFIX);
      if (isCommunityId && !(target && target.boardId)) {
        // Never send a synthetic id or a board id to the membership update.
        throw new PlainError("This board is no longer in your Following list.");
      }
      if (target && flashPathFor(target) === "set_follow_flash" && target.boardId) {
        const enabled = await communityBackend.setFollowFlash({
          boardId: target.boardId,
          enabled: params.enabled,
          transition: params.transition,
          transitionSpeed: params.transitionSpeed,
          dwellSeconds: params.dwellSeconds,
        });
        return {
          celebration_enabled: enabled,
          celebration_dwell_seconds: params.dwellSeconds ?? target.celebrationDwellSeconds,
          celebration_transition: params.transition ?? target.celebrationTransition,
          celebration_transition_speed: params.transitionSpeed ?? target.celebrationTransitionSpeed,
          id: params.membershipId,
        };
      }
      if (mode === "demo") {
        return Promise.resolve({
          celebration_enabled: params.enabled ?? true,
          celebration_dwell_seconds: params.dwellSeconds ?? DEFAULT_CELEBRATION_DWELL_SECONDS,
          celebration_transition: params.transition ?? DEFAULT_CELEBRATION_TRANSITION,
          celebration_transition_speed: params.transitionSpeed ?? DEFAULT_CELEBRATION_TRANSITION_SPEED,
          id: params.membershipId,
        });
      }

      return setSharedBoardCelebrationPreferencesFromRepository(params).then((result) => ({
        celebration_enabled: result.celebration_enabled,
        celebration_dwell_seconds: result.celebration_dwell_seconds,
        celebration_transition: result.celebration_transition,
        celebration_transition_speed: result.celebration_transition_speed,
        id: result.id,
      }));
    },
    onMutate: async (params) => {
      const target = sharedBoards.find((board) => board.viewerMembershipId === params.membershipId);
      if (target && flashPathFor(target) === "set_follow_flash") {
        await queryClient.cancelQueries({ queryKey: communityBoardsKey });
        const previousCommunity = queryClient.getQueryData<FollowingBoard[]>(communityBoardsKey) ?? [];
        queryClient.setQueryData<FollowingBoard[]>(communityBoardsKey, (current) =>
          (current ?? []).map((board) =>
            board.boardId === target.boardId
              ? {
                  ...board,
                  flashEnabled: params.enabled ?? board.flashEnabled,
                  flashTransition: params.transition ?? board.flashTransition,
                  flashTransitionSpeed: params.transitionSpeed ?? board.flashTransitionSpeed,
                  flashDwellSeconds: params.dwellSeconds ?? board.flashDwellSeconds,
                }
              : board,
          ),
        );
        return { previousBoards: [], previousCommunity };
      }

      await queryClient.cancelQueries({ queryKey: viewerBoardsKey });

      const previousBoards = queryClient.getQueryData<SharedBoard[]>(viewerBoardsKey) ?? [];
      queryClient.setQueryData<SharedBoard[]>(viewerBoardsKey, (current) =>
        (current ?? []).map((board) =>
          board.viewerMembershipId === params.membershipId
            ? {
                ...board,
                celebrationDwellSeconds: params.dwellSeconds ?? board.celebrationDwellSeconds,
                celebrationEnabled: params.enabled ?? board.celebrationEnabled,
                celebrationTransition: params.transition ?? board.celebrationTransition,
                celebrationTransitionSpeed: params.transitionSpeed ?? board.celebrationTransitionSpeed,
              }
            : board,
        ),
      );

      return { previousBoards, previousCommunity: null };
    },
    onError: (_error, _params, context) => {
      if (context?.previousCommunity) {
        queryClient.setQueryData<FollowingBoard[]>(communityBoardsKey, context.previousCommunity);
        void queryClient.invalidateQueries({ queryKey: communityBoardsKey });
        return;
      }
      if (context?.previousBoards) {
        queryClient.setQueryData<SharedBoard[]>(viewerBoardsKey, context.previousBoards);
        // Another board's change may have been saved meanwhile.
        void queryClient.invalidateQueries({ queryKey: viewerBoardsKey });
      }
    },
    onSuccess: async (_membership, params) => {
      friendsDebugLog("mutation:set-shared-board-celebration:success", params);
      if (params.membershipId.startsWith(COMMUNITY_MEMBERSHIP_PREFIX)) {
        // The person page reads the same follow.
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: communityBoardsKey }),
          queryClient.invalidateQueries({ queryKey: communityKeys.following(communityScope) }),
        ]);
        return;
      }
      await refetchViewerBoards();
    },
  });

  return {
    approveRequest: approveRequestMutation.mutateAsync,
    hasLoadedOwnerSharing: ownerSharingQuery.dataUpdatedAt > 0,
    hasLoadedSharing: ownerSharingQuery.dataUpdatedAt > 0,
    hasLoadedViewerBoards: viewerBoardsQuery.dataUpdatedAt > 0,
    isApprovingRequest: approveRequestMutation.isPending,
    isFetchingOwnerSharing: ownerSharingQuery.isFetching,
    isFetchingSharedBoards: viewerBoardsQuery.isFetching,
    isFetchingSharing: ownerSharingQuery.isFetching,
    isFetchingViewerBoards: viewerBoardsQuery.isFetching,
    isLeavingSharedBoard: leaveSharedBoardMutation.isPending,
    isLoadingOwnerSharing: isResolvingOwnerSharingScope || (Boolean(activeDeviceId) && ownerSharingQuery.isLoading),
    isLoadingSharedBoards: viewerBoardsQuery.isLoading,
    isLoadingSharing: isResolvingOwnerSharingScope || (Boolean(activeDeviceId) && ownerSharingQuery.isLoading),
    isLoadingViewerBoards: viewerBoardsQuery.isLoading,
    isRefetchErrorOwnerSharing: ownerSharingQuery.isRefetchError,
    isRefetchErrorViewerBoards: viewerBoardsQuery.isRefetchError,
    isRejectingRequest: rejectRequestMutation.isPending,
    isRevokingViewer: revokeViewerMutation.isPending,
    isUpdatingSharedBoardCelebration: setSharedBoardCelebrationMutation.isPending,
    leaveSharedBoard: leaveSharedBoardMutation.mutateAsync,
    ownerSharing,
    ownerSharingError: ownerSharingQuery.error,
    refreshStaleSharing,
    refreshOwnerSharing: refetchOwnerSharing,
    refreshSharedBoards: refetchViewerBoards,
    /** Re-read the community boards (pull to refresh, focus); share-code boards stay live on their own. */
    refreshCommunityBoards: followingBoards.refetch,
    communityBoardsProblem: followingBoards.problem,
    hasLoadedCommunityBoards: followingBoards.hasLoaded,
    communityBoardsUpdatedAt: followingBoards.dataUpdatedAt,
    hasCommunity,
    refreshSharing: refetchOwnerSharing,
    refreshViewerBoards: refetchViewerBoards,
    rejectRequest: rejectRequestMutation.mutateAsync,
    revokeViewer: revokeViewerMutation.mutateAsync,
    setSharedBoardCelebrationEnabled: setSharedBoardCelebrationMutation.mutateAsync,
    sharedBoards,
    sharedBoardsError: viewerBoardsQuery.error,
    sharingError: ownerSharingQuery.error,
    sharingState: ownerSharing,
    viewerSharedBoards: sharedBoards,
    viewerSharedBoardsError: viewerBoardsQuery.error,
  };
}

/** The followed board a page is about, by the membership id in its address. */
export function useFollowedBoard() {
  const { membershipId } = useLocalSearchParams<{ membershipId?: string }>();
  const community = useCommunityMe();
  const { hasCommunity, hasLoadedCommunityBoards, communityBoardsProblem, isLoadingViewerBoards, refreshCommunityBoards, refreshViewerBoards, sharedBoards } = useFriends({ live: false });
  const board = sharedBoards.find((item) => item.viewerMembershipId === membershipId) ?? null;
  // The boards of people I follow come in their own read, after the community answered.
  const isWaitingForCommunity = community.isLoading || (hasCommunity && !hasLoadedCommunityBoards && !communityBoardsProblem);
  return {
    board,
    isLoading: isLoadingViewerBoards || isWaitingForCommunity,
    refresh: () => void Promise.all([refreshViewerBoards(), refreshCommunityBoards()]),
  };
}
