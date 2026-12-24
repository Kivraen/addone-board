import { createContext, type PropsWithChildren, useContext } from "react";

import { NEUTRAL_ACCENT } from "@/lib/accent";

const AccentContext = createContext(NEUTRAL_ACCENT);

/** Everything inside takes this colour: the selected board's in the app, the opened board's on its own pages. */
export function AccentProvider({ children, color }: PropsWithChildren<{ color: string }>) {
  return <AccentContext.Provider value={color}>{children}</AccentContext.Provider>;
}

/** The colour of what stands out here (lib/accent.ts). */
export function useAccent() {
  return useContext(AccentContext);
}
