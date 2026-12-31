import { create } from "zustand";

interface BootState {
  /** The start picture is still over the page, also while it fades. */
  isCovered: boolean;
  /** How many parts of the app are still waiting before there is a page to show. */
  waiting: number;
}

export const useBootStore = create<BootState>(() => ({ isCovered: true, waiting: 0 }));

/** Keeps the start screen up until the returned function is called. */
export function holdBoot() {
  let released = false;
  useBootStore.setState((state) => ({ waiting: state.waiting + 1 }));
  return () => {
    if (released) return;
    released = true;
    useBootStore.setState((state) => ({ waiting: state.waiting - 1 }));
  };
}
