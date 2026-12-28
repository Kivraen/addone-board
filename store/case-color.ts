import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { CaseColor } from "@/lib/case-color";

/** Case colors picked on this device that the account doesn't have yet. They show at once and leave when it does. */
export const useCaseColors = create<{
  waiting: Record<string, CaseColor>;
  pick: (deviceId: string, color: CaseColor) => void;
  arrived: (deviceId: string) => void;
}>()(
  persist(
    (set) => ({
      waiting: {},
      pick: (deviceId, color) => set(({ waiting }) => ({ waiting: { ...waiting, [deviceId]: color } })),
      arrived: (deviceId) => set(({ waiting: { [deviceId]: _, ...waiting } }) => ({ waiting })),
    }),
    { name: "addone.case-colors", partialize: ({ waiting }) => ({ waiting }), storage: createJSONStorage(() => AsyncStorage) },
  ),
);
