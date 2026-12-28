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

/** A claimed setup whose board isn't in the account's list, and how many lists were read since. */
export type MissingClaimedBoard = { answers: number; lastAnswerAt: number; sessionId: string };

/** The read under way when the board joined can still be without it. The one after that can't. */
const ANSWERS_WITHOUT_BOARD = 2;

/**
 * What a claimed setup needs next: `select` its board, `load` the list until the board is there,
 * or let go because the board is `gone` from the account. Only the account's own list says that:
 * people come back to the app long after the board joined, and the list on the phone is from before.
 * With another page over it (`isInFront`) it only waits: that page chooses its own board.
 */
export function claimedBoardStep(input: {
  activeDeviceId: string | null;
  /** All boards of the account, also those that aren't shown yet. */
  deviceIds: readonly string[];
  isInFront: boolean;
  /** When the newest list arrived; 0 while there is none. */
  lastAnswerAt: number;
  missing: MissingClaimedBoard | null;
  session?: Pick<DeviceOnboardingSession, "deviceId" | "finalizedAt" | "id" | "status"> | null;
}): { missing: MissingClaimedBoard | null; step: "gone" | "load" | "select" | null } {
  const { activeDeviceId, deviceIds, isInFront, lastAnswerAt, missing, session } = input;
  if (session?.status !== "claimed" || session.finalizedAt) {
    return { missing: null, step: null };
  }

  if (session.deviceId && deviceIds.includes(session.deviceId)) {
    return { missing: null, step: !isInFront || activeDeviceId === session.deviceId ? null : "select" };
  }

  const since = missing?.sessionId === session.id ? missing : { answers: 0, lastAnswerAt, sessionId: session.id };
  const next = since.lastAnswerAt === lastAnswerAt ? since : { ...since, answers: since.answers + 1, lastAnswerAt };
  return { missing: next, step: isInFront && next.answers >= ANSWERS_WITHOUT_BOARD ? "gone" : "load" };
}
