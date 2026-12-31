import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/** Whether the boards on People are small, two beside each other. Kept on this device. */
export const usePeopleViewStore = create<{ isSmall: boolean; setIsSmall: (isSmall: boolean) => void }>()(
  persist((set) => ({ isSmall: false, setIsSmall: (isSmall) => set({ isSmall }) }), {
    name: "addone.people.view",
    storage: createJSONStorage(() => AsyncStorage),
    partialize: ({ isSmall }) => ({ isSmall }),
  }),
);
