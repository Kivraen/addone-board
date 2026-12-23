import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

type PaletteLabelsByDevice = Record<string, Record<string, string>>;
export const EMPTY_DEVICE_PALETTE_LABELS: Record<string, string> = Object.freeze({});

function normalizePaletteLabel(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

interface PaletteLabelState {
  labelsByDeviceId: PaletteLabelsByDevice;
  setPaletteLabel: (deviceId: string, paletteId: string, label: string, fallbackLabel: string) => void;
}

export const usePaletteLabelStore = create<PaletteLabelState>()(
  persist(
    (set) => ({
      labelsByDeviceId: {},
      setPaletteLabel: (deviceId, paletteId, label, fallbackLabel) =>
        set((state) => {
          const normalized = normalizePaletteLabel(label);
          const fallback = normalizePaletteLabel(fallbackLabel);
          const currentDeviceLabels = state.labelsByDeviceId[deviceId] ?? {};
          const nextDeviceLabels = { ...currentDeviceLabels };

          if (!normalized || normalized.toLowerCase() === fallback.toLowerCase()) {
            delete nextDeviceLabels[paletteId];
          } else {
            nextDeviceLabels[paletteId] = normalized;
          }

          if (Object.keys(nextDeviceLabels).length === 0) {
            const nextLabelsByDeviceId = { ...state.labelsByDeviceId };
            delete nextLabelsByDeviceId[deviceId];
            return { labelsByDeviceId: nextLabelsByDeviceId };
          }

          return {
            labelsByDeviceId: {
              ...state.labelsByDeviceId,
              [deviceId]: nextDeviceLabels,
            },
          };
        }),
    }),
    {
      name: "addone-palette-labels",
      partialize: (state) => ({
        labelsByDeviceId: state.labelsByDeviceId,
      }),
      storage: createJSONStorage(() => AsyncStorage),
    },
  ),
);
