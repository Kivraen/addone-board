import type { PropsWithChildren } from "react";

/** Phones move between screens with the system's own animation. The browser version is in stack-motion.web.tsx. */
export function StackMotion({ children }: PropsWithChildren) {
  return children;
}
