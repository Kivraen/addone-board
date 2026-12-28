import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { useAuth } from "@/hooks/use-auth";
import { useDevices } from "@/hooks/use-devices";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { caseColorStep, GRAPHITE } from "@/lib/case-color";
import { failures } from "@/lib/observability";
import { saveCaseColor } from "@/lib/supabase/addone-repository";
import { useBoardStyle } from "@/store/board-style";
import { useCaseColors } from "@/store/case-color";

/** After a color couldn't be saved. */
const TRY_AGAIN_MS = 60_000;

/** Brings the case colors picked here into the account. Without a connection they wait. */
export function CaseColorSync() {
  const queryClient = useQueryClient();
  const { mode, status, user } = useAuth();
  const { devices, hasLoaded } = useDevices();
  const isRead = useSyncExternalStore(useCaseColors.persist.onFinishHydration, useCaseColors.persist.hasHydrated, () => false);
  const { arrived, pick, waiting } = useCaseColors();
  const { forgetGraphite, graphite } = useBoardStyle();
  const sent = useRef<Record<string, { at: number; color: string | null }>>({});
  const queue = useRef(Promise.resolve());
  /** Saves on their way, by board. Until they are through, the account may still get another color. */
  const open = useRef<Record<string, number>>({});
  const [finished, setFinished] = useState(0);
  const userId = user?.id;

  useEffect(() => {
    // Home shows the boards kept on this device before the list is here, so they turn dark at once.
    // The sample boards don't use the switch up: it was for the person's own.
    if (mode !== "cloud" || !graphite || !isRead || devices.length === 0) return;
    for (const device of devices) {
      const { waiting: picked } = useCaseColors.getState();
      if (!device.caseColor && !(device.id in picked)) pick(device.id, GRAPHITE);
      // The account already had a color, from another device: it wins over the old switch.
      if (hasLoaded && device.caseColor && picked[device.id] === GRAPHITE) arrived(device.id);
    }
    if (hasLoaded) forgetGraphite();
  }, [arrived, devices, forgetGraphite, graphite, hasLoaded, isRead, mode, pick]);

  useEffect(() => {
    // While the old switch is on, a dark case may be only a guess: nothing is saved yet.
    if (mode !== "cloud" || status !== "signedIn" || !hasLoaded || !isRead || graphite) return;
    for (const { caseColor, id } of devices) {
      // A server without case colors: this device keeps its own.
      if (!(id in waiting) || caseColor === undefined) continue;
      const color = waiting[id];
      const last = sent.current[id];
      const saving = Boolean(open.current[id]);
      const isFresh = last !== undefined && (saving || Date.now() - last.at < TRY_AGAIN_MS);
      const step = caseColorStep({ account: caseColor, last: isFresh ? last.color : undefined, picked: color, saving });
      if (step === "arrived") arrived(id);
      if (step !== "send") continue;
      sent.current[id] = { at: Date.now(), color };
      open.current[id] = (open.current[id] ?? 0) + 1;
      // One after the other: the last color picked is the one that stays.
      queue.current = queue.current
        .then(() => saveCaseColor(id, color))
        .then(() => queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(userId) }))
        .catch((error) => failures.note(error, "case color"))
        .then(() => {
          open.current[id] -= 1;
          setFinished((count) => count + 1);
        });
    }
  }, [arrived, devices, finished, graphite, hasLoaded, isRead, mode, queryClient, status, userId, waiting]);

  return null;
}
