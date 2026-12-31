import { useNotHome } from "@/hooks/use-friend-order";
import { triggerNavigationHaptic } from "@/lib/haptics";

import { SwitchRow } from "./community-ui";

/** Whether somebody I follow is in "Friends this week" on Home. */
export function OnHomeSwitch({ userId }: { userId: string }) {
  const { notHome, put } = useNotHome();
  return (
    <SwitchRow
      onChange={(isHome) => {
        triggerNavigationHaptic();
        put(userId, isHome);
      }}
      title="Show on Home"
      value={!notHome.includes(userId)}
    />
  );
}
