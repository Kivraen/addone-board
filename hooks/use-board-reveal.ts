// How a followed board shows on mine when its owner completes a day: saving
// the choice, and playing it once on my board.

import { useCallback, useEffect, useRef, useState } from "react";

import { useDeviceActions, useDevices } from "@/hooks/use-devices";
import { useFriends } from "@/hooks/use-friends";
import { getCelebrationPreviewPlaybackMs } from "@/lib/celebration-transitions";
import { classifyCommunityError } from "@/lib/community/rules";
import { sanitizeCustomPalette } from "@/lib/device-settings";
import { hush, sayProblem } from "@/lib/said";
import { triggerPrimaryActionFailureHaptic, triggerPrimaryActionSuccessHaptic } from "@/lib/haptics";
import type { CelebrationTransitionSpeed, CelebrationTransitionStyle, SharedBoard } from "@/types/addone";

/** Trying an animation shows the other board only briefly, so the next one can be tried soon. */
const PREVIEW_DWELL_SECONDS = 3;

export interface BoardRevealPatch {
  dwellSeconds?: number;
  enabled?: boolean;
  transition?: CelebrationTransitionStyle;
  transitionSpeed?: CelebrationTransitionSpeed;
}

/** Where it is said what became of a change: at its own row. */
export const revealPlace = (board: SharedBoard, of: keyof BoardRevealPatch, transition?: CelebrationTransitionStyle) => `reveal ${board.id} ${of} ${transition ?? ""}`;

export function useBoardReveal() {
  const { activeDevice } = useDevices();
  const { previewCelebration } = useDeviceActions();
  const { isUpdatingSharedBoardCelebration, setSharedBoardCelebrationEnabled } = useFriends({ live: false });
  const [playing, setPlaying] = useState<CelebrationTransitionStyle | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const save = useCallback(
    async (board: SharedBoard, patch: BoardRevealPatch) => {
      const place = revealPlace(board, (Object.keys(patch)[0] as keyof BoardRevealPatch) ?? "enabled", patch.transition);
      hush(place);
      try {
        await setSharedBoardCelebrationEnabled({ ...patch, deviceId: board.id, membershipId: board.viewerMembershipId });
        triggerPrimaryActionSuccessHaptic();
        return true;
      } catch (error) {
        triggerPrimaryActionFailureHaptic();
        const failure = classifyCommunityError(error);
        // set_follow_flash allows 60 changes an hour.
        sayProblem(place, failure.kind === "rate_limited" ? "You changed this too often. Try again in an hour." : failure.title);
        return false;
      }
    },
    [setSharedBoardCelebrationEnabled],
  );

  async function play(board: SharedBoard, transition: CelebrationTransitionStyle) {
    // Someone without a board of their own can still choose.
    if (!activeDevice) return;
    const dwellSeconds = Math.min(PREVIEW_DWELL_SECONDS, board.celebrationDwellSeconds);
    try {
      await previewCelebration({
        deviceId: activeDevice.id,
        boardDays: board.days,
        currentWeekStart: board.dateGrid?.[0]?.[0] ?? null,
        dwellSeconds,
        habitStartedOnLocal: board.habitStartedOnLocal,
        // Without the color of their case, which is only for the app.
        paletteCustom: sanitizeCustomPalette(board.customPalette),
        palettePreset: board.paletteId,
        // A community board has no device id (its id is a board id): send
        // none, so the payload says "preview" as for any other preview.
        sourceDeviceId: board.source === "community" ? undefined : board.id,
        transitionSpeed: board.celebrationTransitionSpeed,
        transitionStyle: transition,
        weeklyTarget: board.weeklyTarget,
        weekTargets: board.weekTargets,
      });
      // The board ignores a second one while the first still plays.
      const playbackMs = getCelebrationPreviewPlaybackMs(board.celebrationTransitionSpeed, dwellSeconds);
      await new Promise<void>((resolve) => {
        timer.current = setTimeout(resolve, playbackMs);
      });
    } catch {
      triggerPrimaryActionFailureHaptic();
      sayProblem(revealPlace(board, "transition", transition), "Saved, but your board didn’t play it. Check that it’s online.");
    }
  }

  /** Saves the animation, then plays it on my board. */
  async function chooseAnimation(board: SharedBoard, transition: CelebrationTransitionStyle) {
    if (playing) return;
    setPlaying(transition);
    if (board.celebrationTransition === transition || (await save(board, { transition }))) await play(board, transition);
    if (mounted.current) setPlaying(null);
  }

  return { chooseAnimation, myBoard: activeDevice, hasOwnBoard: Boolean(activeDevice), isSaving: isUpdatingSharedBoardCelebration, playing, save };
}
