import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useAuth } from "@/hooks/use-auth";
import { communityKeys, useCommunityMe, useCommunityScope, useFollowingBoards, usePeopleGate } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { useLocalDay } from "@/hooks/use-local-day";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { byCheckIn } from "@/lib/community/today";
import type { SharedBoard } from "@/types/addone";

/**
 * The boards of the people I follow, the latest check-in first. `isShown`: they are on screen, so they are read again
 * every minute. `readAt` is 0 while they are those of the last time (use-kept-friends.ts).
 */
export function useFriendsBoards({ isShown }: { isShown: boolean }): { friends: SharedBoard[]; readAt: number } {
  // Nothing of others before it is answered who sees my board, as in People.
  const { state } = usePeopleGate();
  const hasCommunity = useCommunityMe().me?.available === true && state === "open";
  const { dataUpdatedAt: readAt } = useFollowingBoards({ enabled: hasCommunity, poll: hasCommunity && isShown ? "slow" : false });
  const day = useLocalDay();
  const { sharedBoards } = useFriends({ live: false });
  const friends = useMemo(
    // Without its id or its day a cheer would be for something else.
    () => (hasCommunity ? byCheckIn(sharedBoards.filter((board) => board.ownerUserId && board.boardId && board.logicalToday)) : []),
    // `day`: yesterday's check-ins leave at midnight, also when nothing new was read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [day, hasCommunity, sharedBoards],
  );
  return { friends, readAt };
}

/** What is there of friends is from the last time, and nobody knows yet what they did since: nothing to cheer or nudge. */
export function useAreFriendsOld() {
  const { boards, hasLoaded } = useFollowingBoards({ enabled: false });
  return boards.length > 0 && !hasLoaded;
}

/** Reads again who checked in and who cheered, with a pull on Home. */
export function useRefreshFriendsBoards() {
  const queryClient = useQueryClient();
  const { mode, user } = useAuth();
  const { scope } = useCommunityScope();
  const cheersOf = mode === "demo" ? "demo" : user?.id;
  return useCallback(async () => {
    await Promise.all([communityKeys.followingBoards(scope), addOneQueryKeys.cheers(cheersOf), addOneQueryKeys.nudges(cheersOf)].map((queryKey) => queryClient.refetchQueries({ queryKey, type: "active" })));
  }, [cheersOf, queryClient, scope]);
}
