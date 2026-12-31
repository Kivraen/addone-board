import { useRouter } from "expo-router";
import { useState } from "react";
import { View } from "react-native";

import { BoardPhoto } from "@/components/board/board-photo";
import { Body, CommunityScreen } from "@/components/community/community-ui";
import { GoalPicker } from "@/components/settings/goal-picker";
import { HabitFields } from "@/components/settings/habit-fields";
import { Button } from "@/components/ui/button";
import { boardPalettes } from "@/constants/palettes";
import { useAppHabitActions } from "@/hooks/use-app-habit";
import { plainProblem } from "@/lib/device-command-messages";
import { DEFAULT_WEEKLY_TARGET, normalizeHabitNameForSave, normalizeMinimumGoalForSave } from "@/lib/habit-details";
import { triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import { showProblem } from "@/lib/problem-dialog";
import { STARTUP_MARK_COLOR, startupMarkCells } from "@/lib/startup-mark";
import type { BoardMode } from "@/types/addone";

const PALETTE = { ...boardPalettes[0], dayOn: STARTUP_MARK_COLOR };

/** A habit without a board: it lives in the app until one is there. */
export default function StartHabitRoute() {
  const router = useRouter();
  const { isStarting, startHabit } = useAppHabitActions();
  const [name, setName] = useState("");
  const [minimum, setMinimum] = useState("");
  const [mode, setMode] = useState<BoardMode>("goal");
  const [target, setTarget] = useState(DEFAULT_WEEKLY_TARGET);
  // Home takes a moment to show the habit: until then the button stays busy.
  const [isLeaving, setIsLeaving] = useState(false);

  const errors = {
    minimum: normalizeMinimumGoalForSave(minimum) ? null : "Enter a minimum.",
    name: name.trim() ? null : "Enter a name.",
  };
  const canStart = !errors.minimum && !errors.name;
  const busy = isStarting || isLeaving;

  async function start() {
    if (!canStart || busy) return;
    try {
      await startHabit({
        dailyMinimum: normalizeMinimumGoalForSave(minimum),
        habitName: normalizeHabitNameForSave(name),
        weeklyTarget: mode === "simple" ? null : target,
      });
      setIsLeaving(true);
      triggerPrimaryActionSuccessHaptic();
      router.dismissTo("/");
    } catch (error) {
      showProblem("The habit didn’t start", plainProblem(error, "Check your internet connection and try again."), error);
    }
  }

  return (
    <CommunityScreen board={<BoardPhoto cells={startupMarkCells} palette={PALETTE} />} boardOnPhone={false} fallbackHref="/" title="Start a habit">
      <HabitFields
        disabled={busy}
        errors={errors}
        namePlaceholder="What would you like to track?"
        onChange={(patch) => {
          if (patch.name !== undefined) setName(patch.name);
          if (patch.minimum !== undefined) setMinimum(patch.minimum);
        }}
        value={{ minimum, name }}
      />
      <GoalPicker
        canUseSimple
        disabled={busy}
        mode={mode}
        onChange={(next) => {
          setMode(next.mode);
          setTarget(next.target);
        }}
        target={target}
      />
      <View style={{ gap: 16 }}>
        <Button disabled={!canStart} label="Start" loading={busy} onPress={() => void start()} />
        <Body center tone="quiet">When you have a board, the habit moves onto it with all its days.</Body>
      </View>
    </CommunityScreen>
  );
}
