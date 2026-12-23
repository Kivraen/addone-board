import { create } from "zustand";

/** How many parts of the app are still waiting before there is a page to show. */
export const useBootStore = create<{ waiting: number }>(() => ({ waiting: 0 }));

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
