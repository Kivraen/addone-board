import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useAuth } from "@/hooks/use-auth";
import { useCheers } from "@/hooks/use-cheers";
import { communityKeys, useCommunityMe, useCommunityScope, useFollowing, useFollowingBoards, usePeopleGate } from "@/hooks/use-community";
import { useFriends } from "@/hooks/use-friends";
import { useLocalDay } from "@/hooks/use-local-day";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { hasCheered } from "@/lib/cheers";
import { handleForSharedBoard } from "@/lib/community/rules";
import { byCheckIn, checkedInToday } from "@/lib/community/today";
import type { SharedBoard } from "@/types/addone";

export interface FriendToCheer {
  board: SharedBoard;
  /** Their page. Null: they have none. */
  handle: string | null;
  userId: string;
}

/** The boards of people I follow with a check-in today, the latest first: all of them, and those I haven't cheered yet. `isShown`: it is on screen, so it is read again every minute. */
export function useFriendsToCheer({ isShown }: { isShown: boolean }): { all: FriendToCheer[]; left: FriendToCheer[] } {
  const { mode } = useAuth();
  const { cheers } = useCheers();
  // Nothing of others before it is answered who sees my board, as in People.
  const { state } = usePeopleGate();
  const hasCommunity = useCommunityMe().me?.available === true && state === "open";
  const { entries } = useFollowing(hasCommunity);
  useFollowingBoards({ enabled: hasCommunity, poll: hasCommunity && isShown ? "slow" : false });
  const day = useLocalDay();
  const { sharedBoards } = useFriends({ live: false });
  const isOn = hasCommunity && cheers.available;
  const all = useMemo(
    () =>
      isOn
        ? byCheckIn(sharedBoards.filter((board) => checkedInToday(board))).flatMap((board) =>
            // Without its id or its day the cheer would be for something else.
            board.ownerUserId && board.boardId && board.logicalToday ? [{ board, handle: board.ownerHandle ?? handleForSharedBoard(board, entries, { matchByName: mode === "demo" }), userId: board.ownerUserId }] : [],
          )
        : [],
    // `day`: yesterday's check-ins leave at midnight, also when nothing new was read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [day, entries, isOn, mode, sharedBoards],
  );
  return { all, left: all.filter(({ board, userId }) => !hasCheered(cheers, userId, board.logicalToday, board.boardId)) };
}

/** Reads again who checked in and who cheered, with a pull on Home. */
export function useRefreshFriendsToCheer() {
  const queryClient = useQueryClient();
  const { mode, user } = useAuth();
  const { scope } = useCommunityScope();
  const cheersOf = mode === "demo" ? "demo" : user?.id;
  return useCallback(async () => {
    await Promise.all([communityKeys.followingBoards(scope), addOneQueryKeys.cheers(cheersOf)].map((queryKey) => queryClient.refetchQueries({ queryKey, type: "active" })));
  }, [cheersOf, queryClient, scope]);
}
