import { useMemo } from "react";

import { useCommunityScope } from "@/hooks/use-community";
import { type PlaceOrder, withAbsent, withoutHome } from "@/lib/community/order";
import { useFriendOrderStore } from "@/store/friend-order";

const NONE: string[] = [];
const NOTHING: PlaceOrder = { ids: NONE, isOn: false };

/** My own order of the people I follow, by their user id. Home and People have one each. `ids` is null while they are sorted automatically. */
export function useFriendOrder(place: "home" | "people") {
  const { scope } = useCommunityScope();
  const mine = useFriendOrderStore((state) => (place === "home" ? state.of[scope]?.home : state.of[scope]));
  const set = useFriendOrderStore((state) => state.set);
  return useMemo(() => {
    const put = (order: PlaceOrder) => {
      const now = useFriendOrderStore.getState().of[scope] ?? NOTHING;
      set(scope, place === "home" ? { ...now, home: order } : { ...now, ...order });
    };
    const saved = mine?.ids ?? NONE;
    return {
      ids: mine?.isOn ? saved : null,
      /** Also while it isn't used. */
      saved,
      /** Everybody on screen, as they stand now. */
      save: (ids: string[]) => put({ ids: withAbsent(ids, saved), isOn: true }),
      turn: (isOn: boolean) => put({ ids: saved, isOn }),
    };
  }, [mine, place, scope, set]);
}

/** Who of the people I follow is not in "Friends this week" on Home. */
export function useNotHome() {
  const { scope } = useCommunityScope();
  const mine = useFriendOrderStore((state) => state.of[scope]);
  const set = useFriendOrderStore((state) => state.set);
  return {
    notHome: mine?.notHome ?? NONE,
    put: (userId: string, isHome: boolean) => {
      // As it is now: "Undo" comes from a moment ago.
      const now = useFriendOrderStore.getState().of[scope];
      set(scope, { ...NOTHING, ...now, notHome: withoutHome(now?.notHome ?? NONE, userId, isHome) });
    },
  };
}
