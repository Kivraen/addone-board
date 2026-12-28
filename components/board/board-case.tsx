import { createContext, type ReactNode, useContext } from "react";

import type { CaseColor } from "@/lib/case-color";
import { useCaseColor } from "@/hooks/use-case-color";
import type { AddOneDevice } from "@/types/addone";

const Case = createContext<CaseColor>(null);

/** Every board drawn inside is this one, in the color it was printed in, or in `color` while one is being picked. */
export function BoardCase({ children, color, device }: { children: ReactNode; color?: string; device: AddOneDevice }) {
  const saved = useCaseColor(device);
  return <Case.Provider value={color ?? saved}>{children}</Case.Provider>;
}

export const useBoardCase = () => useContext(Case);
