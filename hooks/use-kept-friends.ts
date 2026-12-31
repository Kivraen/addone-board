import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useAuth } from "@/hooks/use-auth";
import { communityKeys, useCommunityMe, useFollowingBoards, usePeopleGate } from "@/hooks/use-community";
import { keptFriends } from "@/lib/kept-friends-storage";
import { failures } from "@/lib/observability";

/**
 * Opens the app with the friends of the last time, and keeps the newest ones for the next time. Once in the app, and
 * before the own boards are read (use-devices.ts): Home appears with those, and friends then stand there already.
 */
export function useKeptFriends() {
  const { mode, status, user } = useAuth();
  const queryClient = useQueryClient();
  const userId = mode === "cloud" && status === "signedIn" ? user?.id : undefined;
  const { me } = useCommunityMe();
  const { choice, state } = usePeopleGate();
  const isOpen = me?.available === true && state === "open";
  // Read from here, so that it doesn't wait for Home to be drawn.
  const { boards, dataUpdatedAt } = useFollowingBoards({ enabled: isOpen });

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    void (async () => {
      const kept = await keptFriends.read(userId);
      if (!kept || cancelled) return;
      // Without the time of an answer: each is asked for as if it weren't there, all three together.
      const isNew = (key: readonly unknown[]) => queryClient.getQueryData(key) === undefined;
      const [boardsKey, choiceKey, meKey] = [communityKeys.followingBoards(userId), communityKeys.boardChoice(userId), communityKeys.me(userId)];
      if (isNew(boardsKey)) queryClient.setQueryData(boardsKey, kept.boards, { updatedAt: 0 });
      if (isNew(choiceKey)) queryClient.setQueryData(choiceKey, kept.choice, { updatedAt: 0 });
      if (isNew(meKey)) queryClient.setQueryData(meKey, kept.me, { updatedAt: 0 });
    })().catch((error) => failures.note(error, "kept friends"));
    return () => {
      cancelled = true;
    };
  }, [queryClient, userId]);

  const isShut = state === "ask" || (me !== null && !me.available);
  useEffect(() => {
    if (!userId) return;
    if (isShut) void keptFriends.forget().catch((error) => failures.note(error, "kept friends"));
    else if (isOpen && choice && me && dataUpdatedAt > 0) void keptFriends.keep(userId, { boards, choice, me }, dataUpdatedAt).catch((error) => failures.note(error, "kept friends"));
  }, [boards, choice, dataUpdatedAt, isOpen, isShut, me, userId]);
}
