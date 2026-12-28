import type { DeviceFirmwareProofScenario } from "@/types/addone";

const SCENARIOS: readonly string[] = ["available", "failed", "in-progress", "no-update", "succeeded"] satisfies DeviceFirmwareProofScenario[];

/** `?proofState=` shows a state of an update without a board: only in the sample and while developing. */
export function firmwareProof(value: string | string[] | undefined, mode: string): DeviceFirmwareProofScenario | null {
  const wanted = Array.isArray(value) ? value[0] : value;
  if (!wanted || (!__DEV__ && mode !== "demo")) return null;
  return SCENARIOS.includes(wanted) ? (wanted as DeviceFirmwareProofScenario) : null;
}
