import { newestActivityTimestamp } from "@/lib/device-connection";

type DeviceTruthBoundaryInput = {
  boardId?: string | null;
  deviceId: string;
  historyEraStartedAt?: string | null;
  lastFactoryResetAt?: string | null;
};

type RuntimeSnapshotActivityInput = {
  createdAt?: string | null;
  generatedAt?: string | null;
};

function parseTimestamp(value: string | null | undefined) {
  if (!value) {
    return null;
  }

  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : null;
}

export function resolveDeviceTruthBoundaryTimestamp(input: Pick<DeviceTruthBoundaryInput, "historyEraStartedAt" | "lastFactoryResetAt">) {
  return newestActivityTimestamp(input.lastFactoryResetAt ?? null, input.historyEraStartedAt ?? null);
}

export function buildDeviceTruthBoundaryKey(input: DeviceTruthBoundaryInput) {
  return [
    input.deviceId,
    input.boardId ?? "no-board",
    input.historyEraStartedAt ?? "no-era",
    input.lastFactoryResetAt ?? "no-reset",
  ].join(":");
}

export function resolveDeviceTruthBoundary(input: DeviceTruthBoundaryInput) {
  const historyEraStartedAt = input.historyEraStartedAt ?? null;
  const lastFactoryResetAt = input.lastFactoryResetAt ?? null;
  return {
    cacheKey: buildDeviceTruthBoundaryKey({
      ...input,
      historyEraStartedAt,
      lastFactoryResetAt,
    }),
    historyEraStartedAt,
    validAfter: resolveDeviceTruthBoundaryTimestamp({
      historyEraStartedAt,
      lastFactoryResetAt,
    }),
  };
}

export function runtimeSnapshotActivityAt(input: RuntimeSnapshotActivityInput) {
  return newestActivityTimestamp(input.createdAt ?? null, input.generatedAt ?? null);
}

export function runtimeSnapshotIsWithinTruthBoundary(
  snapshot: RuntimeSnapshotActivityInput,
  validAfter?: string | null,
) {
  if (!validAfter) {
    return true;
  }

  const snapshotActivityAt = runtimeSnapshotActivityAt(snapshot);
  const snapshotMs = parseTimestamp(snapshotActivityAt);
  const validAfterMs = parseTimestamp(validAfter);
  if (snapshotMs === null || validAfterMs === null) {
    return false;
  }

  return snapshotMs >= validAfterMs;
}
