import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

import { useAuth } from "@/hooks/use-auth";
import { sortBoardsByOrder } from "@/lib/friends-state";
import { SharedBoard } from "@/types/addone";

const FRIENDS_BOARD_ORDER_KEY = "addone:friends-board-order";
const NO_ORDER: string[] = [];

async function readOrder(storageKey: string): Promise<string[]> {
  try {
    const parsed = JSON.parse((await AsyncStorage.getItem(storageKey)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : NO_ORDER;
  } catch {
    // Unreadable: the boards keep the order they come in.
    return NO_ORDER;
  }
}

/** The order someone gave the boards they follow, kept on this device. */
export function useFriendsBoardOrder(boards: SharedBoard[]) {
  const { mode, user } = useAuth();
  const queryClient = useQueryClient();
  const storageKey = `${FRIENDS_BOARD_ORDER_KEY}:${mode === "demo" ? "demo" : user?.id ?? "guest"}`;
  const queryKey = useMemo(() => ["friends-board-order", storageKey], [storageKey]);
  const { data } = useQuery({ gcTime: Infinity, networkMode: "always", queryFn: () => readOrder(storageKey), queryKey, retry: false, staleTime: Infinity });

  const orderedBoards = useMemo(() => sortBoardsByOrder(boards, data ?? NO_ORDER), [boards, data]);

  const saveBoardOrder = useCallback(
    async (nextIds: string[]) => {
      queryClient.setQueryData(queryKey, nextIds);
      await AsyncStorage.setItem(storageKey, JSON.stringify(nextIds));
    },
    [queryClient, queryKey, storageKey],
  );

  return {
    /** Before this, the boards may still change places. */
    isLoaded: data !== undefined,
    orderedBoards,
    saveBoardOrder,
  };
}
