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
  /** By account and board: its collection (mix.ts), also while the board shows something else. */
  collections: Record<string, Record<string, string | undefined> | undefined>;
  keepCollection: (owner: string, deviceId: string, mix: string) => void;
  /** By account, the newest first. */
  drawings: Record<string, Drawing[] | undefined>;
  /** Drawings deleted or drawn over here: a board that still holds one doesn't bring it back. */
  gone: string[];
  /** The colors each account made for drawing, the newest first. */
  ownColors: Record<string, readonly string[] | undefined>;
  /** Chosen here and not reported by the board yet. */
  pending: Record<string, Partial<ArtSettings> | undefined>;
  runs: Record<string, ArtRun | undefined>;
  sampleSettings: Record<string, Partial<ArtSettings> | undefined>;
  setRun: (deviceId: string, run: ArtRun | null) => void;
  setPending: (deviceId: string, change: Partial<ArtSettings> | null) => void;
  saveSample: (deviceId: string, change: Partial<ArtSettings>) => void;
  /** Puts a drawing first, in place of the one it came from. */
  saveDrawing: (owner: string, drawing: Drawing, replaces: string | null) => void;
  setOwnColors: (owner: string, colors: readonly string[]) => void;
  removeDrawing: (owner: string, id: string) => void;
  forgetDrawings: (owner: string) => void;
}>()(
  persist(
    (set) => ({
      collections: {},
      drawings: {},
      gone: [],
      ownColors: {},
      pending: {},
      runs: {},
      sampleSettings: {},
      keepCollection: (owner, deviceId, mix) => set((state) => ({ collections: { ...state.collections, [owner]: { ...state.collections[owner], [deviceId]: mix } } })),
      forgetDrawings: (owner) => set((state) => ({ collections: { ...state.collections, [owner]: undefined }, drawings: { ...state.drawings, [owner]: undefined }, ownColors: { ...state.ownColors, [owner]: undefined } })),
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
      setOwnColors: (owner, colors) => set((state) => ({ ownColors: { ...state.ownColors, [owner]: colors } })),
      setPending: (deviceId, change) => set((state) => ({ pending: { ...state.pending, [deviceId]: change ?? undefined } })),
      setRun: (deviceId, run) => set((state) => ({ runs: { ...state.runs, [deviceId]: run ?? undefined } })),
    }),
    {
      name: STORAGE_KEY,
      partialize: ({ collections, drawings, gone, ownColors, sampleSettings }) => ({ collections, drawings, gone, ownColors, sampleSettings }),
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
