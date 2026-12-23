import { REALTIME_SUBSCRIBE_STATES, RealtimeChannel } from "@supabase/supabase-js";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useMemo } from "react";

import { useAuth } from "@/hooks/use-auth";
import { communityKeys, useCommunityMe, useCommunityScope, useFollowingBoards } from "@/hooks/use-community";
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
import { demoAvatarUrl } from "@/lib/community/demo-avatars";
import { COMMUNITY_BOARD_REMOVE_MESSAGE, flashPathFor, mergeFollowingBoards } from "@/lib/community/rules";
import type { FollowingBoard } from "@/lib/community/types";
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

// Realtime does the live part; this only catches what it dropped.
const FRIENDS_SELF_HEAL_MS = 30_000;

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

// Linear-congruential generator. Deterministic from a seed — stable
// across app launches — but visually random. Used below to give each
// demo friend a unique, natural-looking week pattern instead of the
// repetitive Mon/Wed/Fri-first fill the earlier code produced.
function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function weekFilledSequential(count: number): boolean[] {
  // CURRENT-week fill: strictly sequential Mon → Sun so nothing lands
  // past today.dayIndex. The stat strip counts Mon/Tue/Wed if today is
  // Thursday — not Mon/Wed/Fri.
  const days = Array<boolean>(7).fill(false);
  const clamped = Math.max(0, Math.min(7, count));
  for (let i = 0; i < clamped; i++) {
    days[i] = true;
  }
  return days;
}

interface BoardDensityProfile {
  seed: number;
  weeklyTarget: number;
  // How many weeks ago the habit started. Determines the board span:
  // cols 1..habitStartedWeeksAgo carry past-week data; cols beyond are
  // pre-habit and read as "untouched" (no fail indicator) because their
  // dateGrid entries are < habitStartedOnLocal and buildBoardCells
  // skips them.
  habitStartedWeeksAgo: number;
  // Probability (0..1) a given past week is a "miss" (below target).
  missProbability: number;
  // On hit weeks, how many days above target the fill can reach.
  // 0 = exactly target, 1 = target or target+1, etc.
  aboveTargetStretch: number;
  currentWeekFilled: number;
}

function generateBoardDays(profile: BoardDensityProfile): boolean[][] {
  // Board-rendering convention (lib/board.ts:67 buildBoardCells):
  //   col === today.weekIndex  → current week, first (today.dayIndex+1)
  //                               rows visible
  //   col  >  today.weekIndex  → past week, full 7-row reveal
  //   col  <  today.weekIndex  → future week, invisible
  // With today.weekIndex = 0, days[0] = current week; days[1..N] = past
  // weeks (most-recent first); days[N+1..20] stays empty.
  const rng = seededRandom(profile.seed);
  const rows: boolean[][] = [];
  rows.push(weekFilledSequential(profile.currentWeekFilled));

  for (let w = 0; w < profile.habitStartedWeeksAgo; w++) {
    const isMiss = rng() < profile.missProbability;
    let count: number;
    if (isMiss) {
      // 1..target-1 days. Leave at least one so the miss week reads as
      // "had an off week" instead of "never even tried".
      const span = Math.max(1, profile.weeklyTarget - 1);
      count = 1 + Math.floor(rng() * span);
    } else {
      // target..target+stretch, capped at 7.
      count = profile.weeklyTarget + Math.floor(rng() * (profile.aboveTargetStretch + 1));
      count = Math.min(count, 7);
    }

    // Fisher-Yates shuffle day indices so WHICH days are filled varies
    // per week (not always Mon first).
    const order = [0, 1, 2, 3, 4, 5, 6];
    for (let i = 6; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }

    const row = Array<boolean>(7).fill(false);
    for (let k = 0; k < count; k++) {
      row[order[k]] = true;
    }
    rows.push(row);
  }

  while (rows.length < 21) {
    rows.push(Array<boolean>(7).fill(false));
  }
  return rows;
}

function countDaysFilled(rows: boolean[][]): number {
  return rows.reduce((sum, row) => sum + row.filter(Boolean).length, 0);
}

