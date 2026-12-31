import { useRouter } from "expo-router";
import { useMemo, useState } from "react";

import { OwnBoard } from "@/components/board/own-board";
import { CommunityScreen } from "@/components/community/community-ui";
import { useRoutedDevice } from "@/components/devices/device-route-context";
import { GoalPicker } from "@/components/settings/goal-picker";
import { HabitFields } from "@/components/settings/habit-fields";
import { Button } from "@/components/ui/button";
import { useDeviceActions } from "@/hooks/use-devices";
import { plainProblem } from "@/lib/device-command-messages";
import { resolveBoardMode } from "@/lib/board";
import { boardSupportsModes } from "@/lib/board-recipe";
import { deviceSettingsPath } from "@/lib/device-routes";
import { announce } from "@/lib/announce";
import { askFirst } from "@/lib/dialog";
import { showProblem } from "@/lib/problem-dialog";
import { normalizeHabitNameForSave, normalizeMinimumGoalForSave } from "@/lib/habit-details";
import type { BoardMode } from "@/types/addone";

export default function ResetHistoryRoute() {
  const device = useRoutedDevice();
  const router = useRouter();
  const { isResettingHistory, resetHistory } = useDeviceActions();
  const [habitNameInput, setHabitNameInput] = useState("");
  const [minimumGoalInput, setMinimumGoalInput] = useState("");
  const [weeklyTarget, setWeeklyTarget] = useState(device.weeklyTarget);
  // The new habit starts in the board's own mode unless another one is picked here.
  const [boardMode, setBoardMode] = useState<BoardMode>(() => resolveBoardMode(device));
  const canUseSimple = boardSupportsModes(device) || resolveBoardMode(device) === "simple";

  const normalizedHabitName = normalizeHabitNameForSave(habitNameInput);
  const normalizedMinimumGoal = normalizeMinimumGoalForSave(minimumGoalInput);
  const validation = useMemo(
    () => ({
      habitName: habitNameInput.trim() ? null : "Enter a name.",
      minimumGoal: normalizedMinimumGoal ? null : "Enter a minimum.",
    }),
    [habitNameInput, normalizedMinimumGoal],
  );
  const canSubmit = !isResettingHistory && !validation.habitName && !validation.minimumGoal;

  async function handleSubmit() {
    if (!canSubmit) {
      return;
    }

    const sure = await askFirst({
      title: `Start ${normalizedHabitName}?`,
      body: `This clears ${device.inApp ? "all lights" : "the board"} and starts counting from zero. ${device.name} and its days stay saved in your account, but the app can’t show them. ${
        device.inApp ? "Whoever can see this habit will see the new one too." : "Whoever can see this board will see the new habit too."
      }`,
      confirm: "Start new habit",
      visual: <OwnBoard device={device} />,
    });
    if (!sure) {
      return;
    }

    try {
      await resetHistory({
        boardMode,
        dailyMinimum: normalizedMinimumGoal,
        deviceId: device.id,
        habitName: normalizedHabitName,
        weeklyTarget,
      });

      announce("New habit started");
      router.replace("/");
    } catch (error) {
      showProblem(
        "The new habit didn’t start",
        plainProblem(error, device.inApp ? "Check your internet connection and try again." : "Check that the board is online and try again."),
        error,
      );
    }
  }

  return (
    <CommunityScreen board={<OwnBoard device={device} />} boardOnPhone={false} fallbackHref={deviceSettingsPath(device.id)} title="Start new habit">
      <HabitFields
        disabled={isResettingHistory}
        errors={{ minimum: validation.minimumGoal, name: validation.habitName }}
        namePlaceholder="What would you like to track?"
        onChange={(patch) => {
          if (patch.name !== undefined) setHabitNameInput(patch.name);
          if (patch.minimum !== undefined) setMinimumGoalInput(patch.minimum);
        }}
        value={{ minimum: minimumGoalInput, name: habitNameInput }}
      />
      <GoalPicker
        canUseSimple={canUseSimple}
        disabled={isResettingHistory}
        mode={boardMode}
        onChange={({ mode, target }) => {
          setBoardMode(mode);
          setWeeklyTarget(target);
        }}
        target={weeklyTarget}
      />
      <Button disabled={!canSubmit} label="Start new habit" loading={isResettingHistory} onPress={() => void handleSubmit()} />
    </CommunityScreen>
  );
}
