import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** The order someone gave their own boards (lib/owned-boards.ts, boardOrderKey), kept on this device. */
export const useBoardOrder = create<{ order: string[]; setOrder: (order: string[]) => void }>()(
  persist(
    (set) => ({
      order: [],
      setOrder: (order) => set({ order }),
    }),
    {
      name: "addone.board.order",
      storage: createJSONStorage(() => AsyncStorage),
      partialize: ({ order }) => ({ order }),
    },
  ),
);
