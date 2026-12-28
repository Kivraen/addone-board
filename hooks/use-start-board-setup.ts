import { useRouter } from "expo-router";

import { showDialog } from "@/lib/dialog";
import { useDevices } from "@/hooks/use-devices";
import { BOARD_CAP_MESSAGE, boardSetupStart } from "@/lib/owned-boards";
import { useAddOneStore } from "@/store/addone-store";
import { useAppUiStore } from "@/store/app-ui-store";

/**
 * The one way the app starts setup for another board (Home, the settings, recovery's "set up as a
 * new board"). Finishes a claimed board that is still being set up instead of dropping it,
 * refuses at the cap with a plain message, and otherwise clears leftovers and starts fresh.
 * `clearLocal` lets a caller that holds its own onboarding state (Home) clear that too.
 */
export function useStartBoardSetup(options?: { clearLocal?: () => void }) {
  const router = useRouter();
  const { devices, mode, unfinishedSetup } = useDevices();
  const moveDemoAppHabitToBoard = useAddOneStore((state) => state.moveDemoAppHabitToBoard);
  const onboardingDeviceId = useAppUiStore((state) => state.activeOnboardingDeviceId);
  const onboardingSessionId = useAppUiStore((state) => state.activeOnboardingSessionId);
  const clearOnboardingSession = useAppUiStore((state) => state.clearOnboardingSession);
  const setActiveDeviceId = useAppUiStore((state) => state.setActiveDeviceId);
  const setActiveOnboardingSession = useAppUiStore((state) => state.setActiveOnboardingSession);

  return (navigation: { replace?: boolean } = {}) => {
    const go = (href: "/onboarding" | "/onboarding?auto=1") =>
      navigation.replace ? router.replace(href) : router.push(href);

    // The sample has no board to set up: it shows what comes after.
    if (mode === "demo" && devices.some((device) => device.inApp)) {
      moveDemoAppHabitToBoard();
      router.dismissTo("/");
      showDialog("Your habit is on the board", "This sample skips the setup. With a board of your own, the app leads you through it.");
      return { kind: "sample" as const };
    }

    // Known from the account, so it also works when setup started on another device or on the USB page.
    if (unfinishedSetup) {
      setActiveOnboardingSession({ ...unfinishedSetup, flowKind: "onboarding" });
      // Setup drops a claimed session whose board is not the selected one.
      setActiveDeviceId(unfinishedSetup.deviceId);
      go("/onboarding");
      return { deviceId: unfinishedSetup.deviceId, kind: "resume" as const };
    }

    const start = boardSetupStart({ devices, onboardingDeviceId, onboardingSessionId });

    if (start.kind === "at_cap") {
      showDialog("Board limit reached", BOARD_CAP_MESSAGE);
      return start;
    }

    if (start.kind === "resume") {
      go("/onboarding");
      return start;
    }

    options?.clearLocal?.();
    clearOnboardingSession();
    go("/onboarding?auto=1");
    return start;
  };
}