function countSuccessfulWeeks(rows: boolean[][], weeklyTarget: number, startIndex: number, endIndex: number): number {
  let count = 0;
  for (let i = startIndex; i < endIndex && i < rows.length; i++) {
    const hits = rows[i].filter(Boolean).length;
    if (hits >= weeklyTarget) count += 1;
  }
  return count;
}

function isoDateAddDays(baseIso: string, offsetDays: number): string {
  const base = new Date(`${baseIso}T00:00:00`);
  base.setDate(base.getDate() + offsetDays);
  return base.toISOString().slice(0, 10);
}

// Build the 21×7 grid of YYYY-MM-DD strings the shared-board rendering
// uses for its "is this cell in the habit era?" skip check. Layout matches
// buildBoardCells' convention: col 0 = current week, col N = N weeks ago.
// Row 0 = Monday, row 6 = Sunday (day indices 0..6).
function buildDateGrid(todayLocal: string, todayDayIndex: number): string[][] {
  const grid: string[][] = [];
  for (let col = 0; col < 21; col++) {
    const colDates: string[] = [];
    for (let row = 0; row < 7; row++) {
      // Offset from today: current-week Monday is at (0, 0) meaning
      // offset = -today.dayIndex. Move forward (row - today.dayIndex)
      // within the week, back (col * 7) for earlier weeks.
      const offset = row - todayDayIndex - col * 7;
      colDates.push(isoDateAddDays(todayLocal, offset));
    }
    grid.push(colDates);
  }
  return grid;
}

