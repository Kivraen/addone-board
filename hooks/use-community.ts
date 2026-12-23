import { type InfiniteData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

import { useAuth } from "@/hooks/use-auth";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import type { CommunityBackend } from "@/lib/community/backend";
import { cloudCommunityBackend } from "@/lib/community/cloud-backend";
import { demoCommunityBackend } from "@/lib/community/demo-backend";
import { DEMO_ME_USER_ID } from "@/lib/community/demo-community";
import {
  classifyCommunityError,
  followingBoardsAfterError,
  FOLLOWED_BOARDS_POLL_MS,
  FOLLOWING_BOARDS_POLL_MS,
  listOrEmpty,
  otherPeoplesBoards,
  recordOrEmpty,
} from "@/lib/community/rules";
import type { SharedBoard } from "@/types/addone";
import type {
  BoardVisibility,
  CommunityBoard,
  CommunityMe,
  EveryoneCursor,
  EveryonePage,
  FollowFlashPatch,
  FollowingBoard,
  ReportReason,
} from "@/lib/community/types";

const COMMUNITY_ROOT = ["addone", "community"] as const;

/** The community backend for this session (cloud or demo) and its cache scope. */
export function useCommunityScope() {
  const { mode, status, user } = useAuth();
  const isDemo = mode === "demo";
  const userId = isDemo ? DEMO_ME_USER_ID : user?.id ?? null;
  const enabled = isDemo || (mode === "cloud" && status === "signedIn" && Boolean(userId));
  const backend: CommunityBackend = isDemo ? demoCommunityBackend : cloudCommunityBackend;
  const scope = isDemo ? "demo" : userId ?? "signed-out";
  return { backend, enabled, scope, userId };
}

export const communityKeys = {
  all: (scope: string) => [...COMMUNITY_ROOT, scope] as const,
  me: (scope: string) => [...COMMUNITY_ROOT, scope, "me"] as const,
  following: (scope: string) => [...COMMUNITY_ROOT, scope, "following"] as const,
  followingBoards: (scope: string) => [...COMMUNITY_ROOT, scope, "following-boards"] as const,
  followers: (scope: string) => [...COMMUNITY_ROOT, scope, "followers"] as const,
  followerBoards: (scope: string) => [...COMMUNITY_ROOT, scope, "follower-boards"] as const,
  boardChoice: (scope: string) => [...COMMUNITY_ROOT, scope, "board-choice"] as const,
  blocked: (scope: string) => [...COMMUNITY_ROOT, scope, "blocked"] as const,
  everyone: (scope: string) => [...COMMUNITY_ROOT, scope, "everyone"] as const,
  boardSearch: (scope: string, query: string) => [...COMMUNITY_ROOT, scope, "board-search", query] as const,
  person: (scope: string, handle: string) => [...COMMUNITY_ROOT, scope, "person", handle] as const,
  visibility: (scope: string, deviceIds: string) => [...COMMUNITY_ROOT, scope, "visibility", deviceIds] as const,
  boardFlash: (scope: string, deviceIds: string) => [...COMMUNITY_ROOT, scope, "board-flash", deviceIds] as const,
};

/** Retries a failed read only when it may work on its own (never a rate limit). */
function shouldRetry(failureCount: number, error: unknown) {
  const problem = classifyCommunityError(error);
  return problem.canRetry && failureCount < 2;
}

export function useCommunityMe() {
  const { backend, enabled, scope, userId } = useCommunityScope();
  const query = useQuery({
    enabled,
    queryKey: communityKeys.me(scope),
    queryFn: () => (backend.fetchMe(userId!)),
    retry: shouldRetry,
    staleTime: 15_000,
  });
  const me: CommunityMe | null = query.data ?? null;
  return {
    me,
    isLoading: enabled && query.isLoading,
    problem: query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
    isDemo: backend.kind === "demo",
  };
}

export function useFollowing(enabledByCaller = true) {
  const { backend, enabled, scope } = useCommunityScope();
  const query = useQuery({
    enabled: enabled && enabledByCaller,
    queryKey: communityKeys.following(scope),
    queryFn: () => backend.listFollowing(),
    retry: shouldRetry,
  });
  return {
    entries: listOrEmpty(query.data),
    isLoaded: query.data !== undefined,
    isLoading: query.isLoading && enabled && enabledByCaller,
    problem: query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
  };
}

/**
 * Community boards I follow (list_following_boards). Not live: read on
 * mount, on focus, on pull to refresh, and every FOLLOWING_BOARDS_POLL_MS
 * while a caller asks to poll (the Friends tab while visible). Past the
 * server's hourly limit the last list stays, silently.
 */
// One shared empty list: a new [] on every render made the Friends tab's
// effects run forever while this query had no data (not joined, or loading).
const NO_FOLLOWING_BOARDS: FollowingBoard[] = [];

export function useFollowingBoards(options: { enabled: boolean; poll?: boolean }) {
  const { backend, enabled, scope } = useCommunityScope();
  const queryClient = useQueryClient();
  const isEnabled = enabled && options.enabled;
  const query = useQuery({
    enabled: isEnabled,
    queryKey: communityKeys.followingBoards(scope),
    queryFn: async () => {
      try {
        return await backend.listFollowingBoards();
      } catch (error) {
        const outcome = followingBoardsAfterError(
          queryClient.getQueryData<FollowingBoard[]>(communityKeys.followingBoards(scope)),
          error,
        );
        if ("keep" in outcome) return outcome.keep;
        throw outcome.fail;
      }
    },
    retry: shouldRetry,
    staleTime: 30_000,
    refetchInterval: options.poll ? FOLLOWED_BOARDS_POLL_MS : false,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  });
  return {
    boards: query.data ?? NO_FOLLOWING_BOARDS,
    hasLoaded: query.dataUpdatedAt > 0,
    isLoading: isEnabled && query.isLoading,
    isFetching: isEnabled && query.isFetching,
    problem: query.error ? classifyCommunityError(query.error) : null,
    dataUpdatedAt: query.dataUpdatedAt,
    refetch: query.refetch,
  };
}

export function useFollowers(enabledByCaller = true) {
  const { backend, enabled, scope } = useCommunityScope();
  const query = useQuery({
    enabled: enabled && enabledByCaller,
    queryKey: communityKeys.followers(scope),
    queryFn: () => backend.listFollowers(),
    refetchInterval: FOLLOWING_BOARDS_POLL_MS,
    retry: shouldRetry,
  });
  return {
    followers: listOrEmpty(query.data),
    isLoaded: query.data !== undefined,
    isLoading: query.isLoading && enabled && enabledByCaller,
    problem: query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
  };
}

/** Boards of the people who follow me, hidden ones too. */
export function useFollowerBoards(enabledByCaller = true) {
  const { backend, enabled, scope } = useCommunityScope();
  const query = useQuery({
    enabled: enabled && enabledByCaller,
    queryKey: communityKeys.followerBoards(scope),
    queryFn: () => backend.listFollowerBoards(),
    refetchInterval: FOLLOWING_BOARDS_POLL_MS,
    retry: shouldRetry,
    staleTime: 30_000,
  });
  return {
    boards: listOrEmpty(query.data),
    failed: query.isError && !query.data,
    isLoading: query.isLoading && enabled && enabledByCaller,
    refetch: query.refetch,
  };
}

/** Whether my boards are shown to everyone, and whether I was asked. Null until known. */
export function useBoardChoice(enabledByCaller = true) {
  const { backend, enabled, scope } = useCommunityScope();
  const query = useQuery({
    enabled: enabled && enabledByCaller,
    queryKey: communityKeys.boardChoice(scope),
    queryFn: () => backend.fetchBoardChoice(),
    retry: shouldRetry,
    staleTime: 60_000,
  });
  return { choice: enabledByCaller ? (query.data ?? null) : null, isLoading: query.isLoading && enabled && enabledByCaller };
}

export function useBlockedPeople(enabledByCaller = true) {
  const { backend, enabled, scope } = useCommunityScope();
  const query = useQuery({
    enabled: enabled && enabledByCaller,
    queryKey: communityKeys.blocked(scope),
    queryFn: () => backend.listBlocked(),
    retry: shouldRetry,
  });
  return {
    blocked: listOrEmpty(query.data),
    isLoading: query.isLoading && enabled && enabledByCaller,
    problem: query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
  };
}

export function useBoardSearch(search: string) {
  const { backend, enabled, scope, userId } = useCommunityScope();
  const query = useQuery({
    enabled,
    queryKey: communityKeys.boardSearch(scope, search.toLowerCase()),
    queryFn: () => backend.searchBoards(search),
    retry: shouldRetry,
    staleTime: 30_000,
  });
  return {
    boards: otherPeoplesBoards(listOrEmpty(query.data), userId),
    isLoading: enabled && query.isLoading,
    problem: query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
  };
}

export function useEveryone(options: { poll: boolean }) {
  const { backend, enabled, scope, userId } = useCommunityScope();
  const query = useInfiniteQuery({
    enabled,
    queryKey: communityKeys.everyone(scope),
    initialPageParam: null as EveryoneCursor | null,
    queryFn: ({ pageParam }) => backend.listEveryone(pageParam),
    getNextPageParam: (lastPage) => lastPage.nextCursor,
    retry: shouldRetry,
    staleTime: 30_000,
    // Every loaded page is read again, and the server allows 200 an hour: only while there are few.
    refetchInterval: (current) => (options.poll && (current.state.data?.pages.length ?? 0) <= 2 ? FOLLOWING_BOARDS_POLL_MS : false),
  });
  const boards = useMemo(() => {
    const seen = new Set<string>();
    return otherPeoplesBoards((query.data?.pages ?? []).flatMap((page) => page.boards), userId).filter((board) => {
      if (seen.has(board.boardId)) return false;
      seen.add(board.boardId);
      return true;
    });
  }, [query.data, userId]);
  return {
    boards,
    isLoading: query.isLoading && enabled,
    isFetchingMore: query.isFetchingNextPage,
    hasMore: Boolean(query.hasNextPage),
    loadMore: () => void query.fetchNextPage(),
    problem: query.error ? classifyCommunityError(query.error) : null,
    loadMoreProblem: query.isFetchNextPageError && query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
  };
}

export function useCommunityPerson(handle: string | null) {
  const { backend, enabled, scope } = useCommunityScope();
  const normalized = (handle ?? "").trim().replace(/^@/, "").toLowerCase();
  const query = useQuery({
    enabled: enabled && Boolean(normalized),
    queryKey: communityKeys.person(scope, normalized),
    queryFn: () => backend.getPerson(normalized),
    retry: shouldRetry,
  });
  return {
    person: query.data ?? null,
    isLoading: enabled && Boolean(normalized) && query.isLoading,
    notFound: query.isSuccess && query.data === null,
    problem: query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
  };
}

export function useBoardVisibility(deviceIds: string[]) {
  const { backend, enabled, scope } = useCommunityScope();
  const key = [...deviceIds].sort().join(",");
  const query = useQuery({
    enabled: enabled && deviceIds.length > 0,
    queryKey: communityKeys.visibility(scope, key),
    queryFn: () => backend.fetchBoardVisibility(deviceIds),
    retry: shouldRetry,
  });
  return {
    byDeviceId: recordOrEmpty(query.data),
    isLoaded: query.data !== undefined,
    isLoading: enabled && deviceIds.length > 0 && query.isLoading,
    problem: query.error ? classifyCommunityError(query.error) : null,
    refetch: query.refetch,
  };
}

/** Per board: "play flashes on this board from people I follow" (devices.flash_for_following); null where the backend has none. */
export function useBoardFlash(deviceIds: string[]) {
  const { backend, enabled, scope } = useCommunityScope();
  const key = [...deviceIds].sort().join(",");
  const query = useQuery({
    enabled: enabled && deviceIds.length > 0,
    queryKey: communityKeys.boardFlash(scope, key),
    queryFn: () => backend.fetchBoardFlash(deviceIds),
    retry: shouldRetry,
  });
  return { byDeviceId: recordOrEmpty(query.data), isLoading: enabled && deviceIds.length > 0 && query.isLoading };
}

type CommunityRead =
  | "me"
  | "following"
  | "following-boards"
  | "followers"
  | "follower-boards"
  | "board-choice"
  | "blocked"
  | "everyone"
  | "person"
  | "visibility"
  | "board-flash"
  | "shared-boards"
  | "profile";

/**
 * Every community write, and the reads it changes. A write refreshes only
 * those (each one spends the reader's hourly budget on the server), and its
 * mutateAsync resolves after they are fresh, so screens show the server's
 * state rather than a guess.
 */
export function useCommunityActions() {
  const { backend, scope, userId } = useCommunityScope();
  const queryClient = useQueryClient();
  const refreshReads = useCallback(
    async (reads: CommunityRead[]) => {
      await Promise.all(
        reads.map((read) => {
          switch (read) {
            case "shared-boards":
              // Share-code follows show as live board cards through the shared-board read.
              return queryClient.invalidateQueries({ queryKey: addOneQueryKeys.viewerSharedBoards(userId) });
            case "profile":
              // Handle and name live on the profile row too (Profile tab).
              return queryClient.invalidateQueries({ queryKey: addOneQueryKeys.profile(userId) });
            default:
              return queryClient.invalidateQueries({ queryKey: [...COMMUNITY_ROOT, scope, read] });
          }
        }),
      );
    },
    [queryClient, scope, userId],
  );
  const refresh = useCallback(() => queryClient.invalidateQueries({ queryKey: communityKeys.all(scope) }), [queryClient, scope]);

  const make = <Input, Output>(
    run: (input: Input) => Promise<Output>,
    reads: CommunityRead[],
    onSuccess?: (input: Input, output: Output) => void,
  ) =>
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useMutation({
      mutationFn: run,
      onSettled: () => refreshReads(reads),
      onSuccess: (output, input) => onSuccess?.(input, output),
    });

  // Everyone keeps its order while it is open: only the buttons change. People I
  // follow come first the next time it is read.
  const markFollowed = (userId: string, isFollowing: boolean) => {
    queryClient.setQueryData<InfiniteData<EveryonePage>>(communityKeys.everyone(scope), (current) =>
      current && {
        ...current,
        pages: current.pages.map((page) => ({
          ...page,
          boards: page.boards.map((board) => (board.ownerUserId === userId ? { ...board, isFollowing } : board)),
        })),
      },
    );
    queryClient.setQueriesData<CommunityBoard[]>({ queryKey: [...COMMUNITY_ROOT, scope, "board-search"] }, (current) =>
      current?.map((board) => (board.ownerUserId === userId ? { ...board, isFollowing } : board)),
    );
    void queryClient.invalidateQueries({ queryKey: communityKeys.everyone(scope), refetchType: "none" });
  };

  // Every board changes at once, and a first "show" gives the person their page.
  const setBoardsShown = make(
    (input: { shown: boolean; displayName: string | null }) => backend.setBoardsShown(input),
    ["board-choice", "me", "profile", "visibility", "everyone"],
  );
  const updateProfile = make(
    (input: { handle?: string | null; displayName?: string | null }) => backend.updateProfile(input),
    ["me", "profile", "person", "everyone"],
  );
  const setVisibility = make(
    (input: { deviceId: string; visibility: BoardVisibility }) => backend.setBoardVisibility(input),
    ["visibility", "everyone"],
  );
  const removeAllFollowers = make((deviceId: string) => backend.removeAllBoardFollowers(deviceId), ["followers", "follower-boards"]);
  const follow = make((userId: string) => backend.follow(userId), ["following", "following-boards", "follower-boards", "person"], (userId) =>
    markFollowed(userId, true),
  );
  // Unfollowing a person ends share-code follows of theirs too.
  const unfollow = make((ownerUserId: string) => backend.unfollow(ownerUserId), [
    "following",
    "following-boards",
    "follower-boards",
    "person",
    "shared-boards",
  ], (ownerUserId) => markFollowed(ownerUserId, false));
  const removeFollower = make((followerUserId: string) => backend.removeFollower(followerUserId), ["followers", "follower-boards"]);
  const setFollowFlash = make((input: FollowFlashPatch) => backend.setFollowFlash(input), ["following", "following-boards", "person"]);
  const setBoardFlash = make(
    (input: { boardId: string; enabled: boolean }) => backend.setBoardFlashForFollowers(input),
    ["board-flash"],
  );
  const block = make((userId: string) => backend.block(userId), [
    "following",
    "followers",
    "follower-boards",
    "blocked",
    "everyone",
    "person",
    "following-boards",
    "shared-boards",
  ], (userId) => {
    // Gone from an open search at once, and the next search asks again.
    const searches = { queryKey: [...COMMUNITY_ROOT, scope, "board-search"] };
    queryClient.setQueriesData<CommunityBoard[]>(searches, (current) => current?.filter((board) => board.ownerUserId !== userId));
    void queryClient.invalidateQueries(searches);
  });
  const unblock = make((userId: string) => backend.unblock(userId), ["blocked", "person", "everyone"]);
  const report = make((input: { userId: string; reason: ReportReason; note: string | null }) => backend.report(input), []);

  return {
    setBoardsShown,
    updateProfile,
    setVisibility,
    removeAllFollowers,
    follow,
    unfollow,
    removeFollower,
    setFollowFlash,
    setBoardFlash,
    block,
    unblock,
    report,
    refresh,
  };
}
