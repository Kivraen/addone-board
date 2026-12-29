import { useSyncExternalStore } from "react";

/** How long the line under a board says more, after a tap on its Nudge button. */
const TELLS_MS = 3_800;

let told: string | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
function set(boardId: string | null) {
  told = boardId;
  listeners.forEach((listener) => listener());
}

/** The button has no room for words: they stand for a moment where the board says "Not yet today". */
export function tellOfNudge(boardId: string) {
  clearTimeout(timer);
  timer = setTimeout(() => set(null), TELLS_MS);
  set(boardId);
}

/** The board whose line says more just now. */
export const useNudgeTold = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => told,
    () => null,
  );
