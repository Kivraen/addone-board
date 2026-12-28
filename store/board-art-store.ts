import AsyncStorage from "@react-native-async-storage/async-storage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type { ArtRun, ArtSettings } from "@/lib/board-art/after-checkin";
import type { Drawing } from "@/lib/board-art/drawing";

const NONE: Drawing[] = [];
const STORAGE_KEY = "addone.board.drawings";

/**
 * What plays on a board now, as far as this app knows, the sample board's own choice, and what each
 * account drew on this phone.
 * A real board keeps its choice itself and reports it (settings.art).
 */
export const useBoardArtStore = create<{
  /** By account, the newest first. */
  drawings: Record<string, Drawing[] | undefined>;
  /** Drawings deleted or drawn over here: a board that still holds one doesn't bring it back. */
  gone: string[];
  /** Chosen here and not reported by the board yet. */
  pending: Record<string, Partial<ArtSettings> | undefined>;
  runs: Record<string, ArtRun | undefined>;
  sampleSettings: Record<string, Partial<ArtSettings> | undefined>;
  setRun: (deviceId: string, run: ArtRun | null) => void;
  setPending: (deviceId: string, change: Partial<ArtSettings> | null) => void;
  saveSample: (deviceId: string, change: Partial<ArtSettings>) => void;
  /** Puts a drawing first, in place of the one it came from. */
  saveDrawing: (owner: string, drawing: Drawing, replaces: string | null) => void;
  removeDrawing: (owner: string, id: string) => void;
  forgetDrawings: (owner: string) => void;
}>()(
  persist(
    (set) => ({
      drawings: {},
      gone: [],
      pending: {},
      runs: {},
      sampleSettings: {},
      forgetDrawings: (owner) => set((state) => ({ drawings: { ...state.drawings, [owner]: undefined } })),
      removeDrawing: (owner, id) =>
        set((state) => ({
          drawings: { ...state.drawings, [owner]: (state.drawings[owner] ?? NONE).filter((drawing) => drawing.id !== id) },
          gone: [id, ...state.gone].slice(0, 50),
        })),
      saveDrawing: (owner, drawing, replaces) =>
        set((state) => ({
          drawings: { ...state.drawings, [owner]: [drawing, ...(state.drawings[owner] ?? NONE).filter(({ id }) => id !== replaces)] },
          gone: replaces ? [replaces, ...state.gone].slice(0, 50) : state.gone,
        })),
      saveSample: (deviceId, change) =>
        set((state) => ({ sampleSettings: { ...state.sampleSettings, [deviceId]: { ...state.sampleSettings[deviceId], ...change } } })),
      setPending: (deviceId, change) => set((state) => ({ pending: { ...state.pending, [deviceId]: change ?? undefined } })),
      setRun: (deviceId, run) => set((state) => ({ runs: { ...state.runs, [deviceId]: run ?? undefined } })),
    }),
    {
      name: STORAGE_KEY,
      partialize: ({ drawings, gone, sampleSettings }) => ({ drawings, gone, sampleSettings }),
      storage: createJSONStorage(() => AsyncStorage),
      version: 1,
    },
  ),
);

// Two browser tabs share one place: without this, an old tab would write its old drawings over newer ones.
if (process.env.EXPO_OS === "web" && typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) void useBoardArtStore.persist.rehydrate();
  });
  // A page brought back with the browser's Back was asleep and heard nothing.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted) void useBoardArtStore.persist.rehydrate();
  });
}

/** Whose drawings these are: an account's own, or the sample board's. */
export const drawingsOf = (drawings: Record<string, Drawing[] | undefined>, owner: string) => drawings[owner] ?? NONE;
