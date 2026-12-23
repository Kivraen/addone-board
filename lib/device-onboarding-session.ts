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
