import { NEW_HABIT_STARTED_MESSAGE } from "@/lib/device-command-messages";
import { buildHistorySave } from "@/lib/history-draft";
import { finalizeHistoryDraftWeekTargetsForSave } from "@/lib/history-week-targets";
import type { AddOneDevice, HistoryDraftUpdate, PendingDeviceMirrorState } from "@/types/addone";

/** One save of the History page as the board gets it, and what is shown until it answers. */
export interface HistorySave {
  currentWeekStart: string | null;
  pendingMirror: PendingDeviceMirrorState;
  updates: HistoryDraftUpdate[];
  weekTargets: number[] | null;
}

/**
 * A draft belongs to the habit it was made for. When another device started a new habit meanwhile,
 * its days must not reach the new one. A missing start time says nothing, so it passes.
 */
export function requireSameHabit(
  before: Pick<AddOneDevice, "historyEraStartedAt">,
  current: Pick<AddOneDevice, "historyEraStartedAt">,
) {
  if (!before.historyEraStartedAt || !current.historyEraStartedAt) return;
  if (Date.parse(before.historyEraStartedAt) !== Date.parse(current.historyEraStartedAt)) {
    throw new Error(NEW_HABIT_STARTED_MESSAGE);
  }
}

/** `current` is the board as it is now. When it changed meanwhile, everything is made again from it. */
export function prepareHistorySave(before: AddOneDevice, draft: AddOneDevice, current: AddOneDevice) {
  requireSameHabit(before, current);
  const { saved, updates } = buildHistorySave(before, draft, current);
  const weekTargets = finalizeHistoryDraftWeekTargetsForSave(current, draft);
  const currentWeekStart = current.dateGrid?.[0]?.[0] ?? null;
  const save: HistorySave = {
    currentWeekStart,
    pendingMirror: {
      currentWeekStart,
      days: saved.days,
      habitStartedOnLocal: saved.habitStartedOnLocal,
      weekTargets: weekTargets ?? undefined,
    },
    updates,
    weekTargets,
  };
  return { save, savedDevice: { ...saved, weekTargets } };
}