function demoSharedBoards(): SharedBoard[] {
  // Three seeded friends so the demo, App Review's reviewer preview included,
  // renders a full Friends tab instead of a lonely single
  // card. Each friend carries a different habit, palette, and a densely
  // populated multi-week history (≈65–70% fill, mostly-successful
  // weeks, one "off" week each) so screenshots look like real social
  // data instead of a fresh board.
  //
  // The pictures are generated and part of the app (lib/community/demo-avatars.ts),
  // so the sample data loads nothing from other hosts and shows no real people.
  const today = new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  // Three density profiles. Seeds are arbitrary stable integers so the
  // same boards render every launch (important for reproducible
  // screenshots + reviewer-preview). Densities deliberately DIFFER so
  // the three cards read as distinct lives — one consistent, one
  // moderate, one in ramp-up — rather than three identical boards with
  // the name swapped.
  const morganProfile: BoardDensityProfile = {
    // Moderate consistency, mid-length history. Target 4, started 10
    // weeks ago → cols 11..20 are pre-habit on her board (untouched).
    seed: 0x4D4F5247, // "MORG"
    weeklyTarget: 4,
    habitStartedWeeksAgo: 10,
    missProbability: 0.22,
    aboveTargetStretch: 1,
    currentWeekFilled: 3,
  };
  const jordanProfile: BoardDensityProfile = {
    // The committed one, longest history. Target 5, started 14 weeks
    // ago → cols 15..20 pre-habit. Rarely misses, often above target.
    seed: 0x4A4F5244, // "JORD"
    weeklyTarget: 5,
    habitStartedWeeksAgo: 14,
    missProbability: 0.08,
    aboveTargetStretch: 1,
    currentWeekFilled: 4,
  };
  const emilyProfile: BoardDensityProfile = {
    // Newest to her habit, shortest history. Target 3, started 6 weeks
    // ago → cols 7..20 pre-habit. Misses more often, rarely exceeds.
    seed: 0x454D494C, // "EMIL"
    weeklyTarget: 3,
    habitStartedWeeksAgo: 6,
    missProbability: 0.30,
    aboveTargetStretch: 1,
    currentWeekFilled: 2,
  };

  const morganDays = generateBoardDays(morganProfile);
  const jordanDays = generateBoardDays(jordanProfile);
  const emilyDays = generateBoardDays(emilyProfile);

  // Today is Thursday (dayIndex 3) — chosen to match the currentWeekFilled
  // values (3 days filled: Mon, Tue, Wed for Morgan and Emily; 4 days
  // Mon–Thu for Jordan). The dateGrid encodes that anchor so buildBoardCells
  // can resolve each cell to a real date and skip cells older than each
  // friend's habit start. todayDayIndex is declared here for reuse across
  // the dateGrid + each friend's habit-started calculation.
  const todayDayIndex = 3;
  const dateGrid = buildDateGrid(today, todayDayIndex);

  // habitStartedOnLocal anchors the per-friend "era". buildBoardCells
  // skips (row, col) cells whose dateGrid[col][row] is older than this,
  // so pre-habit columns never render a weekFail indicator — they read
  // as untouched background, which is exactly what the owner asked for.
  const morganHabitStart = isoDateAddDays(today, -todayDayIndex - morganProfile.habitStartedWeeksAgo * 7);
  const jordanHabitStart = isoDateAddDays(today, -todayDayIndex - jordanProfile.habitStartedWeeksAgo * 7);
  const emilyHabitStart = isoDateAddDays(today, -todayDayIndex - emilyProfile.habitStartedWeeksAgo * 7);

  const boards: SharedBoard[] = [
    {
      celebrationEnabled: true,
      celebrationDwellSeconds: DEFAULT_CELEBRATION_DWELL_SECONDS,
      celebrationTransition: DEFAULT_CELEBRATION_TRANSITION,
      celebrationTransitionSpeed: DEFAULT_CELEBRATION_TRANSITION_SPEED,
      customPalette: {},
      id: "demo-shared-board-1",
      viewerMembershipId: "demo-viewer-membership-1",
      source: "legacy",
      boardId: "board-morgan-1",
      ownerUserId: "demo-morgan",
      ownerName: "Morgan Lee",
      ownerAvatarUrl: demoAvatarUrl("demo-morgan"),
      habitName: "Morning Stretch",
      habitStartedOnLocal: morganHabitStart,
      syncState: "online",
      lastSnapshotAt: nowIso,
      recordedDaysTotal: countDaysFilled(morganDays),
      successfulWeeksTotal: countSuccessfulWeeks(morganDays, morganProfile.weeklyTarget, 1, 1 + morganProfile.habitStartedWeeksAgo),
      weeklyTarget: morganProfile.weeklyTarget,
      weekTargets: null,
      paletteId: "amber",
      days: morganDays,
      dateGrid: dateGrid,
      logicalToday: today,
      today: {
        weekIndex: 0,
        dayIndex: todayDayIndex,
      },
    },
    {
      celebrationEnabled: true,
      celebrationDwellSeconds: DEFAULT_CELEBRATION_DWELL_SECONDS,
      celebrationTransition: DEFAULT_CELEBRATION_TRANSITION,
      celebrationTransitionSpeed: DEFAULT_CELEBRATION_TRANSITION_SPEED,
      customPalette: {},
      id: "demo-shared-board-2",
      viewerMembershipId: "demo-viewer-membership-2",
      source: "legacy",
      boardId: "board-jordan-1",
      ownerUserId: "demo-jordan",
      ownerName: "Jordan Park",
      ownerAvatarUrl: demoAvatarUrl("demo-jordan"),
      habitName: "Evening Run",
      habitStartedOnLocal: jordanHabitStart,
      syncState: "online",
      lastSnapshotAt: nowIso,
      recordedDaysTotal: countDaysFilled(jordanDays),
      successfulWeeksTotal: countSuccessfulWeeks(jordanDays, jordanProfile.weeklyTarget, 1, 1 + jordanProfile.habitStartedWeeksAgo),
      weeklyTarget: jordanProfile.weeklyTarget,
      weekTargets: null,
      paletteId: "ice",
      days: jordanDays,
      dateGrid: dateGrid,
      logicalToday: today,
      today: {
        weekIndex: 0,
        dayIndex: todayDayIndex,
      },
    },
    {
      celebrationEnabled: true,
      celebrationDwellSeconds: DEFAULT_CELEBRATION_DWELL_SECONDS,
      celebrationTransition: DEFAULT_CELEBRATION_TRANSITION,
      celebrationTransitionSpeed: DEFAULT_CELEBRATION_TRANSITION_SPEED,
      customPalette: {},
      id: "demo-shared-board-3",
      viewerMembershipId: "demo-viewer-membership-3",
      source: "legacy",
      boardId: "board-emily-1",
      ownerUserId: "demo-emily",
      ownerName: "Emily Chen",
      ownerAvatarUrl: demoAvatarUrl("demo-emily"),
      habitName: "Read 10 pages",
      habitStartedOnLocal: emilyHabitStart,
      syncState: "online",
      lastSnapshotAt: nowIso,
      recordedDaysTotal: countDaysFilled(emilyDays),
      successfulWeeksTotal: countSuccessfulWeeks(emilyDays, emilyProfile.weeklyTarget, 1, 1 + emilyProfile.habitStartedWeeksAgo),
      weeklyTarget: emilyProfile.weeklyTarget,
      weekTargets: null,
      paletteId: "rose",
      days: emilyDays,
      dateGrid: dateGrid,
      logicalToday: today,
      today: {
        weekIndex: 0,
        dayIndex: todayDayIndex,
      },
    },
  ];
  // These are the demo's share-code friends (lib/community/demo-community.ts
  // marks the same three follows "legacy", with these board ids, so a board
  // never shows twice). Community follows come from the community list.
  return boards;
}

