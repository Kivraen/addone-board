import { NavigationContext } from "expo-router/react-navigation";
import { use, useEffect, useState } from "react";

import { type Page, watchSight } from "@/lib/in-sight";

/**
 * Whether anything of the page it stands on can be seen: until the page over it has slid in, and again as soon as
 * that one begins to leave, also under a finger. What only moves for the eye rests in between.
 */
export function useInSight() {
  const page = use(NavigationContext) as unknown as Page | undefined;
  const [isInSight, setIsInSight] = useState(true);
  useEffect(() => watchSight(page, setIsInSight), [page]);
  return isInSight;
}
