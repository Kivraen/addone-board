import { useIsFocused } from "expo-router/react-navigation";
import { useEffect, useRef, useState } from "react";

import type { useDevices } from "@/hooks/use-devices";
import { claimedBoardStep, type MissingClaimedBoard } from "@/lib/device-onboarding-session";
import type { DeviceOnboardingSession } from "@/types/addone";

/**
 * Follows a claimed setup until its board is the one on screen, and says when the board turned
 * out to have left the account. `onSelect` is only for the setup page: elsewhere people choose.
 */
export function useClaimedBoard(
  session: DeviceOnboardingSession | null | undefined,
  { activeDeviceId, allDevices, lastAnswerAt }: Pick<ReturnType<typeof useDevices>, "activeDeviceId" | "allDevices" | "lastAnswerAt">,
  actions: { onGone(): void; onSelect?(deviceId: string): void },
) {
  const [missing, setMissing] = useState<MissingClaimedBoard | null>(null);
  const isInFront = useIsFocused();
  const next = claimedBoardStep({
    activeDeviceId,
    deviceIds: allDevices.map((device) => device.id),
    isInFront,
    lastAnswerAt,
    missing,
    session,
  });
  if (next.missing !== missing) {
    setMissing(next.missing);
  }

  const actionsRef = useRef(actions);
  useEffect(() => {
    actionsRef.current = actions;
  });
  const deviceId = session?.deviceId ?? null;
  useEffect(() => {
    if (next.step === "gone") actionsRef.current.onGone();
    if (next.step === "select" && deviceId) actionsRef.current.onSelect?.(deviceId);
  }, [deviceId, next.step, session?.id]);

  return next.step;
}
