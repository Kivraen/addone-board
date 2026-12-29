import { create } from "zustand";

/** Longer than the change of page takes. */
const SWITCH_MS = 600;

/**
 * The settings of another board take the place of these: the same page, so it fades instead of sliding in.
 * Only for that moment: Back still slides.
 */
export const useBoardSwitch = create<{ isSwitching: boolean; start: () => void }>()((set) => ({
  isSwitching: false,
  start: () => {
    set({ isSwitching: true });
    setTimeout(() => set({ isSwitching: false }), SWITCH_MS);
  },
}));
