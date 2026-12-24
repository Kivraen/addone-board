import { DeviceOnboardingFlowKind, DeviceOnboardingSession } from "@/types/addone";

export function normalizeDeviceOnboardingFlowKind(value?: string | null): DeviceOnboardingFlowKind {
  return value === "recovery" ? "recovery" : "onboarding";
}

export function claimedSessionShouldHideDevice(
  session?: Pick<DeviceOnboardingSession, "finalizedAt" | "flowKind"> | null,
) {
  if (!session) {
    return false;
  }

  return session.flowKind !== "recovery" && !session.finalizedAt;
}

/** Too little time left to finish a setup with it. A claimed session no longer runs out. */
export function sessionEndsWithin(
  session: Pick<DeviceOnboardingSession, "expiresAt" | "status">,
  withinMs?: number | null,
  nowMs = Date.now(),
) {
  if (!withinMs || session.status === "claimed") {
    return false;
  }

  const remainingMs = new Date(session.expiresAt).getTime() - nowMs;
  return Number.isFinite(remainingMs) && remainingMs <= withinMs;
}
