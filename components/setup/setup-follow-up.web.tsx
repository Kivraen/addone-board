import { useIsFocused } from "expo-router/react-navigation";
import { useRouter } from "expo-router";
import { useEffect, useRef } from "react";

import { announce } from "@/lib/announce";
import { showDialog } from "@/lib/dialog";
import { useAuth } from "@/hooks/use-auth";
import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { appHabitForNewBoard, hasReportedSince } from "@/lib/app-habit";
import { plainProblem } from "@/lib/device-command-messages";
import { isDeviceControlReady, isDeviceRecovering, listReplacementRestoreCandidates } from "@/lib/device-recovery";
import { showProblem } from "@/lib/problem-dialog";
import { deviceRecoveryPath, deviceRestorePath } from "@/lib/device-routes";

const OFFERED_KEY = "addone.move-habit-offered";
const sentToRecovery = new Set<string>();
const asked = new Set<string>();

function offeredBoards(): string[] {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(OFFERED_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** This board's setup, or the question below, already asked whether to bring an earlier habit over. */
export function markMoveHabitOffered(deviceId: string) {
  try {
    window.localStorage.setItem(OFFERED_KEY, JSON.stringify([...offeredBoards().filter((id) => id !== deviceId), deviceId]));
  } catch {
    // Private windows may refuse storage; the offer then shows again next time.
  }
}

/**
 * Browser setup happens on the USB page, which leaves two of the phone's setup steps to the app:
 * giving a factory-reset board its days back, and offering an earlier board's habit to a new one.
 */
export function SetupFollowUp() {
  const router = useRouter();
  const focused = useIsFocused();
  const { mode } = useAuth();
  const { devices, isLoading } = useDevices();
  const { restoreOwnedBoard } = useDeviceActions();
  const restore = useRef(restoreOwnedBoard);
  useEffect(() => {
    restore.current = restoreOwnedBoard;
  });

  useEffect(() => {
    if (!focused || isLoading || mode === "demo") {
      return;
    }

    const reset = devices.find(
      (device) =>
        isDeviceRecovering(device) &&
        device.isLive &&
        // The setup page is still asking which days to keep.
        !device.pendingOnboardingFinalization &&
        !sentToRecovery.has(device.id),
    );
    if (reset) {
      sentToRecovery.add(reset.id);
      router.push(deviceRecoveryPath(reset.id));
      return;
    }

    const offered = offeredBoards();
    const fresh = devices.find(
      (device) =>
        !device.inApp &&
        !device.pendingOnboardingFinalization &&
        !asked.has(device.id) &&
        !offered.includes(device.id) &&
        isDeviceControlReady(device) &&
        // Before its first report, no days only means that they aren't known.
        hasReportedSince(device, device.ownedSince) &&
        device.recordedDaysTotal === 0 &&
        listReplacementRestoreCandidates(devices, device.id).length > 0,
    );
    if (!fresh) {
      return;
    }

    // Remembered only once answered: a reload before that asks again.
    asked.add(fresh.id);
    const habit = appHabitForNewBoard(devices, fresh, fresh.ownedSince);
    if (habit) {
      showDialog(`Move ${habit.name} onto your new board?`, habit.way === "ask" ? "All its days go along. The days on the board now are gone for good." : "All its days go along.", [
        {
          onPress: () => {
            markMoveHabitOffered(fresh.id);
            // While the days move, the board looks like one that was reset.
            sentToRecovery.add(fresh.id);
            void Promise.resolve(restore.current({ appHabit: { replacesDays: habit.way === "ask" }, sourceBoardId: habit.boardId, sourceDeviceId: habit.deviceId, targetDeviceId: fresh.id })).then(
              () => announce(`${habit.name} is on your board`),
              (error: unknown) => {
                sentToRecovery.delete(fresh.id);
                showProblem("The habit didn’t move", plainProblem(error, "You can move it in the board’s settings."), error);
              },
            );
          },
          text: "Move it",
        },
        { onPress: () => markMoveHabitOffered(fresh.id), style: "cancel", text: "Keep both" },
      ]);
      return;
    }

    showDialog(
      `Does ${fresh.name} replace another board?`,
      "You can bring the old board’s habit and days to it, or keep both.",
      [
        { onPress: () => markMoveHabitOffered(fresh.id), style: "cancel", text: "Keep both" },
        {
          onPress: () => {
            markMoveHabitOffered(fresh.id);
            router.push(deviceRestorePath(fresh.id));
          },
          text: "Choose board",
        },
      ],
    );
  }, [devices, focused, isLoading, mode, router]);

  return null;
}
