import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { type PlaceOrder, withHomeApart } from "@/lib/community/order";

interface FriendOrder extends PlaceOrder {
  /** Home has an order of its own; the one beside it is that of People. */
  home?: PlaceOrder;
  /** Who isn't on Home. Everybody else is, also someone new. */
  notHome?: string[];
}

/** The orders each account here gave the people it follows, one on Home and one on People, and who of them isn't on Home. Kept on this device, like that of the own boards. */
export const useFriendOrderStore = create<{ forget: (scope: string) => void; of: Record<string, FriendOrder>; set: (scope: string, order: FriendOrder) => void }>()(
  persist(
    (set) => ({
      of: {},
      /** With the account. */
      forget: (scope) => set((state) => ({ of: Object.fromEntries(Object.entries(state.of).filter(([key]) => key !== scope)) })),
      set: (scope, order) => set((state) => ({ of: { ...state.of, [scope]: order } })),
    }),
    {
      name: "addone.friend.order",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ of }) => ({ of }),
      version: 1,
      // App 2.12: one order for both.
      migrate: (kept) => withHomeApart(kept as { of: Record<string, FriendOrder> }),
    },
  ),
);
