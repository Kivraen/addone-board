import * as Linking from "expo-linking";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { ADDONE_BUILD_URL } from "@/constants/external-links";
import { useAuth } from "@/hooks/use-auth";
import { communityKeys, useCommunityScope } from "@/hooks/use-community";
import { useStartBoardSetup } from "@/hooks/use-start-board-setup";
import { APP_HABIT_REFUSALS, createAppHabitStarter } from "@/lib/app-habit";
import { recipeIdForMode } from "@/lib/board-recipe";
import { PlainError } from "@/lib/device-command-messages";
import { readCurrentPhoneTimezone } from "@/lib/device-timezone";
import { showDialog } from "@/lib/dialog";
import { addOneQueryKeys } from "@/lib/addone-query-keys";
import { type AppHabitStatus, keepHabitInApp, saveActiveHabitMetadataFromApp, startAppHabit } from "@/lib/supabase/addone-repository";
import { useAddOneStore } from "@/store/addone-store";
import { useAppUiStore } from "@/store/app-ui-store";

function createStarter() {
  return createAppHabitStarter({
    save: (deviceId, habit) =>
      saveActiveHabitMetadataFromApp({
        ...habit,
        deviceId,
        settingsPatch: { recipe_id: recipeIdForMode(habit.weeklyTarget === null ? "simple" : "goal") },
      }),
    start: (habit) => startAppHabit({ ...habit, timezone: readCurrentPhoneTimezone() }),
  });
}

// By account, and not by page: after a lost answer people may leave the page and come back to it.
const starters = new Map<string, ReturnType<typeof createStarter>>();
function starterFor(userId: string) {
  const starter = starters.get(userId) ?? createStarter();
  starters.set(userId, starter);
  return starter;
}

/** Starting a habit without a board, and keeping one when its only board goes. */
export function useAppHabitActions() {
  const { mode, user } = useAuth();
  const startDemoAppHabit = useAddOneStore((state) => state.startDemoAppHabit);
  const queryClient = useQueryClient();
  const { scope } = useCommunityScope();
  const setActiveDeviceId = useAppUiStore((state) => state.setActiveDeviceId);

  const settle = async (answer: { deviceId: string | null; status: AppHabitStatus }) => {
    if (answer.status !== "ok" || !answer.deviceId) {
      throw new PlainError(APP_HABIT_REFUSALS[answer.status === "ok" ? "closed" : answer.status]);
    }
    await queryClient.invalidateQueries({ queryKey: addOneQueryKeys.devices(user?.id) });
    setActiveDeviceId(answer.deviceId);
    // Without a board there is nothing to ask on People.
    void queryClient.invalidateQueries({ queryKey: communityKeys.boardChoice(scope) });
  };

  const start = useMutation({
    networkMode: "always",
    mutationFn: async (habit: { dailyMinimum: string; habitName: string; weeklyTarget: number | null }) => {
      if (mode === "demo") return startDemoAppHabit(habit);
      await settle(await starterFor(user?.id ?? "")(habit));
    },
  });
  const keep = useMutation({ networkMode: "always", mutationFn: async (deviceId: string) => settle(await keepHabitInApp(deviceId)) });

  return { isKeeping: keep.isPending, isStarting: start.isPending, keepInApp: keep.mutateAsync, startHabit: start.mutateAsync };
}

/** What a tap on "In the app" opens: the habit's way onto a board. */
export function useMoveToBoard() {
  const startBoardSetup = useStartBoardSetup();
  return () =>
    showDialog("Move this habit to a board", "Set up your AddOne board, and the habit moves onto it with all its days.", [
      { onPress: () => void startBoardSetup(), text: "Set up my board" },
      { onPress: () => void Linking.openURL(ADDONE_BUILD_URL).catch(() => undefined), text: "See how to build one" },
      { style: "cancel", text: "Not now" },
    ]);
}
