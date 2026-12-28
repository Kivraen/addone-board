import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export const useBoardStyle = create<{
  tilt: boolean;
  /** Until app 2.3 a dark case for every board. Now each has its own color, and this goes into them once (CaseColorSync). */
  graphite: boolean;
  setTilt: (tilt: boolean) => void;
  forgetGraphite: () => void;
}>()(
  persist(
    (set) => ({
      tilt: true,
      graphite: false,
      setTilt: (tilt) => set({ tilt }),
      forgetGraphite: () => set({ graphite: false }),
    }),
    {
      name: "addone.board.style",
      storage: createJSONStorage(() => AsyncStorage),
      version: 1,
      migrate: (saved) => {
        const old = saved as { tilt?: boolean; graphite?: boolean } | null;
        return { tilt: old?.tilt ?? true, graphite: old?.graphite ?? false };
      },
      partialize: ({ tilt, graphite }) => ({ tilt, graphite }),
    },
  ),
);