export function formatFriendsError(error: unknown, fallback: string) {
  if (!(error instanceof Error)) {
    return fallback;
  }

  if (/authentication required/i.test(error.message)) {
    return "Sign in again to keep using Friends.";
  }

  return error.message || fallback;
}

/**
 * `live: false` for pages above People: that tab stays mounted and already listens for changes. The
 * channels are shared by name, so a second listener that closes would take the first one's away.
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

      const nextBoards = await fetchSharedBoards(user!.id);
      const previousBoards = queryClient.getQueryData<SharedBoard[]>(viewerBoardsKey) ?? [];
      return reconcileViewerSharedBoards(previousBoards, nextBoards);
    },
    queryKey: viewerBoardsKey,
    refetchInterval: isCloudSignedIn ? FRIENDS_SELF_HEAL_MS : false,
    refetchOnMount: "always",
    refetchOnReconnect: true,
    refetchOnWindowFocus: true,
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
  const followingBoards = useFollowingBoards({ enabled: hasCommunity });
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

    const handleChannelStatus = (scope: string, refetch: () => Promise<void>) => {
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
      void refetchViewerBoards();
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
      .channel(`friends-memberships:${user.id}`)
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
      .subscribe(handleChannelStatus("memberships", refetchViewerBoards));
    channels.push(membershipChannel);

    if (activeDeviceId) {
      const ownerChannel = supabase
        .channel(`friends-owner:${activeDeviceId}`)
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
        .channel(`shared-board:${boardId}`)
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
        .subscribe(handleChannelStatus(`shared-board:${boardId}`, refetchViewerBoards));
      channels.push(boardChannel);
    }

    return () => {
      for (const channel of channels) {
        void supabase.removeChannel(channel);
      }
    };
  }, [activeDeviceId, isCloudSignedIn, live, refetchOwnerSharing, refetchViewerBoards, sharedBoardIds, user?.id]);

  const approveRequestMutation = useMutation({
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
    mutationFn: (params: { deviceId: string; membershipId: string }) => {
      friendsDebugLog("mutation:leave-shared-board:start", params);
      const target = sharedBoards.find((board) => board.viewerMembershipId === params.membershipId);
      if (target?.source === "community" || params.membershipId.startsWith(COMMUNITY_MEMBERSHIP_PREFIX)) {
        // No membership to leave: a community follow ends with unfollow_person, from the person's page.
        return Promise.reject(new Error(COMMUNITY_BOARD_REMOVE_MESSAGE));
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
    mutationFn: async (params) => {
      friendsDebugLog("mutation:set-shared-board-celebration:start", params);
      const target = sharedBoards.find((board) => board.viewerMembershipId === params.membershipId);
      // A community follow: set_follow_flash only (the membership update
      // below cannot reach its row). Demo mode runs the demo backend.
      const isCommunityId = params.membershipId.startsWith(COMMUNITY_MEMBERSHIP_PREFIX);
      if (isCommunityId && !(target && target.boardId)) {
        // Never send a synthetic id or a board id to the membership update.
        throw new Error("This board is no longer in your Following list.");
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
