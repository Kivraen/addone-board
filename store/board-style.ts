import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export const useBoardStyle = create<{
  tilt: boolean;
  graphite: boolean;
  setTilt: (tilt: boolean) => void;
  setGraphite: (graphite: boolean) => void;
}>()(
  persist(
    (set) => ({
      tilt: true,
      graphite: false,
      setTilt: (tilt) => set({ tilt }),
      setGraphite: (graphite) => set({ graphite }),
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
