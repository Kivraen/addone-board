import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useAuth } from "@/hooks/use-auth";
import { communityKeys } from "@/hooks/use-community";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import type { CommunityBoard, CommunityPerson } from "@/lib/community/types";
import { boardOf, spacedReads } from "@/lib/people-live";
import { getSupabaseClient } from "@/lib/supabase";

/** Read longer ago than this when the connection (re)opens: something may have been told meanwhile. */
const MISSED_MS = 10_000;

/** The channel's name is fixed, and a name can be used again only once the server has let go of it. */
let leaving: Promise<unknown> = Promise.resolve();

/**
 * Friends' check-ins, and cheers and nudges for me, as they happen. Without it, or when a message is lost,
 * each page still reads on its own. Opened once, by CloudRealtimeProvider.
 */
export function usePeopleLive() {
  const { mode, status, user } = useAuth();
  const queryClient = useQueryClient();
  const userId = mode === "cloud" && status === "signedIn" ? user?.id : undefined;

  useEffect(() => {
    const supabase = getSupabaseClient();
    if (!supabase || !userId) return;

    const refresh = (queryKey: readonly unknown[]) => void queryClient.invalidateQueries({ queryKey }).catch(() => undefined);
    const boards = spacedReads((changed) => {
      refresh(communityKeys.followingBoards(userId));
      // Whoever checked in can't be nudged any more.
      refresh(addOneQueryKeys.nudges(userId));
      const isIn = (list: CommunityBoard[] | undefined) => list?.some(({ boardId }) => changed.has(boardId)) ?? false;
      if (isIn(queryClient.getQueryData<CommunityBoard[]>(communityKeys.followerBoards(userId)))) refresh(communityKeys.followerBoards(userId));
      for (const [key, person] of queryClient.getQueriesData<CommunityPerson | null>({ queryKey: communityKeys.person(userId, "").slice(0, -1) })) {
        if (isIn(person?.publicBoards)) refresh(key);
      }
    });
    const cheers = spacedReads(() => refresh(addOneQueryKeys.cheers(userId)));
    const nudges = spacedReads(() => refresh(addOneQueryKeys.nudges(userId)));

    let channel: ReturnType<typeof supabase.channel> | null = null;
    let isOver = false;
    void leaving
      // A private channel is joined with the sign-in, which has to be there first.
      .then(() => supabase.realtime.setAuth())
      .then(() => {
        if (isOver) return;
        channel = supabase
          .channel(`user:${userId}`, { config: { private: true } })
          .on("broadcast", { event: "board" }, (message) => {
            const board = boardOf(message);
            if (board) boards.tell(board);
          })
          .on("broadcast", { event: "cheer" }, () => cheers.tell("me"))
          .on("broadcast", { event: "nudge" }, () => nudges.tell("me"))
          .subscribe((state) => {
            if (state !== "SUBSCRIBED") return;
            for (const queryKey of [communityKeys.followingBoards(userId), addOneQueryKeys.cheers(userId), addOneQueryKeys.nudges(userId)]) {
              const readAt = queryClient.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
              if (readAt > 0 && Date.now() - readAt > MISSED_MS) refresh(queryKey);
            }
          });
      })
      .catch(() => undefined);

    return () => {
      isOver = true;
      for (const reads of [boards, cheers, nudges]) reads.stop();
      if (channel) leaving = supabase.removeChannel(channel).catch(() => undefined);
    };
  }, [queryClient, userId]);
}
